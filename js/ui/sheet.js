import { GENERIC_COUNT, genericFoods, isOwnFood, mealLabel, meals, ownFoodIds, searchFoods } from "../data/foods.js";
import { t } from "../i18n.js";
import { AI } from "../services/ai.js";
import { canTranslate } from "../services/off.js";
import { S, ui } from "../state.js";
import { dots, offCredit, ownTag, totals } from "./views.js";
import { $, esc, fm, headState, keepsKeyboard, keyboardInset, norm, panelBlocks, r1, revealDelta, scale, sheetHeight } from "../util.js";

/* ---------- Sheet (add / edit flows) ---------- */
export function openSheet(s) { ui.sheet = s; renderSheet(); }
export function closeSheet() { ui.sheet = null; shown = null; $("#sheetRoot").innerHTML = ""; trackKeyboard(false); }
let shown = null; // the sheet object currently on screen

/* The keyboard slides over the sheet, as in iOS apps: every sheet stays where it is and the keyboard covers
   its lower part. The sheet keeps its height (locked in px while the keyboard is up) and gets bottom padding
   as tall as the covered part (--kbpad), so any field can be scrolled up above the keyboard. */
let lastKb = 0;
function fitToKeyboard(ev) {
  const vv = window.visualViewport, st = document.documentElement.style;
  if (!vv) return;
  const kb = keyboardInset(document.documentElement.clientHeight, vv.height, vv.offsetTop);
  st.setProperty("--kb", kb + "px");
  st.setProperty("--vvh", vv.height + "px");
  const zoomed = Math.abs((vv.scale || 1) - 1) >= 0.01; // a pinch-zoom pan is not a keyboard pan
  st.setProperty("--vvtop", (zoomed ? 0 : Math.max(0, vv.offsetTop)) + "px");
  const a = document.activeElement; // pinch-zoom also shrinks the visual viewport: only a focused field means a keyboard
  // The sheet moves down with the visible area (--vvtop), so the keyboard covers layout height − visible height
  // of it, whether or not iOS has panned (keyboardInset subtracts the pan, so it is not used here).
  const html = document.documentElement, cover = Math.max(0, html.clientHeight - vv.height);
  const open = cover > 80 && !zoomed && !!a?.closest?.(".sheet") && keepsKeyboard(a);
  // Short screens (landscape): the search box would end up under the keyboard, so lift the search sheet too.
  const short = open && vv.height < 0.45 * html.clientHeight;
  html.classList.toggle("kb-short", short);
  const panel = document.querySelector("#sheetRoot .sheet:not(.tall) .panel");
  if (panel && open) {
    // Its own height is measured once, without the padding (a redraw with the keyboard up still has kb-open);
    // a sheet shorter than the keyboard grows just enough to stay partly in view above it.
    if (!panel.dataset.h || panel.dataset.w !== String(html.clientWidth)) {
      html.classList.remove("kb-open"); panel.style.height = "";
      panel.dataset.h = panel.offsetHeight; panel.dataset.w = html.clientWidth; // measured again after a rotation
    }
    panel.style.height = sheetHeight(+panel.dataset.h, cover, html.clientHeight) + "px";
  } else if (panel?.dataset.h) { panel.style.height = ""; delete panel.dataset.h; delete panel.dataset.w; }
  st.setProperty("--kbpad", (open ? cover : 0) + "px");
  html.classList.toggle("kb-open", open);
  // Only when focus moves or the keyboard changes size, so scrolling the form while typing is left alone.
  if (open && (ev?.type === "focusin" || Math.abs(cover - lastKb) > 40)) requestAnimationFrame(() => revealField(a));
  lastKb = open ? cover : 0;
}
/* Scrolls the sheet so the field being typed in sits above the keyboard. iOS's own scrolling moves the
   page, which is pinned behind a sheet, so after the ‹ › arrows or Return move to the next field it could
   stay hidden under the keyboard. */
function revealField(el) {
  const vv = window.visualViewport, panel = el?.closest?.(".sheet .panel");
  if (!vv || !panel || document.activeElement !== el) return;
  const r = el.getBoundingClientRect(), p = panel.getBoundingClientRect();
  // The panel is fixed, so its box and the visible area are both measured from the visible top.
  const d = revealDelta(r.top, r.bottom, Math.max(p.top, vv.offsetTop), Math.min(p.bottom, vv.offsetTop + vv.height));
  if (d) panel.scrollTop += d;
}
/* iOS hands a drag that the sheet cannot take (at the top or bottom of the list, or outside it) to the
   page, which then pans under the keyboard and swallows the next swipes until it settles. Keep every
   drag inside the sheet: cancel only the ones the panel itself cannot scroll. */
let touchY = 0, startY = 0, onField = false, startScroll = 0, inSheet = false, tapTarget = null;
const SCROLL_SLOP = 10; // px a finger moves before it counts as a scroll, not a tap
// iOS keeps the keyboard up when you tap outside a field. In the search sheet, a tap on empty space or text, or
// the start of a scroll, puts it away; tapping the field brings it back. Taps on buttons keep it, so
// the sheet does not slide under the finger before the button's click lands.
function hideKeyboard() {
  const a = document.activeElement;
  if (a && a !== document.body && a.closest?.(".sheet") && keepsKeyboard(a)) a.blur();
}
function touchStart(ev) {
  if (ev.touches.length !== 1) { inSheet = false; tapTarget = null; return; } // a pinch never closes the keyboard
  touchY = startY = ev.touches[0]?.clientY ?? 0;
  const el = ev.target;
  // Only the Add food search sheet closes the keyboard on taps and scrolls. Form sheets sit on top of the
  // keyboard, and closing it there would drop the sheet under the finger.
  inSheet = !!el.closest?.(".sheet.tall") && !document.documentElement.classList.contains("kb-short");
  onField = keepsKeyboard(el);
  startScroll = el.closest?.(".sheet .panel")?.scrollTop ?? 0;
  tapTarget = inSheet && !onField && !el.closest("button, a, label, select, input, [data-act]") ? el : null;
}
// A one-finger tap on empty space or text in the sheet closes the keyboard when the finger lifts.
function touchEnd(ev) {
  if (tapTarget && ev.touches.length === 0 && Math.abs(touchY - startY) <= SCROLL_SLOP) hideKeyboard();
  tapTarget = null;
}
function touchMove(ev) {
  if (ev.touches.length !== 1) return;
  const y = ev.touches[0].clientY, panel = ev.target.closest?.(".sheet .panel");
  const dy = y - touchY; touchY = y;
  if (Math.abs(y - startY) > SCROLL_SLOP) tapTarget = null;
  // A drag from a field may be moving the caret: it closes the keyboard only once the list really scrolls.
  if (inSheet && (onField ? panel && Math.abs(panel.scrollTop - startScroll) > SCROLL_SLOP : Math.abs(y - startY) > SCROLL_SLOP)) hideKeyboard();
  if (panel && !panelBlocks(panel.scrollTop, panel.scrollHeight, panel.clientHeight, dy)) return;
  if (ev.cancelable) ev.preventDefault();
}
let tracking = false, lockedY = 0;
function trackKeyboard(on) {
  const vv = window.visualViewport;
  if (!vv || on === tracking) return;
  tracking = on;
  const f = on ? "addEventListener" : "removeEventListener";
  vv[f]("resize", fitToKeyboard); vv[f]("scroll", fitToKeyboard);
  document[f]("touchstart", touchStart, { passive: true }); document[f]("touchmove", touchMove, { passive: false });
  document[f]("touchend", touchEnd, { passive: true });
  document[f]("focusin", fitToKeyboard); // leaving a field is caught by the viewport resize as the keyboard closes
  const html = document.documentElement;
  // The page behind the sheet cannot be focused, so the keyboard's ‹ › arrows only move between the sheet's fields.
  for (const el of [$("#app"), $("nav.tabs")]) if (el) el.inert = on;
  // Pin the page behind the sheet where it is, so opening the keyboard or typing cannot move it.
  if (on) { lockedY = window.scrollY; html.style.setProperty("--lock-y", lockedY + "px"); html.classList.add("sheet-open"); fitToKeyboard(); }
  else {
    html.classList.remove("sheet-open", "kb-short", "kb-open"); lastKb = 0;
    for (const v of ["--kb", "--kbpad", "--vvh", "--vvtop", "--lock-y"]) html.style.removeProperty(v);
    window.scrollTo(0, lockedY);
  }
}
export const ICON = {
  scan: `<svg viewBox="0 0 24 24"><path d="M3 7V4h3M21 7V4h-3M3 17v3h3M21 17v3h-3"/><path d="M7 8v8M10 8v8M13 8v8M16 8v8"/></svg>`,
  label: `<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>`,
  ai: `<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z"/></svg>`,
};

export function renderSheet() {
  const root = $("#sheetRoot");
  if (!ui.sheet) { root.innerHTML = ""; shown = null; trackKeyboard(false); return; }
  let inner = "";
  const s = ui.sheet;
  // Same search sheet already on screen: replace only what is below the search box. Rebuilding the
  // input on every keystroke resets the keyboard's predictive text and the list's scroll position.
  const body = s === shown && s.step === "search" ? document.getElementById("sbody") : null;
  if (body && document.getElementById("q")) {
    body.innerHTML = sheetSearchBody(s);
    const st = document.getElementById("sstatus"); // in the search header, so messages from the add buttons stay in view
    const head0 = document.getElementById("shead");
    // A message is new when its text changed or setStatus sent it again (the same text after another tap).
    const fresh = st && s.status && head0 && (st.textContent !== s.status || head0.dataset.seq !== String(s.statusSeq || 0));
    if (head0) head0.dataset.seq = String(s.statusSeq || 0);
    if (st) { st.textContent = s.status || ""; st.className = "status" + (s.err ? " err" : ""); }
    const head = head0, panel = head?.closest(".panel");
    // Bring a new message into view, only if the header has scrolled away (not on later renders).
    if (fresh && head && panel && head.getBoundingClientRect().top < panel.getBoundingClientRect().top) head.classList.add("pinned");
    return;
  }
  const fresh = s !== shown;
  shown = s; trackKeyboard(true);
  if (s.step === "search") inner = sheetSearch(s);
  else if (s.step === "amount") inner = sheetAmount(s);
  else if (s.step === "ai") inner = sheetAI(s);
  else if (s.step === "food") inner = sheetFood(s);
  else if (s.step === "editEntry") inner = sheetAmount(s);
  const keepFocus = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
  const selStart = keepFocus ? document.activeElement.selectionStart : null;
  root.innerHTML = `<div class="scrim" data-act="close"></div><div class="sheet${s.step === "search" ? " tall" : ""}" role="dialog" aria-modal="true"><div class="panel"><div class="grab"></div>${inner}</div></div>`;
  const kept = keepFocus && document.getElementById(keepFocus);
  if (kept) { kept.focus(); try { if (selStart != null) kept.setSelectionRange(selStart, selStart); } catch {} }
  else if (fresh) { const af = root.querySelector("[data-autofocus]"); if (af) af.focus(); } // a closed keyboard stays closed
  if (s.step === "search") watchSearchHead(root);
  else fitToKeyboard(); // a redraw while typing: the new panel needs its height locked again
}

export function sheetSearch(s) {
  return `<h3>${t("search.add", { meal: mealLabel(s.meal) })}${closeBtn()}</h3>
    <div class="shead" id="shead" data-seq="${s.statusSeq || 0}">
    <input autocomplete="off" type="search" id="q" placeholder="${t("search.placeholder")}" value="${esc(s.q || "")}" autocorrect="on" spellcheck="true" enterkeyhint="search" data-autofocus>
    <div class="tools">
    <button class="tool" data-act="scan">${ICON.scan}${t("search.scan")}</button>
    <button class="tool" data-act="labelPhoto">${ICON.label}${t("search.labelPhoto")}</button>
    <button class="tool" data-act="toAI">${ICON.ai}${t("search.describe")}</button></div>
    <div class="status ${s.err ? "err" : ""}" id="sstatus">${esc(s.status || "")}</div></div>
    <div id="sbody">${sheetSearchBody(s)}</div>`;
}

/* The search box and the three add buttons scroll away with the list going down, and come back pinned to
   the top as soon as the list scrolls up, so they can be used anywhere in the list. */
function watchSearchHead(root) {
  const panel = root.querySelector(".sheet.tall .panel"), head = root.querySelector("#shead");
  if (!panel || !head) return;
  const start = head.offsetTop;
  let state = { pinned: false, anchor: panel.scrollTop };
  panel.addEventListener("scroll", () => {
    // Clamp, so the rubber-band bounce at either end does not count as a scroll.
    const y = Math.max(0, Math.min(panel.scrollTop, panel.scrollHeight - panel.clientHeight));
    const was = head.classList.contains("pinned"); // a status message may have pinned it
    const prev = { pinned: was, anchor: was === state.pinned ? state.anchor : y };
    state = headState(prev, y, start);
    // Typing in the pinned box: iOS may nudge the scroll a little, keep it in place; a real scroll down still lets it go.
    const a = document.activeElement;
    if (was && head.contains(a) && keepsKeyboard(a) && y > start && y <= prev.anchor + 24) state = { pinned: true, anchor: Math.min(prev.anchor, y) };
    head.classList.toggle("pinned", state.pinned);
    // Once it has scrolled out of view, nobody should type into it unseen.
    if (!state.pinned && y > start + head.offsetHeight && head.contains(document.activeElement)) document.activeElement.blur();
  }, { passive: true });
}

export function sheetSearchBody(s) {
  const q = norm(s.q);
  const mine = S.foods.map(f => ({ ...f, source: "mine", own: isOwnFood(f) }));
  let results;
  if (q) {
    // Foods where every word matched as typed come first, then those found by another word form.
    results = searchFoods([...mine, ...genericFoods()], s.q).slice(0, 30);
  } else results = null;
  let list = "";
  const row = f => `<button class="item" data-act="pick" data-src="${esc(f.source)}" data-id="${esc(f.id)}"><div class="main"><div class="name"><span class="nm">${esc(f.name)}</span>${f.own ? ownTag() : f.source === "generic" ? `<span class="tag">${t("search.tagGeneric")}</span>` : f.source === "recent" ? `<span class="tag">${t("search.tagRecent")}</span>` : f.source === "off" ? '<span class="tag">OFF</span>' : ""}</div>
    <div class="sub num">${f.brand ? esc(f.brand) + " · " : ""}${t("search.per100", { kcal: Math.round(f.kcal) })} · ${dots(f)}</div></div></button>`;
  if (results) list = results.length ? `<div class="results">${results.map(row).join("")}</div>` :
    `<div class="empty">${t("search.nothing", { q: s.q })}</div>`;
  else if (s.recent?.length) { const own = ownFoodIds(S.foods); list = `<p class="small muted" style="margin:4px 0">${t("search.recent")}</p><div class="results">${s.recent.map(e => row({ id: "r:" + e.name, name: e.name, ...e.per100, source: "recent", own: own.has(e.foodId) })).join("")}</div>`; }
  else list = `<p class="small muted">${t("search.intro", { n: GENERIC_COUNT })}</p>`;
  // Create product is always offered, last, so a missing or wrong match is one tap away.
  return `${list}
    ${offBlock(s, row)}
    <button class="btn block createfood" data-act="newFood">${t("foods.create")}</button>
    <p class="small muted" style="margin:10px 0 0">${offCredit()}</p>`;
}

export function sheetAmount(s) {
  const f = s.food, g = +s.grams || 0, m = scale(f, g);
  const unit = f.serving ? `<div class="seg" role="group" aria-label="${t("amount.unitsAria")}">
      <button data-act="unit" data-u="g" aria-pressed="${s.unit !== "srv"}">${t("amount.grams")}</button>
      <button data-act="unit" data-u="srv" aria-pressed="${s.unit === "srv"}">${t("amount.servings", { g: fm(f.serving) })}</button></div>` : "";
  const qty = s.unit === "srv" ? r1(g / f.serving) : g;
  const isEdit = s.step === "editEntry";
  return `<h3>${esc(f.name)}${closeBtn()}</h3>
    <div class="stack">
      ${unit}
      <div class="grid2">
        <div class="field"><label for="amt">${s.unit === "srv" ? t("amount.servingsLabel") : t("amount.qty")}</label><input autocomplete="off" id="amt" enterkeyhint="done" type="number" inputmode="decimal" min="0" step="any" value="${qty || ""}" data-autofocus></div>
        <div class="field"><label for="mealSel">${t("amount.meal")}</label><select id="mealSel">${meals().map(([k, l]) => `<option value="${k}" ${k === s.meal ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      </div>
      <div class="preview num" id="pv">${previewHTML(m)}</div>
      <p class="small muted">${t("amount.per100", { kcal: Math.round(f.kcal), protein: fm(f.protein), fat: fm(f.fat), carbs: fm(f.carbs) })}</p>
      ${!isEdit && (f.source === "mine" || f.source === "off") ? `<button class="btn block" data-act="editValues">${t("amount.editValues")}</button>` : ""}
      <button class="btn primary block" data-act="${isEdit ? "saveEntry" : "addEntry"}">${isEdit ? t("common.save") : t("amount.add")}</button>
      ${isEdit ? `<button class="btn danger block" data-act="${s.confirmDel ? "delEntry" : "askDel"}">${s.confirmDel ? t("common.confirmDelete") : t("amount.delete")}</button>` : `<button class="btn block" data-act="back">${t("common.back")}</button>`}
    </div>`;
}
export const previewHTML = m => `<div><b>${Math.round(m.kcal)}</b><span>${t("unit.kcal")}</span></div><div><b style="color:var(--protein-ink)">${fm(m.protein)}</b><span>${t("macro.proteinShort")}</span></div><div><b style="color:var(--fat-ink)">${fm(m.fat)}</b><span>${t("macro.fatShort")}</span></div><div><b style="color:var(--carbs-ink)">${fm(m.carbs)}</b><span>${t("macro.carbsShort")}</span></div>`;
const closeBtn = () => `<button data-act="close" aria-label="${t("common.close")}">✕</button>`;

export function sheetAI(s) {
  const items = s.items || [];
  const tot = totals(items);
  return `<h3>${t("describe.title")}${closeBtn()}</h3>
    <div class="stack">
      <div class="field"><label for="aitext">${t("describe.label")}</label>
        <textarea id="aitext" autocomplete="off" placeholder="${t("describe.placeholder")}" data-autofocus>${esc(s.text || "")}</textarea></div>
      <button class="btn primary" data-act="runAI" ${s.busy ? "disabled" : ""}>${s.busy ? t("describe.busy") : items.length ? t("describe.again") : t("describe.run")}</button>
      <div class="status ${s.err ? "err" : ""}">${esc(s.status || "")}</div>
      ${items.length ? `<div class="list aiitems">${items.map((e, i) => `<div class="item"><div class="main"><div class="name">${esc(e.name)}</div><div class="sub num">${fm(e.grams)} ${t("unit.g")} · ${dots(e)}</div></div>
          <div class="kc num">${Math.round(e.kcal)}</div><button class="btn" data-act="aiDrop" data-i="${i}" aria-label="${t("describe.remove", { name: e.name })}" style="padding:4px 10px">✕</button></div>`).join("")}</div>
        <div class="preview num">${previewHTML(tot)}</div>
        <p class="small muted">${t("describe.estimate")}</p>
        <button class="btn primary block" data-act="aiAdd">${t("describe.addTo", { meal: mealLabel(s.meal), n: items.length })}</button>` : ""}
      <button class="btn block" data-act="back">${t("common.back")}</button>
    </div>`;
}

/* Field ids avoid words like "name" or "brand", which make Safari offer contact AutoFill. */
export function sheetFood(s) {
  const f = s.food || {};
  const v = k => f[k] == null ? "" : esc(f[k]);
  return `<h3>${s.id || s.backTo ? t("food.edit") : t("food.new")}${closeBtn()}</h3>
    <form class="stack" id="foodForm">
      <button type="button" class="btn withicon" data-act="labelIntoForm" ${s.busy ? "disabled" : ""}>${ICON.label}<span>${s.busy ? t("food.reading") : t("food.fromLabel")}</span></button>
      <p class="small muted" style="margin:0">${t("food.fromLabelHint")}</p>
      <div class="status ${s.err ? "err" : ""}">${esc(s.status || "")}</div>
      ${!s.id && s.matches?.length ? matchesBlock(s.matches) : ""}
      <div class="field"><label for="f-title">${t("food.name")}</label><input autocomplete="off" id="f-title" enterkeyhint="next" type="text" required value="${v("name")}" placeholder="${t("food.namePlaceholder")}"></div>
      <div class="grid2">
        <div class="field"><label for="f-maker">${t("food.brand")}</label><input autocomplete="off" id="f-maker" enterkeyhint="next" type="text" value="${v("brand")}"></div>
        <div class="field"><label for="f-barcode">${t("food.barcode")}</label>
          <div class="inrow"><input autocomplete="off" id="f-barcode" enterkeyhint="next" type="text" inputmode="numeric" value="${v("barcode")}"><button type="button" class="btn iconbtn" data-act="scanIntoForm" aria-label="${t("food.scanBarcode")}" title="${t("food.scanBarcode")}">${ICON.scan}</button></div></div>
      </div>
      <p class="small muted" style="margin:0">${t("food.per100")}</p>
      <div class="grid4">
        <div class="field"><label for="f-kcal">${t("unit.kcal")}</label><input autocomplete="off" id="f-kcal" enterkeyhint="next" type="number" step="any" min="0" required value="${v("kcal")}"></div>
        <div class="field"><label for="f-protein">${t("macro.protein")}</label><input autocomplete="off" id="f-protein" enterkeyhint="next" type="number" step="any" min="0" required value="${v("protein")}"></div>
        <div class="field"><label for="f-fat">${t("macro.fat")}</label><input autocomplete="off" id="f-fat" enterkeyhint="next" type="number" step="any" min="0" required value="${v("fat")}"></div>
        <div class="field"><label for="f-carbs">${t("macro.carbsShort")}</label><input autocomplete="off" id="f-carbs" enterkeyhint="next" type="number" step="any" min="0" required value="${v("carbs")}"></div>
      </div>
      <div class="field"><label for="f-serving">${t("food.serving")}</label><input autocomplete="off" id="f-serving" enterkeyhint="done" type="number" step="any" min="0" value="${v("serving")}" placeholder="${t("food.servingPlaceholder")}"></div>
      <button class="btn primary" type="submit">${s.id ? t("food.save") : s.meal ? t("food.saveAndAmount") : t("food.save")}</button>
      ${s.id ? `<button type="button" class="btn danger" data-act="${s.confirmDel ? "delFood" : "askDelFood"}">${s.confirmDel ? t("common.confirmDelete") : t("food.delete")}</button>` : ""}
      ${s.meal ? `<button type="button" class="btn" data-act="back">${t("common.back")}</button>` : ""}
    </form>`;
}

/** Saved products that look like the one being added: tap one to use it instead of creating a duplicate. */
function matchesBlock(list) {
  return `<div class="matches stack"><p class="small" style="margin:0"><b>${t("food.matchesTitle")}</b></p>
    <div class="list">${list.map(f => `<button type="button" class="item" data-act="useMatch" data-id="${esc(f.id)}"><div class="main"><div class="name"><span class="nm">${esc(f.name)}${f.brand ? ` <span class="muted small">${esc(f.brand)}</span>` : ""}</span>${isOwnFood(f) ? ownTag() : ""}</div>
      <div class="sub num">${t("search.per100", { kcal: Math.round(f.kcal) })} · ${dots(f)}</div></div></button>`).join("")}</div>
    <p class="small muted" style="margin:0">${t("food.matchesOther")}</p></div>`;
}

export function readFoodForm() {
  const g = id => $("#" + id)?.value.trim();
  const n = id => { const x = parseFloat(String(g(id) || "").replace(",", ".")); return isFinite(x) ? x : null; };
  return { name: g("f-title"), brand: g("f-maker") || null, barcode: (g("f-barcode") || "").replace(/\D/g, "") || null,
    kcal: n("f-kcal"), protein: n("f-protein"), fat: n("f-fat"), carbs: n("f-carbs"), serving: n("f-serving") };
}

export function setStatus(msg, err) { if (!ui.sheet) return; ui.sheet.status = msg; ui.sheet.err = !!err; ui.sheet.statusSeq = (ui.sheet.statusSeq || 0) + 1; renderSheet(); }

/** After a search: let the AI estimate the product by name, or read its label, when the right product is missing. */
function aiFallback(s) {
  if (!AI.ready()) return `<p class="small muted" style="margin:0">${t("off.aiNeedKey")}</p>`;
  return `<p class="small muted" style="margin:0">${s.offResults?.length ? t("off.notHere") : t("off.tryAI")}</p>
    <div class="grid2"><button class="btn" data-act="aiEstimate" ${s.aiBusy ? "disabled" : ""}>${s.aiBusy ? t("off.aiEstimating", { provider: AI.label() }) : t("off.aiEstimate")}</button>
    <button class="btn" data-act="labelPhoto">${t("search.labelPhoto")}</button></div>`;
}

export function offBlock(s, row) {
  if (!navigator.onLine) return `<p class="small muted" style="margin-top:14px">${t("off.offline")}</p>`;
  const q = (s.q || "").trim();
  let h = `<div style="margin-top:14px" class="stack">`;
  // Open Food Facts is searched by itself when typing pauses (actions.js scheduleOffSearch).
  if (s.offBusy && s.offBusyFor === q) h += `<p class="small muted" style="margin:0">${t("off.searching")}</p>`;
  if (s.offErr && s.offFor === q && !s.offBusy) h += `<div class="status err">${esc(s.offErr)}</div><button class="btn block" data-act="offRetry">${t("off.retry")}</button>`;
  if (s.offResults && s.offFor === q) h += s.offResults.length ? `<p class="small muted" style="margin:0">Open Food Facts${s.offQuery && s.offQuery !== q ? t("off.resultsPolish", { q: s.offQuery }) : ""}</p><div class="results">${s.offResults.map(row).join("")}</div>` : `<p class="small muted" style="margin:0">${t("off.noResults")}</p>`;
  // Translating the query to Polish costs an AI call, so it is offered, never done by itself.
  if (s.offFor === q && !s.offBusy && s.offResults && !s.offTranslated && canTranslate(q)) h += `<button class="btn block" data-act="offPolish">${t("off.searchPolish")}</button>`;
  if (s.offFor === q && !s.offBusy && (s.offResults || s.offErr)) h += aiFallback(s);
  return h + `</div>`;
}
