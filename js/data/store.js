import { DEFAULT_GOALS } from "./foods.js";
import { changed, S } from "../state.js";
import { tText } from "../i18n.js";
import { clean, norm, uid2 } from "../util.js";

/* ---------- Data layer: IndexedDB on this device ---------- */
export const IDB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const rq = indexedDB.open("yummer", 2);
      rq.onupgradeneeded = ev => {
        const d = rq.result;
        if (ev.oldVersion < 1) {
          const en = d.createObjectStore("entries", { keyPath: "id" }); en.createIndex("date", "date"); en.createIndex("createdAt", "createdAt");
          d.createObjectStore("foods", { keyPath: "id" });
          d.createObjectStore("kv");
        }
        // Version 2: the outbox lists local changes not yet sent to the cloud ("entries:<id>", "foods:<id>", "kv:goals").
        if (ev.oldVersion < 2) d.createObjectStore("outbox", { keyPath: "k" });
      };
      rq.onsuccess = () => {
        this.db = rq.result;
        // A newer version of the app in another tab wants to upgrade the database: let it, and reload into it.
        this.db.onversionchange = () => { this.db.close(); location.reload(); };
        res();
      };
      // An older version open in another tab holds the database: say so instead of loading for ever.
      rq.onblocked = () => rej(new Error(tText("app.storageBlocked")));
      rq.onerror = () => rej(rq.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const txn = this.db.transaction(store, mode); const st = txn.objectStore(store); let out;
      const r = fn(st); if (r) r.onsuccess = () => { out = r.result; };
      txn.oncomplete = () => res(out); txn.onerror = () => rej(txn.error); txn.onabort = () => rej(txn.error);
    });
  },
  all(store) { return this.tx(store, "readonly", st => st.getAll()); },
  byDate(date) { return this.tx("entries", "readonly", st => st.index("date").getAll(date)); },
  put(store, v, key) { return this.tx(store, "readwrite", st => key === undefined ? st.put(v) : st.put(v, key)); },
  get(store, key) { return this.tx(store, "readonly", st => st.get(key)); },
  del(store, key) { return this.tx(store, "readwrite", st => st.delete(key)); },
  clear(store) { return this.tx(store, "readwrite", st => st.clear()); },
  /**
   * Writes local changes in ONE transaction and notes each one in the outbox, so cloud sync sends it.
   * ops: [{ store, value, key? }] to put, [{ store, del: key }] to delete. Then tells the sync (onLocalWrite).
   */
  async commit(ops) {
    if (!ops.length) return;
    const names = [...new Set(ops.map(o => o.store)), "outbox"];
    await new Promise((res, rej) => {
      const txn = this.db.transaction(names, "readwrite"), ob = txn.objectStore("outbox");
      for (const o of ops) {
        const st = txn.objectStore(o.store), del = "del" in o;
        if (del) st.delete(o.del); else if (o.key !== undefined) st.put(o.value, o.key); else st.put(o.value);
        const key = del ? o.del : o.key !== undefined ? o.key : o.value.id;
        ob.put({ k: o.store + ":" + key, store: o.store, id: key, seq: nextSeq() });
      }
      txn.oncomplete = () => res(); txn.onerror = () => rej(txn.error); txn.onabort = () => rej(txn.error);
    });
    hooks.localWrite();
  },
  /** Walks an index newest-first and stops as soon as visit() returns false. */
  scanDesc(store, index, visit) {
    return new Promise((res, rej) => {
      const txn = this.db.transaction(store, "readonly");
      const rq = txn.objectStore(store).index(index).openCursor(null, "prev");
      rq.onsuccess = () => { const c = rq.result; if (c && visit(c.value) !== false) c.continue(); };
      txn.oncomplete = () => res(); txn.onerror = () => rej(txn.error); txn.onabort = () => rej(txn.error);
    });
  },
};
/* Outbox records carry a growing seq: sync removes a record only if it was not changed again while sending. */
let seqN = 0;
const nextSeq = () => Date.now() * 1000 + (seqN++ % 1000);
/** Set by main.js: called after every local change, so the cloud sync can send it soon. */
export const hooks = { localWrite() {} };

export async function reloadFoods() { S.foods = await IDB.all("foods"); changed(); }
export async function watchDay() { const d = S.date; const list = await IDB.byDate(d); if (S.date === d) { S.entries = list; changed(); } }

export async function reloadGoals() {
  const g = sanitizeGoals(await IDB.get("kv", "goals"));
  S.goals = g || { ...DEFAULT_GOALS }; S.goalsSet = !!g; changed();
}

/* ---------- What cloud sync needs from the device storage (services/sync.js) ---------- */
const SANITIZE = { entries: e => sanitizeEntry(e), foods: f => sanitizeFood(f) };
function txnDone(txn) { return new Promise((res, rej) => { txn.oncomplete = () => res(); txn.onerror = () => rej(txn.error); txn.onabort = () => rej(txn.error); }); }
export const Local = {
  /** Every local change not yet sent: [{ k, store, id, seq }]. */
  pending() { return IDB.all("outbox"); },
  /** Forgets sent changes, except those changed again while they were being sent (another seq). */
  done(list) {
    const txn = IDB.db.transaction("outbox", "readwrite"), ob = txn.objectStore("outbox");
    for (const r of list) { const g = ob.get(r.k); g.onsuccess = () => { if (g.result && g.result.seq === r.seq) ob.delete(r.k); }; }
    return txnDone(txn);
  },
  /** Notes every entry and product on this device (and the goals, if asked) for sending: the first sign-in uploads them. */
  async markAll(withGoals) {
    const txn = IDB.db.transaction(["entries", "foods", "outbox"], "readwrite"), ob = txn.objectStore("outbox");
    for (const store of ["entries", "foods"]) {
      const rq = txn.objectStore(store).getAllKeys();
      rq.onsuccess = () => { for (const id of rq.result) ob.put({ k: store + ":" + id, store, id, seq: nextSeq() }); };
    }
    if (withGoals) ob.put({ k: "kv:goals", store: "kv", id: "goals", seq: nextSeq() });
    await txnDone(txn);
  },
  /**
   * Stores rows that came from the cloud: [{ id, data, deleted }] for entries and foods. A record changed on this
   * device and not sent yet is left alone: the local change goes up next and wins. Only valid records are stored.
   * Returns { changed: records that really changed here, skipped: rows that failed validation }.
   */
  async apply(store, rows) {
    let changed = 0, skipped = 0;
    const txn = IDB.db.transaction([store, "outbox"], "readwrite"), st = txn.objectStore(store), ob = txn.objectStore("outbox");
    for (const row of rows) {
      const v = row.deleted ? null : SANITIZE[store](row.data);
      if (!row.deleted && !(v && v.id === row.id)) { skipped++; continue; }
      const g = ob.get(store + ":" + row.id);
      g.onsuccess = () => {
        if (g.result) return;
        const cur = st.get(row.id);
        cur.onsuccess = () => {
          if (row.deleted) { if (cur.result) { st.delete(row.id); changed++; } return; }
          const next = clean(v);
          // Compare the validated forms, so a different key order alone does not count as a change.
          const was = cur.result && SANITIZE[store](cur.result);
          if (!was || JSON.stringify(clean(was)) !== JSON.stringify(next)) { st.put(next); changed++; }
        };
      };
    }
    await txnDone(txn);
    return { changed, skipped };
  },
  /** Goals from the cloud; skipped while a local change to them waits to be sent. True when stored. */
  async applyGoals(goals) {
    const g = sanitizeGoals(goals); if (!g) return false;
    let stored = false;
    const txn = IDB.db.transaction(["kv", "outbox"], "readwrite"), ob = txn.objectStore("outbox");
    const rq = ob.get("kv:goals");
    rq.onsuccess = () => { if (!rq.result) { txn.objectStore("kv").put(g, "goals"); stored = true; } };
    await txnDone(txn);
    return stored;
  },
  /** Removes the diary from this device (entries, products, goals, unsent changes, sync position). */
  async wipe() {
    const txn = IDB.db.transaction(["entries", "foods", "outbox", "kv"], "readwrite");
    for (const s of ["entries", "foods", "outbox"]) txn.objectStore(s).clear();
    const kv = txn.objectStore("kv"); kv.delete("goals"); kv.delete("sync");
    await txnDone(txn);
    S.entries = []; S.foods = [];
    await reloadGoals();
  },
};

export const Data = {
  async saveGoals(g) { S.goals = g; S.goalsSet = true; await IDB.commit([{ store: "kv", value: g, key: "goals" }]); changed(); },
  async addFood(f) { const id = uid2(); await IDB.commit([{ store: "foods", value: clean({ ...f, id, createdAt: Date.now() }) }]); await reloadFoods(); return id; },
  async updateFood(id, f) { const cur = await IDB.get("foods", id); await IDB.commit([{ store: "foods", value: clean({ ...cur, ...f, id }) }]); await reloadFoods(); },
  async deleteFood(id) { await IDB.commit([{ store: "foods", del: id }]); await reloadFoods(); },
  async addEntry(e) { await this.addEntries([e]); },
  /** Adds several diary entries in one transaction and refreshes the day once. */
  async addEntries(list) {
    const now = Date.now();
    await IDB.commit(list.map((e, i) => ({ store: "entries", value: clean({ ...e, id: uid2(), createdAt: now + i }) })));
    await watchDay();
  },
  async updateEntry(id, e) { const cur = (await IDB.get("entries", id)) || {}; await IDB.commit([{ store: "entries", value: clean({ ...cur, ...e, id }) }]); await watchDay(); },
  /** Puts back an entry exactly as it was (Undo after a delete). */
  async restoreEntry(e) { await IDB.commit([{ store: "entries", value: e }]); await watchDay(); },
  async deleteEntry(id) { await IDB.commit([{ store: "entries", del: id }]); await watchDay(); },
  /** Recent foods for the add sheet: the last time this meal was eaten first, then the latest meal, then other recent foods. */
  async recent(meal, date) {
    // Newest first via the createdAt index; reads a bounded slice of the diary instead of all of it.
    // Only entries with per-100 values can be added again, so a meal holding none of them is skipped
    // and "the last lunch" is the last lunch with foods to repeat.
    const list = []; let n = 0;
    await IDB.scanDesc("entries", "createdAt", e => { if (e.per100) list.push(e); return ++n < RECENT_SCAN; });
    return orderRecent(list, meal, date);
  },
  async exportAll() {
    return { app: "yummer", version: 1, exportedAt: new Date().toISOString(), goals: await IDB.get("kv", "goals") || null, foods: await IDB.all("foods"), entries: await IDB.all("entries") };
  },
  async importAll(d) {
    if (!d || d.app !== "yummer" || !Array.isArray(d.entries) || !Array.isArray(d.foods)) throw new Error(tText("backup.notYummer"));
    const foods = d.foods.map(sanitizeFood).filter(Boolean), entries = d.entries.map(sanitizeEntry).filter(Boolean);
    const goals = sanitizeGoals(d.goals);
    // one transaction: all records land, or none do
    await IDB.commit([...foods.map(value => ({ store: "foods", value })), ...entries.map(value => ({ store: "entries", value }))]);
    if (goals) await this.saveGoals(goals);
    await reloadFoods(); await watchDay();
    return { foods: foods.length, entries: entries.length, skipped: d.foods.length + d.entries.length - foods.length - entries.length };
  },
};

const RECENT_SCAN = 300;
/**
 * Orders recent diary entries (newest logged first) for the add sheet, one per food:
 * the foods of the last `meal` by diary date, then those of the latest meal of any kind
 * (neither is the meal on `date` being filled now), then other recent foods until there are `limit`.
 * Both meals are always shown whole.
 */
export function orderRecent(entries, meal, date, limit = 12) {
  const occ = e => e.date + "|" + e.meal;
  // the latest by diary date; among equal dates, the one logged last (entries come newest first)
  const latestOf = list => list.reduce((b, e) => (!b || e.date > b.date ? e : b), null);
  const past = entries.filter(e => occ(e) !== date + "|" + meal); // the meal being filled now is neither group
  const latest = latestOf(past), same = latestOf(past.filter(e => e.meal === meal));
  const groups = [same && occ(same), latest && occ(latest)].filter(Boolean);
  const seen = new Set(), out = [];
  const take = e => { const k = norm(e.name); if (!seen.has(k)) { seen.add(k); out.push(e); } };
  for (const g of groups) for (const e of entries) if (occ(e) === g) take(e);
  for (const e of entries) { if (out.length >= limit) break; take(e); }
  return out;
}

/* ---------- Backup validation: only well-formed records are stored ---------- */
const num = (v, max = 100000) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10) / 10 : null; };
const str = (v, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const id = v => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null);
const MEAL_KEYS = ["breakfast", "lunch", "dinner", "snacks"];
const FOOD_SOURCES = ["custom", "off", "mine"];
function macros(o) { const m = { kcal: num(o.kcal), protein: num(o.protein), fat: num(o.fat), carbs: num(o.carbs) }; return Object.values(m).every(x => x != null) ? m : null; }

export function sanitizeFood(f) {
  if (!f || typeof f !== "object") return null;
  const m = macros(f), fid = id(f.id), name = str(f.name);
  if (!m || !fid || !name) return null;
  const barcode = typeof f.barcode === "string" && /^\d{6,14}$/.test(f.barcode) ? f.barcode : null;
  return { id: fid, name, brand: str(f.brand, 100), barcode, ...m, serving: num(f.serving, 5000), source: FOOD_SOURCES.includes(f.source) ? f.source : "custom", createdAt: num(f.createdAt, 1e13) || Date.now() };
}
export function sanitizeEntry(e) {
  if (!e || typeof e !== "object") return null;
  const m = macros(e), eid = id(e.id), name = str(e.name), grams = num(e.grams, 10000);
  if (!m || !eid || !name || grams == null || typeof e.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) || !MEAL_KEYS.includes(e.meal)) return null;
  const per = e.per100 && macros(e.per100);
  return { id: eid, date: e.date, meal: e.meal, name, grams, ...m, per100: per ? { ...per, serving: num(e.per100.serving, 5000) } : null,
    foodId: id(e.foodId), estimated: e.estimated === true || undefined, createdAt: num(e.createdAt, 1e13) || Date.now() };
}
export function sanitizeGoals(g) {
  if (!g || typeof g !== "object") return null;
  const out = { kcal: num(g.kcal, 10000), protein: num(g.protein, 1000), fat: num(g.fat, 1000), carbs: num(g.carbs, 2000) };
  return Object.values(out).every(x => x != null) ? out : null;
}

/** Validates one AI-estimated item (description or label). Returns null when it is out of range. */
export function sanitizeAIItem(i) {
  if (!i || typeof i !== "object") return null;
  const name = str(i.name), grams = num(i.grams, 5000);
  if (!name || !(grams > 0)) return null;
  const m = { kcal: num(i.kcal, 10000), protein: num(i.protein, 10000), fat: num(i.fat, 10000), carbs: num(i.carbs, 10000) };
  if (Object.values(m).some(x => x == null)) return null;
  return { name, grams, ...m };
}
/** Validates nutrition read from a label photo; bad fields become null so the user fills them in. */
export function sanitizeLabel(r) {
  if (!r || typeof r !== "object") return {};
  const bc = r.barcode == null ? "" : String(r.barcode).replace(/\D/g, "");
  // An unreadable value comes back as null: keep it null (Number(null) would turn it into 0).
  const opt = (v, max) => v == null || v === "" ? null : num(v, max);
  return { name: str(r.name), brand: str(r.brand, 100), barcode: /^\d{6,14}$/.test(bc) ? bc : null,
    kcal: opt(r.kcal, 1000), protein: opt(r.protein, 100), fat: opt(r.fat, 100), carbs: opt(r.carbs, 100), serving: opt(r.serving, 5000) || null };
}
