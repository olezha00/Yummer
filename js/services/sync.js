import { IDB, Local, reloadFoods, reloadGoals, sanitizeGoals, watchDay } from "../data/store.js";
import { S } from "../state.js";
import { Cloud, cloudError } from "./cloud.js";

/* ---------- Cloud sync ----------
   The diary stays on the device (IndexedDB) and works offline as before. Each local change is noted in the
   outbox (data/store.js). When the person is signed in, sync sends the outbox to Supabase (push), then
   fetches rows other devices changed since the last time (pull, by the server's rev counter).
   A local change that is not sent yet always wins over what comes from the server.
   Nothing on the device is removed until the server has it: the first sign-in uploads everything, and
   signing out removes the diary from the phone only when no change is left unsent. */
export const TABLES = ["entries", "foods"];
const PAGE = 500, CHUNK = 200;
/* rev comes from a sequence when a row is written, but transactions commit in their own order: another
   device's upsert can hold lower revs and become visible after a higher rev was already read. Each pull
   therefore reads again the last OVERLAP revs (more than one upsert of CHUNK rows); rows that did not
   change are skipped on the device. */
export const OVERLAP = 500;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const Sync = {
  status: "off", // off | busy | ok | offline | error
  error: null, lastAt: 0, pending: 0,
  skipped: 0, // rows from the cloud that failed validation on this device
  onChange() {},
};
function set(status, error = null) { Sync.status = status; Sync.error = error; Sync.onChange(); }

/** Splits outbox records into rows to send per table; ids the server would refuse are dropped. */
export function planPush(list) {
  const out = { goals: null, bad: [] };
  for (const t of TABLES) out[t] = [];
  for (const r of list) {
    if (r.k === "kv:goals") out.goals = r;
    else if (TABLES.includes(r.store) && typeof r.id === "string" && ID.test(r.id)) out[r.store].push(r);
    else out.bad.push(r);
  }
  return out;
}
/** The row sent for one record: its data, or a delete marker when it is gone from the device. */
export const rowFor = (id, value) => value ? { id, data: value, deleted: false } : { id, data: null, deleted: true };
/** The highest rev in a page of rows (the position to continue from). */
/** Where a pull starts: a little before the last rev seen (see OVERLAP). */
export const pullFrom = last => Math.max(0, (last || 0) - OVERLAP);
export const maxRev = (rows, from = 0) => rows.reduce((m, r) => Math.max(m, Number.isSafeInteger(+r.rev) ? +r.rev : 0), from);

let running = null, again = false, timer = 0, deleting = false; // deleting: no new sync starts while the account is being deleted

/** Syncs a moment later, so a burst of changes goes up together. */
export function syncSoon(ms = 2000) {
  clearTimeout(timer);
  if (Cloud.user && !deleting) timer = setTimeout(() => { syncNow(); }, ms);
}

/** Sends and fetches changes now. Resolves when done; errors end up in Sync.status, never thrown. */
export function syncNow() {
  if (!Cloud.user || deleting) return Promise.resolve();
  if (running) { again = true; return running; }
  clearTimeout(timer);
  running = (async () => {
    set("busy");
    try {
      do { again = false; await link(Cloud.user); await push(); await pull(); } while (again && Cloud.user);
      Sync.lastAt = Date.now(); set(Cloud.user ? "ok" : "off");
    } catch (e) {
      const offline = ["offline", "network", "timeout"].includes(e?.code);
      set(!Cloud.user ? "off" : offline ? "offline" : "error", e);
    } finally {
      try { Sync.pending = (await Local.pending()).length; } catch {}
      running = null; Sync.onChange();
      if (again) { again = false; syncSoon(0); } // asked for while this run was finishing
    }
  })();
  return running;
}

/** Stops when the person signed out (or into another account) while a sync was running. */
function sameUser(uid) { if (!Cloud.user || Cloud.user.id !== uid) throw cloudError("session_expired"); }

async function push() {
  const uid = Cloud.user.id;
  const plan = planPush(await Local.pending());
  if (plan.bad.length) await Local.done(plan.bad);
  for (const t of TABLES) {
    for (let i = 0; i < plan[t].length; i += CHUNK) {
      const part = plan[t].slice(i, i + CHUNK);
      const rows = await Promise.all(part.map(async r => rowFor(r.id, await IDB.get(t, r.id))));
      sameUser(uid);
      await Cloud.rest(t + "?on_conflict=user_id,id", { method: "POST", body: rows, prefer: "resolution=merge-duplicates,return=minimal" });
      await Local.done(part);
    }
  }
  if (plan.goals) {
    const goals = sanitizeGoals(await IDB.get("kv", "goals"));
    sameUser(uid);
    if (goals) await Cloud.rest("settings?on_conflict=user_id", { method: "POST", body: [{ goals }], prefer: "resolution=merge-duplicates,return=minimal" });
    await Local.done([plan.goals]);
  }
}

async function pull() {
  const uid = Cloud.user.id;
  const sync = await IDB.get("kv", "sync");
  if (!sync || sync.userId !== uid) throw cloudError("not_linked");
  const rev = { ...(sync.rev || {}) };
  const save = async () => { sameUser(uid); await IDB.put("kv", { ...sync, rev }, "sync"); };
  const changedIn = new Set();
  let skipped = 0;
  for (const t of TABLES) {
    let from = pullFrom(rev[t]);
    for (;;) {
      const rows = await Cloud.rest(`${t}?select=id,data,deleted,rev&rev=gt.${from}&order=rev.asc&limit=${PAGE}`);
      if (!Array.isArray(rows) || !rows.length) break;
      sameUser(uid);
      const r = await Local.apply(t, rows.filter(x => x && typeof x.id === "string"));
      if (r.changed) changedIn.add(t);
      skipped += r.skipped;
      from = maxRev(rows, from); rev[t] = Math.max(rev[t] || 0, from); await save();
      if (rows.length < PAGE) break;
    }
  }
  Sync.skipped = skipped;
  const st = await Cloud.rest(`settings?select=goals,rev&rev=gt.${rev.settings || 0}`);
  if (Array.isArray(st) && st[0]) {
    sameUser(uid);
    if (await Local.applyGoals(st[0].goals)) changedIn.add("goals");
    rev.settings = maxRev(st, rev.settings || 0); await save();
  }
  if (changedIn.has("foods")) await reloadFoods();
  if (changedIn.has("entries")) await watchDay();
  if (changedIn.has("goals")) await reloadGoals();
}

/**
 * Ties this device to the signed-in account. Runs before every sync, so a sign-in that was cut off (the app
 * closed right after it) is finished later, and changes of another account are never sent to this one.
 * - The same account as before: nothing to do.
 * - First sign-in on this device: everything already here is noted for upload (sending it twice is harmless:
 *   rows are keyed by their id). The goals go up only when the account has none yet, so a second phone does
 *   not overwrite them.
 * - Another account's diary is on the device: it is removed only if all of it reached the server; otherwise
 *   the sign-in is refused, so nothing is lost.
 */
let linking = null;
export function link(user) {
  // One at a time: the sign-in form and a sync started by the app coming back may both call it.
  if (!linking) linking = doLink(user).finally(() => { linking = null; });
  return linking;
}
async function doLink(user) {
  const sync = await IDB.get("kv", "sync");
  if (sync && sync.userId === user.id) return;
  if (sync) {
    if ((await Local.pending()).length) throw cloudError("other_account", sync.email || "");
    await Local.wipe();
  }
  // An error here stops the linking (it is tried again on the next sync), so unknown goals never overwrite the account's.
  const st = await Cloud.rest("settings?select=goals");
  const serverGoals = Array.isArray(st) && !!(st[0] && st[0].goals);
  await Local.markAll(S.goalsSet && !serverGoals);
  await IDB.put("kv", { userId: user.id, email: user.email, rev: {} }, "sync");
}

/**
 * Signs out after sending what is left. The diary is removed from this device only when the server has all
 * of it (it comes back on the next sign-in): the device is linked to this account, this sync worked and no
 * change is left. Otherwise the person stays signed in. Returns { ok, left }.
 */
export async function signOut() {
  await syncNow();
  const left = (await Local.pending()).length, sync = await IDB.get("kv", "sync");
  const linked = !!(Cloud.user && sync && sync.userId === Cloud.user.id);
  if (left || !linked || Sync.status !== "ok") return { ok: false, left };
  await Cloud.signOut();
  await Local.wipe();
  set("off");
  return { ok: true, left: 0 };
}

/** Deletes the account and everything in it, in the cloud and on this phone. Unsent changes go too. */
export async function deleteAccount() {
  deleting = true; again = false; clearTimeout(timer);
  try {
    if (running) await running; // let a sync that is under way finish first, so it does not write after the delete
    await Cloud.deleteAccount();
    await Local.wipe();
    set("off");
  } finally { deleting = false; again = false; clearTimeout(timer); }
}
