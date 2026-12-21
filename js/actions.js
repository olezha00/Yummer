import { DEFAULT_GOALS, FOOD_SORTS, genericFoods, isOwnFood, MEAL_KEYS, mealForHour, mealLabel, searchFoods } from "./data/foods.js";
import { I18N, setLang, tText } from "./i18n.js";
import { findMatches } from "./data/match.js";
import { Data, IDB, sanitizeAIItem, watchDay } from "./data/store.js";
import { AI, ITEMS_SCHEMA, estimateFood, readLabel, saveAISettings } from "./services/ai.js";
import { Cloud, cloudErrorText } from "./services/cloud.js";
import { deleteAccount, link, signOut, Sync, syncNow } from "./services/sync.js";
import { checkDigitOk, decodeBarcode, startScanner, stopScanner } from "./services/barcode.js";
import { hasTranslation, offAutoSearch, offByBarcode, offComplete, offErrorText, offSearchLive } from "./services/off.js";
import { S, ui } from "./state.js";
import { bindSwipe, closeOpenRow } from "./ui/swipe.js";
import { closeSheet, openSheet, previewHTML, readFoodForm, renderSheet, setStatus } from "./ui/sheet.js";
import { clearToast, foodsBody, measureFoodsHead, render, syncLine, toast, watchFoodsHead } from "./ui/views.js";
import { $, pickedDate, r1, scale, shift, shiftMonth, today } from "./util.js";

/* ---------- Photos (barcode or label) ---------- */
export let camPurpose = null;
export function pickPhoto(purpose) {
  camPurpose = purpose; const inp = $("#camInput"); inp.value = "";
  // A barcode needs one fresh shot; a label can be several photos (front and nutrition table), also from the library.
  const label = purpose === "label" || purpose === "labelForm";
  inp.multiple = label;
  if (label) inp.removeAttribute("capture"); else inp.setAttribute("capture", "environment");
  inp.click();
}

/** Opens the camera; `target` is where a scanned code goes: "search" looks the product up, "form" fills the
 *  barcode field of the product form. Without a camera it falls back to a photo. */
export function openScanner(target) {
  ui.sheet.status = "";
  startScanner({ onCode: c => { if (ui.sheet) target === "form" ? codeIntoForm(c) : handleCode(c); },
    onPhoto: () => pickPhoto(target === "form" ? "scanForm" : "scan"), onError: msg => setStatus(msg, true) });
}

/** Puts a scanned code into the product form, and fills still-empty fields from Open Food Facts when it knows the product. */
export async function codeIntoForm(code) {
  const digits = String(code).replace(/\s/g, "");
  if (!ui.sheet || ui.sheet.step !== "food") return;
  if (!/^\d{6,14}$/.test(digits)) return setStatus(tText("food.scanNotProduct"), true);
  const f = { ...($("#foodForm") ? readFoodForm() : ui.sheet.food), barcode: digits };   // keep what was typed meanwhile
  ui.sheet.food = f;
  if (!ui.sheet.id) ui.sheet.matches = findMatches(f, S.foods);
  setStatus(tText("food.barcodeScanned", { code: digits }));
  const blank = v => v == null || v === "";
  if (!navigator.onLine || !["name", "kcal", "protein", "fat", "carbs"].some(k => blank(f[k]))) return;
  try {
    const off = await offByBarcode(digits);
    if (!off || !ui.sheet || ui.sheet.step !== "food") return;
    const cur = readFoodForm();
    if (cur.barcode !== digits) return;   // the person changed the code meanwhile
    let filled = 0;
    for (const k of ["name", "brand", "kcal", "protein", "fat", "carbs", "serving"]) if (blank(cur[k]) && !blank(off[k])) { cur[k] = off[k]; filled++; }
    if (!filled) return;
    ui.sheet.food = cur;
    if (!ui.sheet.id) ui.sheet.matches = findMatches(cur, S.foods);
    setStatus(tText("food.offFilled"));
  } catch {}
}

/** The amount sheet for `food`; when coming back from editing its values, keeps the amount chosen before. */
function amountSheet(food, meal, back) {
  if (back) return { step: "amount", meal, food, grams: +back.grams || food.serving || 100, unit: back.unit === "srv" && food.serving ? "srv" : "g", q0: back.q0, recent0: back.recent0, forToday: back.forToday, backTo: back.backTo, pickMeal: back.pickMeal };
  return { step: "amount", meal, food, grams: food.serving || 100, unit: food.serving ? "srv" : "g" };
}

export function handleCode(code) {
  const digits = code.replace(/\s/g, "");
  const found = S.foods.find(f => f.barcode && f.barcode === digits);
  if (found) { openSheet({ step: "amount", meal: ui.sheet.meal, pickMeal: ui.sheet.pickMeal, food: { ...found, source: "mine" }, grams: found.serving || 100, unit: found.serving ? "srv" : "g" }); return; }
  if (/^https?:\/\//i.test(digits)) { setStatus(tText("scan.qrLink", { url: digits.slice(0, 60) }), true); return; }
  if (navigator.onLine) { lookupBarcode(digits); return; }
  newProductForm(digits, tText("scan.notMine", { code: digits }));
}
export async function lookupBarcode(digits) {
  setStatus(tText("scan.looking", { code: digits }));
  try {
    const f = await offByBarcode(digits);
    if (!ui.sheet) return;
    if (offComplete(f)) { openSheet({ step: "amount", meal: ui.sheet.meal, pickMeal: ui.sheet.pickMeal, food: f, grams: f.serving || 100, unit: f.serving ? "srv" : "g" }); return; }
    newProductForm(digits, f ? tText("scan.partial") : tText("scan.notInOff", { code: digits }), f);
  } catch (e) { if (ui.sheet) newProductForm(digits, offErrorText(e)); }
}
export function newProductForm(digits, why, partial) {
  openSheet({ step: "food", meal: ui.sheet.meal, pickMeal: ui.sheet.pickMeal, food: { ...(partial || {}), barcode: digits, source: undefined }, pendingCode: digits,
    status: why + " " + tText("scan.newProduct") });
}


/* ---------- Live search ---------- */
/* Open Food Facts is searched by itself once typing pauses. Your own and generic foods show at once; the
   network search waits for the pause, cancels a search for an older query, and keeps at least OFF_GAP
   between searches (each one is two requests, and the search service limits how often it may be called). */
const OFF_PAUSE = 900, OFF_GAP = 3000;
let offTimer = 0, offSeq = 0, offCtl = null, offLast = 0;
let offKept = null; // the last results (even none), so going Back to search or reopening it does not search again
const restoreOff = s => { const k = offKept; if (k && k.q === (s.q || "").trim() && k.lang === I18N.lang) Object.assign(s, { offResults: k.items, offQuery: k.query, offFor: k.q, offErr: "", offTranslated: k.translated }); };
export function scheduleOffSearch() {
  clearTimeout(offTimer);
  const s = ui.sheet, q = (s?.q || "").trim();
  if (!s || s.step !== "search") return;
  if (s.offBusy && s.offBusyFor === q) return; // already searching this
  if (s.offBusy) { offSeq++; offCtl?.abort(); s.offBusy = false; } // the query changed: drop the old search
  if (s.offFor !== q) restoreOff(s);
  // After an error only going back online retries by itself; otherwise Search again or Enter does.
  if (!offAutoSearch(q, navigator.onLine) || (s.offFor === q && (s.offResults || (s.offErr && !["offline", "network"].includes(s.offErrCode))))) return;
  offTimer = setTimeout(() => runOffSearch(), Math.max(OFF_PAUSE, offLast + OFF_GAP - Date.now()));
}
/** Searches now: on Enter, Retry or "Search in Polish" (translate: the AI puts the query into Polish first). */
export async function runOffSearch(translate = false) {
  clearTimeout(offTimer);
  const sheet = ui.sheet;
  if (!sheet || sheet.step !== "search") return;
  const q = (sheet.q || "").trim(); if (!q) return;
  if (sheet.offFor !== q) restoreOff(sheet);
  if (sheet.offFor === q && sheet.offResults?.length && !sheet.offErr && (!translate || sheet.offTranslated)) { renderSheet(); return; } // already searched this
  if (!translate && sheet.offBusy && sheet.offBusyFor === q) return; // this search is already running
  const seq = ++offSeq;
  offCtl?.abort(); const ctl = offCtl = new AbortController();
  offLast = Date.now();
  sheet.offBusy = true; sheet.offBusyFor = q; sheet.offErr = ""; renderSheet();
  const current = () => seq === offSeq && ui.sheet === sheet; // the same sheet, and no newer search
  try {
    const polish = translate || hasTranslation(q); // a saved translation is used, so the results are the Polish ones
    const r = await offSearchLive(q, ctl.signal, polish).finally(() => { offLast = Date.now(); }); // the gap counts from the end of a slow search
    if (seq === offSeq) offKept = { q, items: r.items, query: r.query, translated: polish, lang: I18N.lang }; // kept for Back even if the step changed
    if (!current() || q !== (sheet.q || "").trim()) return; // the box holds another query by now
    Object.assign(sheet, { offResults: r.items, offQuery: r.query, offFor: q, offTranslated: polish });
  } catch (e) {
    if (!current() || e?.code === "aborted" || q !== (sheet.q || "").trim()) return;
    // A failed translation or Polish search keeps the results already on screen, and the button too.
    if (e?.code === "ai" || translate) { sheet.offBusy = false; return setStatus(e?.code === "ai" ? e.message : offErrorText(e), true); }
    Object.assign(sheet, { offErr: offErrorText(e), offErrCode: e?.code || "network", offResults: null, offFor: q });
  }
  sheet.offBusy = false; renderSheet();
}
/** Stops a waiting or running Open Food Facts search: the sheet was closed. */
/** Fills the search sheet's recent list for its meal; a reply for a meal no longer chosen is dropped. */
function loadRecent() {
  const meal = ui.sheet?.meal;
  Data.recent(meal, S.date).then(r => { if (ui.sheet && ui.sheet.step === "search" && ui.sheet.meal === meal) { ui.sheet.recent = r; renderSheet(); } });
}
export function cancelOffSearch() { clearTimeout(offTimer); offSeq++; offCtl?.abort(); offCtl = null; }


/** No database has the product: ask the AI for typical values and open the food form so the person can check and save them. */
export async function runAIEstimate() {
  if (!ui.sheet || ui.sheet.step !== "search") return;
  const q = (ui.sheet.q || "").trim(); if (!q) return;
  if (!AI.ready()) return setStatus(tText("ai.needKeyEstimate"), true);
  ui.sheet.aiBusy = true; ui.sheet.offErr = ""; renderSheet();
  try {
    const f = await estimateFood(q);
    if (!ui.sheet || ui.sheet.step !== "search") return;
    if (!f.name || [f.kcal, f.protein, f.fat, f.carbs].every(v => v == null)) { ui.sheet.aiBusy = false; return setStatus(tText("off.aiUnclear"), true); }
    openSheet({ step: "food", meal: ui.sheet.meal, food: f, q0: ui.sheet.q, recent0: ui.sheet.recent, pickMeal: ui.sheet.pickMeal, matches: findMatches(f, S.foods),
      status: tText("off.aiEstimated", { provider: AI.label() }) });
  } catch (e) {
    if (!ui.sheet || ui.sheet.step !== "search") return;
    ui.sheet.aiBusy = false; setStatus(e?.message || tText("off.aiFailed"), true);
  }
}


/* ---------- AI describe ---------- */
export async function runAI() {
  const text = ($("#aitext")?.value || "").trim();
  ui.sheet.text = text;
  if (!text) { ui.sheet.status = tText("describe.empty"); ui.sheet.err = true; return renderSheet(); }
  ui.sheet.busy = true; ui.sheet.status = tText("describe.asking", { provider: AI.label() }); ui.sheet.err = false; renderSheet();
  const prompt = `You estimate nutrition for a food diary. The person wrote what they ate:
"""${text}"""
Split it into separate foods. For each, estimate the eaten amount in grams (use typical Polish/European portions and products when not specified) and the TOTAL kcal, protein, fat and carbs for that amount.
Return JSON only, no prose, exactly: {"items":[{"name":string,"grams":number,"kcal":number,"protein":number,"fat":number,"carbs":number}]}
Write food names in ${tText("lang.prompt")}.`;
  try {
    const out = await AI.json(prompt, ITEMS_SCHEMA);
    const items = (Array.isArray(out?.items) ? out.items : []).slice(0, 30).map(sanitizeAIItem).filter(Boolean);
    ui.sheet.items = items; ui.sheet.busy = false;
    ui.sheet.status = items.length ? "" : tText("describe.unclear"); ui.sheet.err = !items.length;
  } catch (e) {
    ui.sheet.busy = false; ui.sheet.err = true;
    ui.sheet.status = e?.message || tText("describe.failed");
  }
  renderSheet();
}

/* ---------- Events ---------- */
export function entryFromFood(f, grams, meal, date = S.date) {
  const m = scale(f, grams);
  return { date, meal, name: f.name + (f.brand ? " (" + f.brand + ")" : ""), grams: r1(grams),
    kcal: r1(m.kcal), protein: r1(m.protein), fat: r1(m.fat), carbs: r1(m.carbs),
    per100: { kcal: +f.kcal, protein: +f.protein, fat: +f.fat, carbs: +f.carbs, serving: f.serving || null },
    foodId: f.source === "mine" ? f.id : null };
}
/** Waits for a save and shows `ok`, or the error; true when it worked. */
export async function safe(p, ok) { try { await p; if (ok) toast(ok); return true; } catch (e) { toast(tText("common.saveFailed", { msg: e?.message || tText("common.tryAgain") }), true); return false; } }


/* ---------- Settings actions ---------- */
export async function testKey() {
  const st = $("#keyStatus"); if (!st) return; st.className = "status"; st.textContent = tText("ai.testing");
  try { await AI.text("Reply with the single word: ok"); const s2 = $("#keyStatus"); if (s2) { s2.textContent = tText("ai.works"); } }
  catch (e) { const s2 = $("#keyStatus"); if (s2) { s2.textContent = e.message; s2.className = "status err"; } }
}
export async function doExport() {
  const st = $("#bkStatus");
  try {
    const data = await Data.exportAll();
    const name = "yummer-" + today() + ".json";
    const file = new File([JSON.stringify(data)], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); }
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
    if (st) { st.className = "status"; st.textContent = tText("backup.ready", { entries: data.entries.length, foods: data.foods.length }); }
  } catch (e) { if (st && e.name !== "AbortError") { st.className = "status err"; st.textContent = tText("backup.exportFailed", { msg: e.message }); } }
}

/* ---------- Account ---------- */
/** Where links in Supabase letters lead back to: this page, without any # part. */
const appURL = () => location.origin + location.pathname;
function acctStatus(text, err) { const st = $("#acctStatus"); if (st) { st.className = "status" + (err ? " err" : ""); st.textContent = text; } }
const leaveStatus = (text, err) => { const st = $("#leaveStatus"); if (st) { st.className = "status" + (err ? " err" : ""); st.textContent = text; } };
const busyBtn = (form, on) => { const b = form?.querySelector("[type=submit]"); if (b) b.disabled = on; };

/** After any sign-in: tie this phone to the account (or sign out again if that is refused), open the diary, sync. */
async function afterSignIn() {
  try { await link(Cloud.user); }
  catch (e) { await Cloud.signOut(); throw e; }
  S.acct.unconfirmed = false; S.acct.confirmOut = false;
  if (S.gate) { S.gate = false; S.tab = "diary"; } // signed in from the start screen: on to the diary
  render();
  toast(tText("account.welcome"));
  syncNow();
}

async function submitAccount(form) {
  const email = ($("#a-email").value || "").trim().toLowerCase(), pass = $("#a-pass").value || "";
  S.acct.email = email; S.acct.notice = null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return acctStatus(tText("account.err.badEmail"), true);
  if (S.acct.mode === "signup" && pass.length < 8) return acctStatus(tText("account.err.short"), true);
  if (!pass) return acctStatus(tText("account.err.noPass"), true);
  busyBtn(form, true); acctStatus(tText(S.acct.mode === "signup" ? "account.creating" : "account.signingIn"));
  try {
    if (S.acct.mode === "signup") {
      const r = await Cloud.signUp(email, pass, appURL());
      if (r.confirm) { S.acct.sent = email; render(); return; }
    } else await Cloud.signIn(email, pass);
    await afterSignIn();
  } catch (e) {
    busyBtn(form, false);
    if (e?.code === "email_not_confirmed" && !S.acct.unconfirmed) { S.acct.unconfirmed = true; render(); }
    // The address already has an account: switch to Sign in, with the email kept, and say why.
    if ((e?.code === "user_already_exists" || e?.code === "user_unconfirmed") && S.acct.mode === "signup") { S.acct.mode = "signin"; render(); }
    acctStatus(e?.code === "other_account" ? tText("account.err.otherAccount", { email: e.message }) : cloudErrorText(e), true);
  }
}

async function submitNewPassword(form) {
  const pass = $("#a-newpass").value || "", r = S.acct.recovery;
  if (pass.length < 8) return acctStatus(tText("account.err.short"), true);
  busyBtn(form, true); acctStatus(tText("account.saving"));
  try {
    const email = await Cloud.setPassword(r.token, pass);
    S.acct = { ...S.acct, recovery: null, mode: "signin", email: email || r.email || S.acct.email, notice: { text: tText("account.passChanged") } };
    render();
  } catch (e) { busyBtn(form, false); acctStatus(cloudErrorText(e), true); }
}

/**
 * The page was opened from a Supabase letter (#access_token… or #error… after the address). The token is never
 * used to sign in: a link someone else sent could otherwise put this diary into their account. A confirmation
 * just says the email is confirmed; a password reset lets the person choose a new password with it.
 */
export async function handleAuthLink(info) {
  if (info.oauth) {
    if (info.error) {
      // The verifier is left as it is: anyone can write ?error= into a link, so it must not change any state.
      // It is single-use and ends by itself after 15 minutes.
      // Only our own text: the error description in the address could have been written by anyone.
      S.acct.notice = { err: true, text: tText(info.cancelled ? "account.googleCancelled" : "account.err.google") }; render(); return;
    }
    S.acct.notice = { text: tText("account.signingIn") }; render();
    try { await Cloud.exchangeCode(info.code); S.acct.notice = null; await afterSignIn(); }
    catch (e) { S.acct.notice = { err: true, text: e?.code === "other_account" ? tText("account.err.otherAccount", { email: e.message }) : cloudErrorText(e) }; render(); }
    return;
  }
  S.tab = "settings";
  if (info.error) { S.acct.notice = { err: true, text: tText(/expired/i.test(info.error) ? "account.linkExpired" : "account.linkFailed", { msg: info.description }) }; render(); return; }
  if (info.type === "recovery") {
    const rec = S.acct.recovery = { token: info.token, email: "" }; render();
    try { const email = await Cloud.emailOf(info.token); if (S.acct.recovery === rec) { rec.email = email; render(); } }
    catch (e) { if (S.acct.recovery === rec) { S.acct.recovery = null; S.acct.notice = { err: true, text: cloudErrorText(e) }; render(); } }
    return;
  }
  S.acct.notice = { text: tText("account.confirmed") }; render();
}

/** Refreshes the sync line in Settings without redrawing the page (forms there may be half filled). */
export function paintSync() { const el = $("#syncStatus"); if (el) { el.textContent = syncLine(); el.className = "status" + (Sync.status === "error" ? " err" : ""); } }

/** Text that lives in index.html (scanner overlay): elements carry data-i18n="key". */
export function applyStaticText() {
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = tText(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-label]")) el.setAttribute("aria-label", tText(el.dataset.i18nLabel));
}

/* Return on the keyboard: in the product and goals forms it moves to the next field ("Next") and saves from the
   last one ("Done"); in the amount field it adds the food. Without this, Return in any field sent the form half filled. */
const ENTER_FORMS = new Set(["foodForm", "goalsForm", "accountForm"]);
function enterToNext(ev) {
  const el = ev.target;
  if (el.id === "amt") { ev.preventDefault(); el.blur(); document.querySelector('.sheet [data-act="addEntry"], .sheet [data-act="saveEntry"]')?.click(); return true; }
  const form = el.form;
  if (!form || !ENTER_FORMS.has(form.id) || el.tagName !== "INPUT") return false;
  ev.preventDefault();
  const fields = [...form.querySelectorAll("input:not([type=hidden]):not([disabled])")];
  const next = fields[fields.indexOf(el) + 1];
  if (next) next.focus();
  else { el.blur(); form.requestSubmit ? form.requestSubmit() : form.querySelector("[type=submit]")?.click(); } // requestSubmit: Safari 16+
  return true;
}

/* ---------- Event wiring (called once from main.js) ---------- */
/** The entry removed by the last swipe delete, kept so Undo can put it back. */
let lastDeleted = null;

export function bindEvents() {
  bindSwipe();
  $("#camInput").addEventListener("change", async ev => {
    const files = [...(ev.target.files || [])], file = files[0];
    if (!file || !ui.sheet) return;
    const purpose = camPurpose;
    if (purpose === "scan" || purpose === "scanForm") {
      setStatus(tText("scan.decoding"));
      let code = await decodeBarcode(file);
      if (!code && AI.ready()) {
        setStatus(tText("scan.askAI", { provider: AI.label() }));
        try { const c = (await readLabel(file)).barcode; if (c && checkDigitOk(c)) code = c; } catch {}
      }
      if (!ui.sheet) return;
      if (!code) return setStatus(tText("scan.notFound"), true);
      if (purpose === "scanForm") codeIntoForm(code.trim()); else handleCode(code.trim());
    } else if (purpose === "label" || purpose === "labelForm") {
      if (ui.sheet.step !== "food") openSheet({ step: "food", meal: ui.sheet.meal, pickMeal: ui.sheet.pickMeal, food: { barcode: ui.sheet.pendingCode || null }, busy: true, status: tText("food.reading") });
      else { ui.sheet.busy = true; ui.sheet.status = tText("food.reading"); ui.sheet.err = false; renderSheet(); }
      try {
        const cur = readFoodForm();
        const r = await readLabel(files);
        const merged = { ...cur };
        for (const k of ["name", "brand", "kcal", "protein", "fat", "carbs", "serving"]) if (r[k] != null && r[k] !== "") merged[k] = r[k];
        if (!merged.barcode && r.barcode && checkDigitOk(r.barcode)) merged.barcode = r.barcode;
        ui.sheet.food = merged; ui.sheet.busy = false;
        if (!ui.sheet.id) ui.sheet.matches = findMatches(merged, S.foods);
        const missing = ["kcal", "protein", "fat", "carbs"].filter(k => merged[k] == null);
        ui.sheet.status = missing.length ? tText("food.labelPartial", { missing: missing.map(k => k === "kcal" ? tText("unit.kcal") : tText("macro." + k + "Short")).join(", ") }) : tText("food.labelDone");
        ui.sheet.err = !!missing.length; renderSheet();
      } catch (e) { ui.sheet.busy = false; ui.sheet.status = (e?.message || tText("food.labelFailed")); ui.sheet.err = true; renderSheet(); }
    }
  });

  document.addEventListener("click", async ev => {
    const b = ev.target.closest("[data-act]");
    // A tap anywhere outside the open calendar closes it, without a redraw, so the tapped button still does its job.
    if (S.calMonth && !ev.target.closest(".calpop") && b?.dataset.act !== "calToggle") { S.calMonth = null; $("#calpop")?.remove(); $(".datenav .cal")?.setAttribute("aria-expanded", "false"); }
    if (!b) return;
    const act = b.dataset.act;
    switch (act) {
      case "tab": S.tab = b.dataset.tab; S.foodsQ = ""; S.acct.confirmOut = S.acct.confirmDel = false; S.calMonth = null; render(); window.scrollTo(0, 0); break;
      case "day": S.date = shift(S.date, +b.dataset.d); render(); watchDay(); break;
      case "calToggle": S.calMonth = S.calMonth ? null : S.date.slice(0, 7); render(); $(".datenav .cal")?.focus(); break;
      case "calMonth": S.calMonth = shiftMonth(S.calMonth, +b.dataset.n); render(); $(`#calpop [data-act="calMonth"][data-n="${+b.dataset.n}"]`)?.focus(); break;
      case "calToday": { const td = today(); S.calMonth = td.slice(0, 7); const moved = S.date !== td; S.date = td; render(); if (moved) watchDay(); $(".calpop .sel")?.focus(); break; } // stays open on this month
      case "calDay": { const k = pickedDate(b.dataset.k); S.calMonth = null; if (k && k !== S.date) { S.date = k; render(); watchDay(); } else render(); break; }
      case "close": cancelOffSearch(); closeSheet(); break;
      case "add": openSheet({ step: "search", meal: b.dataset.meal, q: "", recent: [] }); loadRecent(); break;
      case "plus": { // the bar's "+": add to the Diary's day, in the meal that fits the time of day (it can be changed)
        if (S.mode !== "ready") break; // nothing to add to while the diary loads or storage failed
        if (S.tab !== "diary") { S.tab = "diary"; S.foodsQ = ""; S.calMonth = null; render(); window.scrollTo(0, 0); }
        openSheet({ step: "search", meal: mealForHour(new Date().getHours()), q: "", recent: [], pickMeal: true });
        loadRecent(); break;
      }
      case "pickMeal": { // a meal chip in the search sheet: only the title and the chips change, the search box keeps its text and keyboard
        if (!ui.sheet || !MEAL_KEYS.includes(b.dataset.meal)) break;
        ui.sheet.meal = b.dataset.meal;
        const st = $("#stitle"); if (st) st.textContent = tText("search.add", { meal: mealLabel(ui.sheet.meal) });
        for (const c of document.querySelectorAll('[data-act="pickMeal"]')) c.setAttribute("aria-pressed", String(c === b));
        loadRecent(); // the recent list follows the meal
        break;
      }
      case "back": {
        const bt = ui.sheet.backTo;
        if (bt?.close) { closeSheet(); break; } // opened from My foods' "+"
        if (bt) { openSheet(bt); break; }
        openSheet({ step: "search", meal: ($("#mealSel")?.value) || ui.sheet.meal, q: ui.sheet.q0 || "", recent: ui.sheet.recent0 || [], pickMeal: ui.sheet.pickMeal }); loadRecent(); scheduleOffSearch(); renderSheet(); break;
      }
      case "pick": {
        const src = b.dataset.src, id = b.dataset.id;
        let f = src === "mine" ? S.foods.find(x => x.id === id) : src === "generic" ? genericFoods().find(x => x.id === id) : src === "off" ? (ui.sheet.offResults || []).find(x => x.id === id) : null;
        if (src === "recent") { const e = ui.sheet.recent.find(x => "r:" + x.name === id); if (e) f = { name: e.name, ...e.per100, source: "recent", lastGrams: e.grams }; }
        if (!f) return;
        f = { ...f, source: src };
        const grams = f.lastGrams || f.serving || 100;
        openSheet({ step: "amount", meal: ui.sheet.meal, food: f, grams, unit: f.serving && !f.lastGrams ? "srv" : "g", q0: ui.sheet.q, recent0: ui.sheet.recent, pickMeal: ui.sheet.pickMeal });
        break;
      }
      case "unit": ui.sheet.unit = b.dataset.u; renderSheet(); break;
      case "addEntry": {
        const grams = +ui.sheet.grams; if (!(grams > 0)) return setStatus(tText("amount.enterQty"), true);
        const meal = $("#mealSel").value; const e = entryFromFood(ui.sheet.food, grams, meal, ui.sheet.forToday ? today() : S.date); // from My foods: today, read when added
        const fd = ui.sheet.food; closeSheet();
        if (fd.source === "off" && !S.foods.some(x => x.barcode === fd.barcode)) { const { id, source, ...keep } = fd; try { const nid = await Data.addFood({ ...keep, source: "off" }); e.foodId = nid; } catch {} }
        const added = await safe(Data.addEntry(e), tText("amount.added", { name: e.name, meal: mealLabel(meal) }));
        if (added && e.date !== S.date) { S.date = e.date; render(); watchDay(); } // the Diary then shows the day it went to
        break;
      }
      case "editEntry": {
        const e = S.entries.find(x => x.id === b.dataset.id); if (!e) return;
        const per = e.per100 || { kcal: e.kcal / e.grams * 100, protein: e.protein / e.grams * 100, fat: e.fat / e.grams * 100, carbs: e.carbs / e.grams * 100 };
        openSheet({ step: "editEntry", id: e.id, meal: e.meal, food: { name: e.name, ...per }, grams: e.grams, unit: "g" }); break;
      }
      case "saveEntry": {
        const grams = +ui.sheet.grams; if (!(grams > 0)) return;
        const m = scale(ui.sheet.food, grams), meal = $("#mealSel").value, id = ui.sheet.id;
        closeSheet(); await safe(Data.updateEntry(id, { grams: r1(grams), meal, kcal: r1(m.kcal), protein: r1(m.protein), fat: r1(m.fat), carbs: r1(m.carbs) }), tText("amount.saved")); break;
      }
      case "askDel": ui.sheet.confirmDel = true; renderSheet(); break;
      case "swipeDel": {
        closeOpenRow();
        const e = S.entries.find(x => x.id === b.dataset.id); if (!e) return;
        try { await Data.deleteEntry(e.id); lastDeleted = e; toast(tText("amount.deleted"), false, { label: tText("common.undo"), act: "undoDelete" }); }
        catch (err) { toast(tText("common.saveFailed", { msg: err?.message || tText("common.tryAgain") }), true); }
        break;
      }
      case "undoDelete": { const e = lastDeleted; lastDeleted = null; clearToast(); if (e) await safe(Data.restoreEntry(e)); break; }
      case "delEntry": { const id = ui.sheet.id; closeSheet(); await safe(Data.deleteEntry(id), tText("amount.deleted")); break; }
      case "toAI": if (!AI.ready()) return setStatus(tText("ai.needKeyDescribe"), true); openSheet({ step: "ai", meal: ui.sheet.meal, text: ui.sheet.q || "", q0: ui.sheet.q, recent0: ui.sheet.recent, pickMeal: ui.sheet.pickMeal }); break;
      case "runAI": runAI(); break;
      case "offRetry": runOffSearch(); break;
      case "offPolish": runOffSearch(true); break;
      case "aiEstimate": runAIEstimate(); break;
      case "aiDrop": ui.sheet.text = $("#aitext").value; ui.sheet.items.splice(+b.dataset.i, 1); renderSheet(); break;
      case "aiAdd": {
        const meal = ui.sheet.meal, items = ui.sheet.items; closeSheet();
        const list = items.map(i => ({ date: S.date, meal, name: i.name, grams: r1(i.grams), kcal: r1(i.kcal), protein: r1(i.protein), fat: r1(i.fat), carbs: r1(i.carbs),
          per100: { kcal: r1(i.kcal / i.grams * 100), protein: r1(i.protein / i.grams * 100), fat: r1(i.fat / i.grams * 100), carbs: r1(i.carbs / i.grams * 100), serving: null }, foodId: null, estimated: true }));
        await safe(Data.addEntries(list), tText("describe.added", { meal: mealLabel(meal), n: list.length })); break;
      }
      case "scan": openScanner("search"); break;
      case "scanIntoForm": ui.sheet.food = readFoodForm(); openScanner("form"); break;
      case "scanClose": stopScanner(); break;
      case "editValues": {
        // A product found by barcode (saved, or from Open Food Facts): correct its values before adding it.
        const s = ui.sheet, f = s.food, back = { ...s };
        const saved = f.source === "mine" && f.id && S.foods.find(x => x.id === f.id);
        if (saved) openSheet({ step: "food", id: saved.id, meal: s.meal, food: { ...saved }, backTo: back });
        else { const { id, source, ...keep } = f; openSheet({ step: "food", meal: s.meal, food: keep, backTo: back, status: tText("food.editFoundHint") }); }
        break;
      }
      case "acctMode": S.acct.mode = b.dataset.m === "signup" ? "signup" : "signin"; S.acct.email = ($("#a-email")?.value || S.acct.email).trim(); S.acct.unconfirmed = false; render(); break;
      case "acctToSignIn": S.acct = { ...S.acct, sent: null, mode: "signin", email: S.acct.sent || S.acct.email }; render(); break;
      case "acctResend": {
        const email = S.acct.sent || ($("#a-email")?.value || S.acct.email).trim().toLowerCase();
        if (!email) return acctStatus(tText("account.err.badEmail"), true);
        if (b.disabled) break; // a double tap would ask for a second letter, which the server refuses
        b.disabled = true; acctStatus(tText("account.sending"));
        try { await Cloud.resend(email, appURL()); acctStatus(tText("account.resent", { email })); } catch (e) { acctStatus(cloudErrorText(e), true); }
        finally { b.disabled = false; }
        break;
      }
      case "acctGoogle": {
        if (b.disabled) break;
        b.disabled = true;
        try { location.assign(await Cloud.oauthURL("google", appURL())); } // leaves the app for Google's sign-in, comes back with ?code=
        catch (e) { b.disabled = false; acctStatus(cloudErrorText(e), true); }
        break;
      }
      case "acctForgot": {
        const email = ($("#a-email")?.value || "").trim().toLowerCase(); S.acct.email = email;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return acctStatus(tText("account.err.forgotEmail"), true);
        if (b.disabled) break; // a double tap would ask for a second letter, which the server refuses
        b.disabled = true; acctStatus(tText("account.sending"));
        try { await Cloud.recover(email, appURL()); acctStatus(tText("account.resetSent", { email })); } catch (e) { acctStatus(cloudErrorText(e), true); }
        finally { b.disabled = false; }
        break;
      }
      case "acctCancelRecovery": S.acct.recovery = null; render(); break;
      case "syncNow": syncNow(); break;
      case "askSignOut": S.acct.confirmOut = true; S.acct.confirmDel = false; render(); break;
      case "askDeleteAccount": S.acct.confirmDel = true; S.acct.confirmOut = false; render(); break;
      case "cancelDeleteAccount": S.acct.confirmDel = false; render(); break;
      case "deleteAccount": {
        S.acct.confirmDel = false; b.disabled = true; leaveStatus(tText("profile.deleting"));
        try { await deleteAccount(); }
        catch (e) {
          if (Cloud.user) { render(); leaveStatus(cloudErrorText(e), true); break; }
          // The account is gone but the phone could not be cleared: go to the start screen and say so.
          S.gate = true; S.localData = true; render(); toast(tText("profile.deletedNotWiped"), true); break;
        }
        S.acct = { ...S.acct, sent: null, notice: null, mode: "signin", email: "" }; S.gate = true; S.localData = false; render(); window.scrollTo(0, 0); toast(tText("profile.deleted"));
        break;
      }
      case "signOut": {
        S.acct.confirmOut = false; b.disabled = true; leaveStatus(tText("account.signingOut"));
        let r;
        try { r = await signOut(); } catch (e) { b.disabled = false; leaveStatus(cloudErrorText(e), true); break; }
        if (!r.ok) { render(); leaveStatus(r.left ? tText("account.err.unsent", { n: r.left }) : tText("account.err.notSynced"), true); break; }
        S.acct = { ...S.acct, sent: null, notice: null, mode: "signin" }; S.gate = true; S.localData = false; render(); window.scrollTo(0, 0); toast(tText("account.signedOut")); // the diary left the phone with the sign-out
        break;
      }
      case "export": doExport(); break;
      case "import": $("#importInput").value = ""; $("#importInput").click(); break;
      case "testKey": testKey(); break;
      case "askDelKey": S.confirmKeyDel = true; render(); break;
      case "delKey": AI.keys[AI.provider] = null; S.confirmKeyDel = false; await saveAISettings(); render(); toast(tText("ai.keyDeleted")); break;
      case "provider": AI.provider = b.dataset.p; S.confirmKeyDel = false; await saveAISettings(); render(); break;
      case "labelPhoto": if (!AI.ready()) return setStatus(tText("ai.needKeyLabel"), true); pickPhoto("label"); break;
      case "labelIntoForm": ui.sheet.food = readFoodForm(); if (!AI.ready()) return setStatus(tText("ai.needKeyLabel"), true); pickPhoto("labelForm"); break;
      case "newFood": openSheet({ step: "food", meal: ui.sheet?.meal || null, food: { name: ui.sheet?.q || "" }, q0: ui.sheet?.q, recent0: ui.sheet?.recent, pickMeal: ui.sheet?.pickMeal }); break;
      case "useMatch": {
        const f = S.foods.find(x => x.id === b.dataset.id); if (!f) return;
        if (ui.sheet.meal) openSheet({ step: "amount", meal: ui.sheet.meal, pickMeal: ui.sheet.pickMeal, food: { ...f, source: "mine" }, grams: f.serving || 100, unit: f.serving ? "srv" : "g" });
        else openSheet({ step: "food", id: f.id, food: { ...f } });   // opened from My foods: show the saved product
        break;
      }
      case "foodAdd": { // My foods "+": add the product to one of today's meals; Back closes
        const f = S.foods.find(x => x.id === b.dataset.id); if (!f) return;
        openSheet({ ...amountSheet({ ...f, source: "mine" }, mealForHour(new Date().getHours())), forToday: true, backTo: { close: true } });
        break;
      }
      case "editFood": { const f = S.foods.find(x => x.id === b.dataset.id); if (f) openSheet({ step: "food", id: f.id, food: { ...f } }); break; }
      case "askDelFood": ui.sheet.food = readFoodForm(); ui.sheet.confirmDel = true; renderSheet(); break;
      case "delFood": { const id = ui.sheet.id; closeSheet(); await safe(Data.deleteFood(id), tText("food.deleted")); break; }
    }
  });

  watchFoodsHead();
  document.addEventListener("input", ev => {
    const el = ev.target;
    if (!ui.sheet) {
      if (el.id === "fq") { S.foodsQ = el.value; const body = $("#fbody"); if (body) { body.innerHTML = foodsBody(); measureFoodsHead(); } return; }
      if (el.id && el.id.startsWith("g-")) {
        const n = id => +($("#" + id)?.value || 0);
        const calc = $("#g-calc"); if (calc) calc.textContent = Math.round(n("g-protein") * 4 + n("g-fat") * 9 + n("g-carbs") * 4) + " " + tText("unit.kcal");
      }
      return;
    }
    if (el.id === "q") { ui.sheet.q = el.value; ui.sheet.status = ""; scheduleOffSearch(); renderSheet(); } // schedule first: it may restore kept results
    else if (el.id === "amt") {
      const v = parseFloat(String(el.value).replace(",", ".")) || 0;
      ui.sheet.grams = ui.sheet.unit === "srv" ? v * ui.sheet.food.serving : v;
      const pv = $("#pv"); if (pv) pv.innerHTML = previewHTML(scale(ui.sheet.food, ui.sheet.grams));
    }
    else if (el.id === "aitext") ui.sheet.text = el.value;
  });
  document.addEventListener("change", async ev => {
    if (ui.sheet && ev.target.id === "mealSel") ui.sheet.meal = ev.target.value;
    if (ev.target.id === "fsort") { S.foodsSort = FOOD_SORTS.includes(ev.target.value) ? ev.target.value : "az"; render(); try { await IDB.put("kv", S.foodsSort, "foodsSort"); } catch (e) { toast(tText("common.saveFailed", { msg: e?.message || tText("common.tryAgain") }), true); } return; }
    if (ev.target.id === "langSel") { setLang(ev.target.value); applyStaticText(); await IDB.put("kv", I18N.choice, "lang"); render(); }
  });
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && !$("#scanner").hidden) { stopScanner(); return; } // the scanner first, the sheet under it stays
    if (ev.key === "Escape" && S.calMonth) { S.calMonth = null; render(); return; }
    if (ev.key === "Escape" && ui.sheet) { cancelOffSearch(); closeSheet(); }
    if (ev.key === "Enter" && !ev.isComposing && enterToNext(ev)) return;
    if (ev.key === "Enter" && ev.target.id === "fq") { ev.preventDefault(); ev.target.blur(); } // results are already shown: just close the keyboard
    if (ev.key === "Enter" && ui.sheet?.step === "search" && ev.target.id === "q") {
      const v = ev.target.value.trim(); ev.preventDefault(); ev.target.blur(); if (/^\d{8,14}$/.test(v)) handleCode(v); else if (v && navigator.onLine) runOffSearch();
    }
  });

  document.addEventListener("submit", async ev => {
    ev.preventDefault();
    if (ev.target.id === "goalsForm") {
      const n = id => Math.max(0, Math.round(+$("#" + id).value || 0));
      await safe(Data.saveGoals({ kcal: n("g-kcal") || DEFAULT_GOALS.kcal, protein: n("g-protein"), fat: n("g-fat"), carbs: n("g-carbs") }), tText("goals.saved"));
      S.goalsSet = true; render();
    }
    if (ev.target.id === "accountForm") { await submitAccount(ev.target); return; }
    if (ev.target.id === "newPassForm") { await submitNewPassword(ev.target); return; }
    if (ev.target.id === "keyForm") {
      const k = ($("#k-key").value || "").trim(), m = ($("#k-model")?.value || "").trim();
      if (m) AI.geminiModel = m;
      if (k) {
        const bad = AI.provider === "claude" ? !/^sk-ant-/.test(k) : k.length < 20;
        if (bad) { const st = $("#keyStatus"); st.textContent = AI.provider === "claude" ? tText("ai.badClaudeKey") : tText("ai.badGeminiKey"); st.className = "status err"; return; }
        AI.keys[AI.provider] = k;
      }
      await saveAISettings(); S.confirmKeyDel = false; render(); if (AI.key) testKey();
      return;
    }
    if (ev.target.id === "foodForm") {
      const f = readFoodForm();
      if (!f.name || [f.kcal, f.protein, f.fat, f.carbs].some(x => x == null)) { ui.sheet.food = f; return setStatus(tText("food.fillAll"), true); }
      // A product saved from Open Food Facts with this barcode is not in My foods: the new one takes its place.
      const cached = f.barcode && !ui.sheet.id ? S.foods.find(x => x.barcode === f.barcode && !isOwnFood(x)) : null;
      if (f.barcode && !ui.sheet.id && !cached && S.foods.some(x => x.barcode === f.barcode)) { ui.sheet.food = f; ui.sheet.matches = findMatches(f, S.foods); return setStatus(tText("food.duplicateBarcode"), true); }
      const meal = ui.sheet.meal, id = ui.sheet.id, back = ui.sheet.backTo, q0 = S.foodsQ;
      try {
        const listed = !id || isOwnFood(S.foods.find(x => x.id === id)); // My foods lists only the user's own products
        if (listed && S.foodsQ && !searchFoods([f], S.foodsQ).length) S.foodsQ = ""; // so My foods still shows the saved food
        if (id) {
          await Data.updateFood(id, f);
          if (meal && back) { openSheet(amountSheet({ ...(S.foods.find(x => x.id === id) || f), id, source: "mine" }, meal, back)); toast(tText("food.saved")); return; }
          closeSheet(); toast(tText("food.saved")); return;
        }
        let newId;
        if (cached) { await Data.updateFood(cached.id, { ...f, source: "custom" }); newId = cached.id; } // keeps diary links to it
        else newId = await Data.addFood({ ...f, source: "custom" });
        if (meal) openSheet(amountSheet({ ...f, id: newId, source: "mine" }, meal, back));
        else { closeSheet(); toast(tText("food.saved")); }
      } catch (e) { if (S.foodsQ !== q0) { S.foodsQ = q0; render(); } setStatus(tText("common.saveFailed", { msg: e?.message || tText("common.tryAgain") }), true); }
    }
  });

  $("#importInput").addEventListener("change", async ev => {
    const f = ev.target.files && ev.target.files[0]; if (!f) return;
    // Look the status line up after the import: the import re-renders Settings and replaces the element.
    try { const r = await Data.importAll(JSON.parse(await f.text())); const st = $("#bkStatus"); if (st) { st.className = "status"; st.textContent = tText("backup.restored", { entries: r.entries, foods: r.foods }) + (r.skipped ? " " + tText("backup.skipped", { n: r.skipped }) : ""); } }
    catch (e) { const st = $("#bkStatus"); if (st) { st.className = "status err"; st.textContent = e.message || tText("backup.readFailed"); } }
  });
  window.addEventListener("online", () => { if (Cloud.user) syncNow(); });
  // Back from Google's page without signing in: Safari restores the page from its cache, with the button still disabled.
  window.addEventListener("pageshow", ev => { if (ev.persisted) for (const el of document.querySelectorAll('[data-act="acctGoogle"]')) el.disabled = false; });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Cloud.user) syncNow(); });
  window.addEventListener("online", () => { if (ui.sheet && ui.sheet.step === "search") { scheduleOffSearch(); renderSheet(); } });
  window.addEventListener("offline", () => { if (ui.sheet && ui.sheet.step === "search") renderSheet(); });
}
