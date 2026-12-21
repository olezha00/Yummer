import { test } from "node:test";
import assert from "node:assert/strict";
import { accountExists, challengeFor, Cloud, parseAuthQuery, planOf, registeredBefore, cloudErrorText, errorCode, parseAuthHash, refused, sessionFrom, SUPABASE_URL } from "../js/services/cloud.js";
import { maxRev, OVERLAP, planPush, pullFrom, rowFor } from "../js/services/sync.js";

const UID = "11111111-2222-3333-4444-555555555555";
const reply = (status, body) => ({ ok: status < 400, status, text: async () => (body === undefined ? "" : JSON.stringify(body)) });
function fakeCloud(handler) {
  const calls = [];
  let saved = null, pkce = null;
  Object.assign(Cloud, { session: null, expired: null, refreshing: null, onChange() {},
    storage: { load: async () => saved, save: async s => { saved = s; }, clear: async () => { saved = null; },
      loadPkce: async () => pkce, savePkce: async v => { pkce = v; }, clearPkce: async () => { pkce = null; } },
    fetch: async (url, opts) => { calls.push({ url, ...opts }); return handler(url, opts, calls.length); } });
  return calls;
}
const tokenReply = (access, refresh = "r-" + access) => ({ access_token: access, refresh_token: refresh, expires_in: 3600, user: { id: UID, email: "a@b.pl" } });

test("an email link with tokens is read, with its type", () => {
  assert.deepEqual(parseAuthHash("#access_token=abc&refresh_token=def&type=signup&expires_in=3600"), { token: "abc", type: "signup" });
  assert.equal(parseAuthHash("#access_token=abc&type=recovery").type, "recovery");
});
test("an email link with an error is read as an error", () => {
  const r = parseAuthHash("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
  assert.equal(r.error, "otp_expired");
  assert.match(r.description, /expired/);
});
test("other hashes are not auth links", () => {
  assert.equal(parseAuthHash(""), null);
  assert.equal(parseAuthHash("#settings"), null);
});

test("a token reply becomes a session with only the needed fields", () => {
  const s = sessionFrom({ ...tokenReply("a1"), user: { id: UID, email: "a@b.pl", role: "authenticated", app_metadata: {} } }, 1000);
  assert.deepEqual(s, { access: "a1", refresh: "r-a1", expiresAt: 1000 + 3600 * 1000, user: { id: UID, email: "a@b.pl", plan: "free" } });
  assert.equal(sessionFrom({ user: { id: UID } }), null); // sign-up with email confirmation: no session yet
  assert.equal(sessionFrom({ ...tokenReply("a"), user: { id: "<img>" } }), null);
});

test("Auth error codes are read from new and old error shapes", () => {
  assert.equal(errorCode(400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }), "invalid_credentials");
  assert.equal(errorCode(400, { error: "invalid_grant", error_description: "Invalid login credentials" }), "invalid_credentials");
  assert.equal(errorCode(400, { error_description: "Email not confirmed" }), "email_not_confirmed");
  assert.equal(errorCode(429, {}), "over_request_rate_limit");
  assert.equal(errorCode(404, { code: "PGRST205", message: "Could not find the table" }), "no_tables");
  assert.equal(errorCode(401, { code: "42501", message: "permission denied" }), "forbidden");
  assert.equal(errorCode(500, null), "http_500");
});
test("every error code has a readable text", () => {
  for (const code of ["network", "invalid_credentials", "email_not_confirmed", "weak_password", "over_email_send_rate_limit", "no_tables", "http_500"])
    assert.ok(cloudErrorText({ code, message: "x" }).length > 5, code);
});

test("sign in keeps the session and sends the publishable key, never cookies", async () => {
  const calls = fakeCloud(() => reply(200, tokenReply("a1")));
  const u = await Cloud.signIn("a@b.pl", "secret123");
  assert.equal(u.id, UID);
  assert.equal(calls[0].url, SUPABASE_URL + "/auth/v1/token?grant_type=password");
  assert.match(calls[0].headers.apikey, /^sb_publishable_/);
  assert.equal(calls[0].credentials, "omit");
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(JSON.parse(calls[0].body).password, "secret123");
  assert.equal(Cloud.session.access, "a1");
});

test("sign up with email confirmation returns confirm and no session", async () => {
  const calls = fakeCloud(() => reply(200, { id: UID, email: "a@b.pl", confirmation_sent_at: "x" }));
  const r = await Cloud.signUp("a@b.pl", "secret123", "https://olezha00.github.io/yummer/");
  assert.deepEqual(r, { confirm: true });
  assert.equal(Cloud.session, null);
  assert.match(calls[0].url, /signup\?redirect_to=https%3A%2F%2Folezha00\.github\.io%2Fyummer%2F$/);
});

test("an expiring token is refreshed once before a REST call, even for calls at the same time", async () => {
  const calls = fakeCloud((url) => url.includes("grant_type=refresh_token") ? reply(200, tokenReply("a2")) : reply(200, []));
  await Cloud.setSession({ ...sessionFrom(tokenReply("a1")), expiresAt: Date.now() + 1000 });
  await Promise.all([Cloud.rest("entries"), Cloud.rest("foods")]);
  assert.equal(calls.filter(c => c.url.includes("refresh_token")).length, 1);
  assert.deepEqual(calls.filter(c => c.url.includes("/rest/")).map(c => c.headers.Authorization), ["Bearer a2", "Bearer a2"]);
});

test("a 401 from the REST API refreshes the token and retries once", async () => {
  let n = 0;
  const calls = fakeCloud((url) => url.includes("refresh_token") ? reply(200, tokenReply("a2")) : (n++ ? reply(200, [{ id: "x" }]) : reply(401, { code: "PGRST303", message: "JWT expired" })));
  await Cloud.setSession(sessionFrom(tokenReply("a1")));
  assert.deepEqual(await Cloud.rest("entries"), [{ id: "x" }]);
  assert.equal(calls.at(-1).headers.Authorization, "Bearer a2");
});

test("a refused refresh token ends the session, and says so", async () => {
  fakeCloud(() => reply(400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }));
  await Cloud.setSession({ ...sessionFrom(tokenReply("a1")), expiresAt: 0 });
  await assert.rejects(Cloud.rest("entries"), e => e.code === "session_expired");
  assert.equal(Cloud.session, null);
  assert.equal(Cloud.expired.email, "a@b.pl"); // Settings can still say which account it was
});

test("a network failure is reported as network, not as a wrong password", async () => {
  fakeCloud(() => { throw new TypeError("Load failed"); });
  await assert.rejects(Cloud.signIn("a@b.pl", "x"), e => e.code === "network");
});

test("push plan: rows per table, goals apart, bad ids dropped", () => {
  const p = planPush([{ k: "entries:a", store: "entries", id: "a" }, { k: "foods:b", store: "foods", id: "b" }, { k: "kv:goals", store: "kv", id: "goals" }, { k: "entries:<x>", store: "entries", id: "<x>" }]);
  assert.deepEqual(p.entries.map(r => r.id), ["a"]);
  assert.deepEqual(p.foods.map(r => r.id), ["b"]);
  assert.equal(p.goals.k, "kv:goals");
  assert.equal(p.bad.length, 1);
});
test("a record gone from the device is sent as deleted", () => {
  assert.deepEqual(rowFor("a", null), { id: "a", data: null, deleted: true });
  assert.deepEqual(rowFor("a", { id: "a", name: "Egg" }), { id: "a", data: { id: "a", name: "Egg" }, deleted: false });
});
test("the pull position is the highest rev seen", () => {
  assert.equal(maxRev([{ rev: 5 }, { rev: 9 }, { rev: "7" }], 3), 9);
  assert.equal(maxRev([], 4), 4);
  assert.equal(maxRev([{ rev: "x" }], 2), 2);
});
test("a pull reads the last revs again, so rows committed late are not missed", () => {
  assert.equal(pullFrom(0), 0);
  assert.equal(pullFrom(undefined), 0);
  assert.equal(pullFrom(OVERLAP + 50), 50);
  assert.ok(OVERLAP > 200); // more than one upsert chunk
});
test("signing out on purpose does not say the session expired", async () => {
  fakeCloud(() => reply(204));
  await Cloud.setSession(sessionFrom(tokenReply("a1")));
  await Cloud.signOut();
  assert.equal(Cloud.expired, null);
});
test("only a refused refresh token ends the session; a busy server does not", () => {
  assert.equal(refused({ status: 400, code: "refresh_token_not_found" }), true);
  assert.equal(refused({ status: 429, code: "over_request_rate_limit" }), false);
  assert.equal(refused({ status: 400, code: "over_request_rate_limit" }), false);
  assert.equal(refused({ status: 0, code: "timeout" }), false);
});
test("a missing table is reported as missing tables", () => {
  assert.equal(errorCode(404, { code: "42P01", message: "relation does not exist" }), "no_tables");
});
test("sign-up for an address that already has an account is refused", async () => {
  fakeCloud(() => reply(200, { id: UID, email: "a@b.pl", identities: [] }));
  await assert.rejects(Cloud.signUp("a@b.pl", "secret123", "https://x/"), e => e.code === "user_already_exists");
  assert.equal(accountExists({ identities: [{ provider: "email" }] }), false);
  assert.equal(accountExists({ id: UID }), false); // older servers without identities: treated as new
});
test("mail limits are explained: wait N seconds, or the hourly quota", () => {
  assert.match(cloudErrorText({ code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 42 seconds." }), /42/);
  assert.notEqual(cloudErrorText({ code: "over_email_send_rate_limit", message: "email rate limit exceeded" }), cloudErrorText({ code: "over_request_rate_limit" }));
});
test("an address registered earlier but not confirmed is reported, not signed up again", async () => {
  const old = { id: UID, email: "a@b.pl", identities: [{ provider: "email" }], created_at: "2026-12-01T10:00:00Z", confirmation_sent_at: "2026-12-18T11:00:00Z" };
  fakeCloud(() => reply(200, old));
  await assert.rejects(Cloud.signUp("a@b.pl", "secret123", "https://x/"), e => e.code === "user_unconfirmed");
  assert.equal(registeredBefore({ created_at: "2026-12-18T11:00:00.100Z", confirmation_sent_at: "2026-12-18T11:00:00.300Z" }), false); // a new user
  assert.equal(registeredBefore({ id: UID }), false);
});
test("an email limit without an error code is still read as the email limit", () => {
  assert.equal(errorCode(429, { code: 429, msg: "Email rate limit exceeded" }), "over_email_send_rate_limit");
});

test("the account type is Premium only when the server set it in app_metadata", () => {
  assert.equal(planOf({ app_metadata: { plan: "premium" } }), "premium");
  assert.equal(planOf({ app_metadata: { plan: "gold" } }), "free");
  assert.equal(planOf({ user_metadata: { plan: "premium" } }), "free"); // user_metadata can be changed by the person
  assert.equal(planOf(undefined), "free");
  assert.equal(sessionFrom({ ...tokenReply("a"), user: { id: UID, email: "a@b.pl", app_metadata: { plan: "premium" } } }).user.plan, "premium");
});

test("a missing delete function is reported as such", () => {
  assert.equal(errorCode(404, { code: "PGRST202", message: "Could not find the function" }), "no_function");
  assert.ok(cloudErrorText({ code: "no_function" }).length > 0);
});

test("deleting the account calls the RPC as the user and then forgets the session", async () => {
  const calls = fakeCloud(() => reply(204));
  await Cloud.setSession({ ...sessionFrom(tokenReply("a1")) });
  await Cloud.deleteAccount();
  assert.equal(calls[0].url, SUPABASE_URL + "/rest/v1/rpc/delete_my_account");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Authorization, "Bearer a1");
  assert.equal(Cloud.user, null);
});

test("a failed delete keeps the person signed in", async () => {
  fakeCloud(() => reply(500, { message: "boom" }));
  await Cloud.setSession({ ...sessionFrom(tokenReply("a1")) });
  await assert.rejects(Cloud.deleteAccount());
  assert.ok(Cloud.user);
});

test("a delete whose reply was lost is asked once more", async () => {
  let n = 0;
  const calls = fakeCloud(() => { if (!n++) throw new Error("dropped"); return reply(204); });
  await Cloud.setSession({ ...sessionFrom(tokenReply("a1")) });
  await Cloud.deleteAccount();
  assert.equal(calls.length, 2);
  assert.equal(Cloud.user, null);
});
test("PKCE challenge matches the RFC 7636 example", async () => {
  assert.equal(await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});
test("the return from Google is read from the query", () => {
  assert.deepEqual(parseAuthQuery("?code=0b8f3c2a-1111-2222"), { code: "0b8f3c2a-1111-2222" });
  assert.equal(parseAuthQuery("?error=access_denied&error_description=User+cancelled").description, "User cancelled");
  assert.equal(parseAuthQuery("?error=access_denied&error_code=oauth_cancelled").cancelled, true);
  assert.equal(parseAuthQuery("?code=<script>"), null);
  assert.equal(parseAuthQuery(""), null);
});
test("Sign in with Google: the code is exchanged with this phone's verifier, once", async () => {
  const calls = fakeCloud(() => reply(200, tokenReply("g1")));
  const url = new URL(await Cloud.oauthURL("google", "https://olezha00.github.io/Yummer/"));
  assert.equal(url.pathname, "/auth/v1/authorize");
  assert.equal(url.searchParams.get("provider"), "google");
  assert.equal(url.searchParams.get("code_challenge_method"), "s256");
  const pk = await Cloud.storage.loadPkce();
  assert.equal(url.searchParams.get("code_challenge"), await challengeFor(pk.verifier));
  const u = await Cloud.exchangeCode("testcode");
  assert.equal(u.id, UID);
  assert.equal(calls[0].url, SUPABASE_URL + "/auth/v1/token?grant_type=pkce");
  assert.deepEqual(JSON.parse(calls[0].body), { auth_code: "testcode", code_verifier: pk.verifier });
  await assert.rejects(Cloud.exchangeCode("testcode"), e => e.code === "oauth_not_started"); // one use only
  assert.equal(calls.length, 1);
});
test("a code that this phone did not ask for is never exchanged", async () => {
  const calls = fakeCloud(() => reply(200, tokenReply("x")));
  await assert.rejects(Cloud.exchangeCode("someone-elses-code"), e => e.code === "oauth_not_started");
  assert.equal(calls.length, 0);
  assert.equal(Cloud.session, null);
});
