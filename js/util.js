import { locale, tText } from "./i18n.js";

/* ---------- Helpers ---------- */
export const $ = (s, r = document) => r.querySelector(s);
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
export const r1 = n => Math.round((+n || 0) * 10) / 10;
export const fm = n => { n = +n || 0; return n >= 10 ? String(Math.round(n)) : String(r1(n)); };
export const pad = n => String(n).padStart(2, "0");
export const dkey = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
export const fromKey = k => { const [y,m,d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
export const shift = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dkey(d); };
export const today = () => dkey(new Date());
/* The date key picked in an <input type="date">, or null when it is empty or not a real calendar date. */
export function pickedDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const k = m[0];
  return +m[1] >= 1900 && dkey(fromKey(k)) === k ? k : null;
}
export function dateLabel(k) {
  const td = today();
  if (k === td) return tText("day.today"); if (k === shift(td, -1)) return tText("day.yesterday"); if (k === shift(td, 1)) return tText("day.tomorrow");
  return fromKey(k).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
}
/* The short weekday and the date ("Mon, 14 December"), shown under Today, Yesterday and Tomorrow; other days already show their date. */
export function dateSub(k) {
  const td = today();
  if (![td, shift(td, -1), shift(td, 1)].includes(k)) return "";
  const d = fromKey(k), loc = locale();
  const wd = d.toLocaleDateString(loc, { weekday: "short" }).replace(/\.$/, "");
  return wd.charAt(0).toUpperCase() + wd.slice(1) + ", " + d.toLocaleDateString(loc, { day: "numeric", month: "long" });
}
export const scale = (f, g) => ({ kcal: f.kcal * g / 100, protein: f.protein * g / 100, fat: f.fat * g / 100, carbs: f.carbs * g / 100 });
export const uidLocal = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ł/g, "l");

export function blobToB64(blob) { return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.onerror = rej; fr.readAsDataURL(blob); }); }
export const uid2 = () => (crypto.randomUUID ? crypto.randomUUID() : uidLocal());
export function clean(o) { const out = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v; return out; }
/* Pixels of the layout viewport hidden below the visible area (the on-screen keyboard on iOS). */
export const keyboardInset = (layoutH, vvH, vvTop) => Math.max(0, Math.round((+layoutH || 0) - (+vvH || 0) - (+vvTop || 0)));
/* True when a scroll box cannot move further for a finger drag of dy px (dy > 0 drags down, towards the top of the list). */
export const panelBlocks = (top, height, client, dy) => height <= client + 1 || (dy > 0 && top <= 0) || (dy < 0 && top + client >= height - 1);
/* True for elements that type with the on-screen keyboard (enabled, editable text fields), so tapping them must not close it. */
const TEXT_TYPES = /^(|text|search|email|number|tel|url|password)$/i;
export const keepsKeyboard = el => !!el && !el.disabled && !el.readOnly &&
  (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TEXT_TYPES.test(el.type || "")) || !!el.isContentEditable);
/* My foods' sticky head after a page scroll to y: { shown, anchor }. Shown while the page is above where it
   sticks (start + its height); further down a scroll down of 8px hides it and a scroll up of 8px brings it back. */
export function stickyHeadState(prev, y, start, height) {
  if (y <= start + height) return { shown: true, anchor: y };
  if (prev.shown) return y > prev.anchor + 8 ? { shown: false, anchor: y } : { shown: true, anchor: Math.min(prev.anchor, y) };
  return y < prev.anchor - 8 ? { shown: true, anchor: y } : { shown: false, anchor: Math.max(prev.anchor, y) };
}
/* The search header's state after a scroll to y: { pinned, anchor }. Unpinned, it scrolls with the list
   like any other row. A scroll down unpins it at once (2px for jitter), so it never lingers; a scroll up of
   8px pins it to the top, where it stays until the next scroll down. `anchor` is where the current scroll
   direction began, so slow scrolls add up. At or above its own place (y <= start) it needs no pinning. */
export function headState(prev, y, start) {
  if (y <= start) return { pinned: false, anchor: y };
  if (prev.pinned) return y > prev.anchor + 2 ? { pinned: false, anchor: y } : { pinned: true, anchor: Math.min(prev.anchor, y) };
  return y < prev.anchor - 8 ? { pinned: true, anchor: y } : { pinned: false, anchor: Math.max(prev.anchor, y) };
}
/* How far a scroll box must scroll so a field (fieldTop..fieldBottom) shows between viewTop and viewBottom
   with `margin` px to spare: > 0 scrolls down, < 0 up, 0 when it is already in view. A field taller than
   the view lines up its top. */
export function revealDelta(fieldTop, fieldBottom, viewTop, viewBottom, margin = 12) {
  const top = viewTop + margin, bottom = viewBottom - margin;
  if (fieldTop < top) return Math.round(fieldTop - top);
  if (fieldBottom > bottom) return Math.round(Math.min(fieldBottom - bottom, fieldTop - top));
  return 0;
}
/* Weeks of the month (`month` 1–12) for a calendar that starts on Monday: rows of 7 date keys, with null
   for the days of the next or previous month. */
export function monthGrid(year, month) {
  const first = new Date(year, month - 1, 1), days = new Date(year, month, 0).getDate();
  const lead = (first.getDay() + 6) % 7, cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(year + "-" + pad(month) + "-" + pad(d));
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
/* The month "YYYY-MM" moved by n months. */
export function shiftMonth(ym, n) {
  const [y, m] = String(ym).split("-").map(Number), d = new Date(y, m - 1 + n, 1);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1);
}
