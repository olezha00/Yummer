import { IDB } from "../data/store.js";
import { tText } from "../i18n.js";

/* ---------- Cloud account (Supabase Auth and its REST API, called with fetch) ----------
   The publishable key is public by design: it only lets the page talk to the project. What a request may
   read or write is decided by Row Level Security on the server (supabase/schema.sql): without a signed-in
   user nothing at all, with one only that user's own rows.
   The session (access and refresh token) is kept in IndexedDB on this device, like the rest of the diary. */
export const SUPABASE_URL = "https://bbenccylornhutyifdzp.supabase.co";
// Publishable key: public by design (it is in every page that talks to Supabase); RLS protects the data.
// gitleaks flags any key-like string, so this line is allowed on purpose (owner decision, PR #33).
export const SUPABASE_KEY = "sb_publishable_v0w8P8GcD0Nvrnk8swkoeA_d4jfs2j_"; // gitleaks:allow
const TIMEOUT = 20000;

/** An error from an account or sync call: code says what went wrong (see cloudErrorText), status is the HTTP status. */
export function cloudError(code, message, status = 0) { return Object.assign(new Error(message || code), { code, status }); }

/** Reads the error code out of an Auth or REST error body; older Auth servers only send a message. */
export function errorCode(status, body) {
  const b = body && typeof body === "object" ? body : {};
  const code = b.error_code || b.code;
  if (typeof code === "string" && /^[a-z_]+$/i.test(code) && !/^\d/.test(code)) return code;
  const msg = String(b.msg || b.error_description || b.message || b.error || "");
  if (/invalid login credentials/i.test(msg)) return "invalid_credentials";
  if (/email not confirmed/i.test(msg)) return "email_not_confirmed";
  if (/already registered/i.test(msg)) return "user_already_exists";
  if (/password should be|weak password/i.test(msg)) return "weak_password";
  if (/email rate limit|after \d+ seconds?/i.test(msg)) return "over_email_send_rate_limit";
  if (status === 429) return "over_request_rate_limit";
  if (typeof code === "string" && code === "PGRST202") return "no_function";
  if (typeof code === "string" && /^(PGRST20[05]|42P01)$/.test(code)) return "no_tables";
  if (typeof code === "string" && code === "42501") return "forbidden";
  return "http_" + status;
}

/** Text for the person about a failed account or sync call. */
export function cloudErrorText(e) {
  const c = e?.code || "";
  if (c === "offline" || c === "network") return tText("account.err.network");
  if (c === "timeout") return tText("account.err.timeout");
  if (c === "invalid_credentials" || c === "invalid_grant") return tText("account.err.credentials");
  if (c === "email_not_confirmed") return tText("account.err.notConfirmed");
  if (c === "user_already_exists" || c === "email_exists") return tText("account.err.exists");
  if (c === "user_unconfirmed") return tText("account.err.existsUnconfirmed");
  if (c === "weak_password") return tText("account.err.weakPassword");
  if (c === "same_password") return tText("account.err.samePassword");
  if (c === "validation_failed" || c === "email_address_invalid") return tText("account.err.badEmail");
  // "you can only request this after 42 seconds": one letter per address per minute.
  const wait = /after (\d+) seconds?/i.exec(e?.message || "");
  if (wait) return tText("account.err.waitSeconds", { n: wait[1] });
  // The project's mail quota: Supabase's built-in mail service sends only a few letters per hour for the whole project.
  if (c === "over_email_send_rate_limit") return tText("account.err.emailQuota");
  if (/rate_limit/.test(c)) return tText("account.err.rateLimit");
  if (c === "no_tables") return tText("sync.err.noTables");
  if (c === "no_function") return tText("profile.err.noDelete");
  if (c === "forbidden") return tText("sync.err.forbidden");
  if (c === "oauth_not_started") return tText("account.err.oauthStale");
  if (c === "session_expired") return tText("account.err.expired");
  return tText("account.err.other", { msg: String(e?.message || c).slice(0, 160) });
}

/**
 * Reads what Supabase puts after "#" in the link from a confirmation or password reset email:
 * access_token, refresh_token, type (signup, recovery…) or error_code and error_description.
 * Returns null when the hash is not from Supabase.
 */
export function parseAuthHash(hash) {
  const p = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  if (p.has("error") || p.has("error_code") || p.has("error_description"))
    return { error: (p.get("error_code") || p.get("error") || "error").slice(0, 60), description: (p.get("error_description") || "").slice(0, 200) };
  const token = p.get("access_token");
  if (!token) return null;
  return { token, type: p.get("type") || "" };
}

/** The account type: "premium" only when the server set app_metadata.plan (people cannot change app_metadata themselves). */
export const planOf = user => user?.app_metadata?.plan === "premium" ? "premium" : "free";

/**
 * Reads what Supabase puts after "?" when it sends the person back from Google: code (to exchange for a session,
 * PKCE flow) or error and error_description. Returns null otherwise.
 */
export function parseAuthQuery(search) {
  const p = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  if (p.has("error") || p.has("error_description"))
    return { error: (p.get("error_code") || p.get("error") || "error").slice(0, 60), description: (p.get("error_description") || "").slice(0, 200),
      cancelled: p.get("error") === "access_denied" };
  const code = p.get("code");
  return code && /^[\w-]{8,200}$/.test(code) ? { code } : null;
}

/* PKCE (RFC 7636): the phone keeps a random secret (verifier) and sends only its SHA-256 (challenge) to Google's
   sign-in. The code that comes back works only together with the verifier, so a code from someone else's link
   can never sign this phone into their account. */
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function newVerifier() { const a = new Uint8Array(32); crypto.getRandomValues(a); return b64url(a); }
export async function challengeFor(verifier) { return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))); }
const PKCE_TTL = 15 * 60000; // a sign-in with Google must come back within 15 minutes

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Keeps only the fields the app needs from an Auth token reply. null when it is not a usable session. */
export function sessionFrom(j, now = Date.now()) {
  if (!j || typeof j.access_token !== "string" || typeof j.refresh_token !== "string" || !j.user || !UUID.test(j.user.id || "")) return null;
  const expiresAt = Number.isFinite(+j.expires_at) && +j.expires_at > 0 ? +j.expires_at * 1000 : now + (Number.isFinite(+j.expires_in) ? +j.expires_in : 3600) * 1000;
  return { access: j.access_token, refresh: j.refresh_token, expiresAt, user: { id: j.user.id, email: typeof j.user.email === "string" ? j.user.email.slice(0, 254) : "", plan: planOf(j.user) } };
}

/** True when the Auth server says the refresh token is no good (not when it is only busy). */
export const refused = e => [400, 401, 403].includes(e?.status) && !/rate_limit/.test(e?.code || "");

/** True when a sign-up reply is Supabase's stand-in for an address that already has a confirmed account. */
export const accountExists = j => !!(j && typeof j === "object" && Array.isArray(j.identities) && j.identities.length === 0);

/** True when a sign-up reply is for a user created well before this letter (registered earlier, not confirmed).
 *  Both times come from the server, so the phone's clock does not matter. */
export function registeredBefore(j) {
  const created = Date.parse(j?.created_at), sent = Date.parse(j?.confirmation_sent_at);
  return Number.isFinite(created) && Number.isFinite(sent) && sent - created > 60000;
}

export const Cloud = {
  session: null,
  /** The account whose session ended because the server refused to refresh it (Settings says so). */
  expired: null,
  // Replaceable in tests.
  fetch: (...a) => fetch(...a),
  storage: { load: () => IDB.get("kv", "auth"), save: s => IDB.put("kv", s, "auth"), clear: () => IDB.del("kv", "auth"),
    loadPkce: () => IDB.get("kv", "pkce"), savePkce: v => IDB.put("kv", v, "pkce"), clearPkce: () => IDB.del("kv", "pkce") },
  onChange() {},

  get user() { return this.session ? this.session.user : null; },

  async load() {
    const s = await this.storage.load();
    if (s && s.access && s.refresh && s.user && UUID.test(s.user.id || "")) this.session = s;
  },
  async setSession(s) {
    this.session = s;
    if (s) { this.expired = null; await this.storage.save(s); } else await this.storage.clear();
    this.onChange();
  },

  /** One request to Supabase. token: a user's access token; without it only the publishable key is sent. */
  async call(path, { method = "GET", body, token, prefer } = {}) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) throw cloudError("offline");
    const headers = { apikey: SUPABASE_KEY };
    if (token) headers.Authorization = "Bearer " + token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT);
    let r;
    try { r = await this.fetch(SUPABASE_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer" }); }
    catch (e) { throw cloudError(ctl.signal.aborted ? "timeout" : "network", e?.message); }
    finally { clearTimeout(timer); }
    const text = await r.text().catch(() => "");
    let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) throw cloudError(errorCode(r.status, j), (j && (j.msg || j.message || j.error_description)) || "HTTP " + r.status, r.status);
    return j;
  },

  /** The address that starts "Sign in with Google" (Supabase sends the person on to Google, then back to redirectTo). */
  async oauthURL(provider, redirectTo) {
    const verifier = newVerifier();
    await this.storage.savePkce({ verifier, at: Date.now() });
    const q = new URLSearchParams({ provider, redirect_to: redirectTo, code_challenge: await challengeFor(verifier), code_challenge_method: "s256" });
    return SUPABASE_URL + "/auth/v1/authorize?" + q;
  },
  /** Turns the code from Google's return into a session. Only a sign-in started on this phone (its verifier) counts. */
  async exchangeCode(code) {
    const p = await this.storage.loadPkce();
    await this.storage.clearPkce(); // one use only
    if (!p || typeof p.verifier !== "string" || !(Date.now() - p.at < PKCE_TTL)) throw cloudError("oauth_not_started");
    const s = sessionFrom(await this.call("/auth/v1/token?grant_type=pkce", { method: "POST", body: { auth_code: code, code_verifier: p.verifier } }));
    if (!s) throw cloudError("bad_reply");
    await this.setSession(s);
    return s.user;
  },

  /** Creates an account. With "Confirm email" on, Supabase sends a letter and returns no session yet. */
  async signUp(email, password, redirectTo) {
    const j = await this.call("/auth/v1/signup?redirect_to=" + encodeURIComponent(redirectTo), { method: "POST", body: { email, password } });
    const s = sessionFrom(j);
    if (s) { await this.setSession(s); return { confirm: false }; }
    // With "Confirm email" on, Supabase does not say an address is taken (so outsiders cannot probe for accounts):
    // it answers with a stand-in user that has no identities, and sends no letter. That means the account exists.
    if (accountExists(j)) throw cloudError("user_already_exists");
    // An address registered earlier but never confirmed: Supabase sends the confirmation letter again.
    if (registeredBefore(j)) throw cloudError("user_unconfirmed");
    return { confirm: true };
  },
  async signIn(email, password) {
    const s = sessionFrom(await this.call("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } }));
    if (!s) throw cloudError("bad_reply");
    await this.setSession(s);
    return s.user;
  },
  /** Sends the confirmation letter again. */
  resend(email, redirectTo) {
    return this.call("/auth/v1/resend?redirect_to=" + encodeURIComponent(redirectTo), { method: "POST", body: { type: "signup", email, options: { emailRedirectTo: redirectTo } } });
  },
  /** Sends a letter with a link to set a new password. */
  recover(email, redirectTo) {
    return this.call("/auth/v1/recover?redirect_to=" + encodeURIComponent(redirectTo), { method: "POST", body: { email } });
  },
  /** Sets a new password with the one-time token from the reset letter. The token is not kept. */
  async setPassword(token, password) {
    const u = await this.call("/auth/v1/user", { method: "PUT", body: { password }, token });
    await this.call("/auth/v1/logout?scope=local", { method: "POST", token }).catch(() => {});
    return u && typeof u.email === "string" ? u.email : "";
  },
  /** The email of the account a one-time token belongs to. */
  async emailOf(token) { const u = await this.call("/auth/v1/user", { token }); return u && typeof u.email === "string" ? u.email : ""; },

  /** Signs this device out. The server forgets this session even when the request fails later. */
  async signOut() {
    const s = this.session;
    await this.setSession(null);
    if (s) await this.call("/auth/v1/logout?scope=local", { method: "POST", token: s.access }).catch(() => {});
  },

  /** Deletes the account on the server (supabase/schema.sql: delete_my_account), with all its rows, then forgets the session. */
  async deleteAccount() {
    const del = () => this.rest("rpc/delete_my_account", { method: "POST", body: {} });
    // A lost reply may hide a delete that worked: asking again is safe (it then deletes nothing and still succeeds).
    try { await del(); } catch (e) { if (!["network", "timeout"].includes(e?.code)) throw e; await del(); }
    await this.setSession(null);
  },

  /** A valid access token, refreshed first when it ends within a minute. One refresh at a time. */
  async token() {
    const s = this.session;
    if (!s) throw cloudError("session_expired");
    if (s.expiresAt - Date.now() > 60000) return s.access;
    return this.refresh();
  },
  refresh() {
    if (this.refreshing) return this.refreshing;
    const s = this.session;
    this.refreshing = (async () => {
      try {
        const ns = sessionFrom(await this.call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: s.refresh } }));
        if (!ns) throw cloudError("bad_reply");
        if (this.session === s) await this.setSession(ns);
        return ns.access;
      } catch (e) {
        // A refresh token that the server refuses will never work again: the person has to sign in again.
        // A busy server (429) or a timeout is not a refusal: the session stays and the next sync tries again.
        if (refused(e) && this.session === s) { await this.setSession(null); this.expired = s.user; this.onChange(); throw cloudError("session_expired"); }
        throw e;
      } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  },

  /** A call to the REST API as the signed-in user; refreshes the token once if the server says it expired. */
  async rest(path, opts = {}) {
    try { return await this.call("/rest/v1/" + path, { ...opts, token: await this.token() }); }
    catch (e) {
      if (e.status !== 401 || !this.session) throw e;
      return this.call("/rest/v1/" + path, { ...opts, token: await this.refresh() });
    }
  },
};
