import { DEFAULT_GOALS, FOOD_SORTS, isOwnFood, meals, ownFoodIds, searchFoods, sortFoods } from "../data/foods.js";
import { deviceLang, DICTS, I18N, LANGS, locale, raw, t, tText } from "../i18n.js";
import { AI } from "../services/ai.js";
import { Cloud, cloudErrorText } from "../services/cloud.js";
import { Sync } from "../services/sync.js";
import { APP_VERSION } from "../services/updates.js";
import { S } from "../state.js";
import { $, dateLabel, dateSub, esc, fm, fromKey, stickyHeadState, keyboardInset, monthGrid, today } from "../util.js";

/* ---------- Rendering ---------- */
export function totals(list) { return list.reduce((sum, e) => ({ kcal: sum.kcal + (+e.kcal || 0), protein: sum.protein + (+e.protein || 0), fat: sum.fat + (+e.fat || 0), carbs: sum.carbs + (+e.carbs || 0) }), { kcal: 0, protein: 0, fat: 0, carbs: 0 }); }

export function dial(tot, g) {
  const R = 56, C = 2 * Math.PI * R, pct = Math.min(1, g.kcal ? tot.kcal / g.kcal : 0), over = tot.kcal > g.kcal;
  const left = Math.round(g.kcal - tot.kcal);
  return `<div class="dial" role="img" aria-label="${t("diary.dialAria", { eaten: Math.round(tot.kcal), goal: g.kcal })}">
    <svg viewBox="0 0 132 132"><circle cx="66" cy="66" r="${R}" fill="none" stroke="var(--sunk)" stroke-width="12"/>
    ${pct > 0 ? `<circle cx="66" cy="66" r="${R}" fill="none" stroke="${over ? "var(--warn)" : "var(--accent)"}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${C * pct} ${C}"/>` : ""}</svg>
    <div class="center"><div class="big num">${Math.abs(left)}</div><div class="small">${t("unit.kcal")}<br>${left >= 0 ? t("diary.left") : t("diary.over")}</div></div></div>`;
}
export function macroBar(label, key, tot, g, color) {
  const pct = g[key] ? Math.min(100, tot[key] / g[key] * 100) : 0;
  return `<div class="macro"><div class="row"><b>${label}</b><span class="num">${fm(tot[key])} / ${g[key]} ${t("unit.g")}</span></div>
    <div class="bar"><i style="width:${pct}%;background:var(${color})"></i></div></div>`;
}
/** Trash can icon for the swipe Delete button; the button carries the accessible label. */
const TRASH = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>`;
/** Calendar icon for the date picker in the Diary header. */
const CAL = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`;
/** Bottom bar icons: Diary (an open book), Add (plus) and Profile (a person). Buttons carry the labels. */
const NAV_ICON = {
  diary: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 6.5C10 5 7.5 4.5 4 4.5v13.5c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V4.5c-3.5 0-6 .5-8 2zM12 6.5V20"/></svg>`,
  add: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>`,
  profile: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6"/></svg>`,
};
/** Which bottom bar button a page belongs to: My foods and Settings live in Profile. */
export const navTab = tab => tab === "diary" ? "diary" : "profile";
/** Small «own» label for products the user made themselves. */
export const ownTag = () => `<span class="tag">${t("search.tagOwn")}</span>`;
/** One macro value with a colored round badge holding its first letter; screen readers hear the full name. */
const dot = (cls, name, value) => `<i class="${cls}"><b aria-hidden="true">${t(`macro.${name}Letter`)}</b><span class="sr">${t(`macro.${name}`)} </span>${fm(value)}</i>`;
export const dots = e => `<span class="dots num">${dot("p", "protein", e.protein)}${dot("f", "fat", e.fat)}${dot("c", "carbs", e.carbs)}</span>`;

export function viewDiary() {
  const tot = totals(S.entries), g = S.goals, own = ownFoodIds(S.foods);
  let h = "";
  if (S.mode === "error") return `<div class="banner warn">${esc(S.error)}</div>`;
  if (!S.goalsSet && S.mode !== "loading") h += `<div class="banner">${t("diary.defaultGoals", { kcal: DEFAULT_GOALS.kcal })} <button class="btn" data-act="tab" data-tab="goals" style="padding:4px 10px;margin-left:4px">${t("diary.setGoals")}</button></div>`;
  h += `<section class="summary">${dial(tot, g)}<div class="macros">
      ${macroBar(t("macro.protein"), "protein", tot, g, "--protein")}${macroBar(t("macro.fat"), "fat", tot, g, "--fat")}${macroBar(t("macro.carbs"), "carbs", tot, g, "--carbs")}</div>
      <div class="kcalline num"><span>${t("diary.eaten", { n: raw(`<b>${Math.round(tot.kcal)}</b>`) })}</span><span>${t("diary.goal", { n: raw(`<b>${g.kcal}</b>`) })}</span></div></section>`;
  for (const [key, label] of meals()) {
    const items = S.entries.filter(e => e.meal === key).sort((a, b) => a.createdAt - b.createdAt);
    const mt = totals(items);
    h += `<section class="meal"><div class="mhead"><h2>${label}</h2><span class="mk num">${items.length ? Math.round(mt.kcal) + " " + t("unit.kcal") : ""}</span></div><div class="list">`;
    for (const e of items) h += `<div class="swipe"><button class="swipe-del" data-act="swipeDel" data-id="${esc(e.id)}" aria-label="${t("diary.deleteEntry", { name: e.name })}">${TRASH}</button>
      <button class="item" data-act="editEntry" data-id="${esc(e.id)}"><div class="main"><div class="name"><span class="nm">${esc(e.name)}</span>${own.has(e.foodId) ? ownTag() : ""}</div>
      <div class="sub num">${fm(e.grams)} ${t("unit.g")} · ${dots(e)}</div></div><div class="kc num">${Math.round(e.kcal)}</div></button></div>`;
    h += `<button class="addrow" data-act="add" data-meal="${key}">${t("diary.addFood")}</button></div></section>`;
  }
  return h;
}

/** Compact month calendar under the Diary date bar: month arrows, Monday-first weeks, today ringed and
 *  the open day filled in the accent color. `ym` is the month shown, "YYYY-MM". */
export function calendar(ym) {
  const [y, m] = ym.split("-").map(Number), td = today(), loc = locale();
  const title = new Date(y, m - 1, 1).toLocaleDateString(loc, { month: "long", year: "numeric" });
  const wd = [0, 1, 2, 3, 4, 5, 6].map(i => new Date(2024, 0, 1 + i).toLocaleDateString(loc, { weekday: "short" }).replace(".", "")); // 1 Jan 2024 is a Monday
  const cell = k => !k ? `<span></span>` : `<button data-act="calDay" data-k="${k}" class="${k === S.date ? "sel" : ""}${k === td ? " today" : ""}"${k === S.date ? ' aria-pressed="true"' : ""}${k === td ? ' aria-current="date"' : ""} aria-label="${esc(fromKey(k).toLocaleDateString(loc, { day: "numeric", month: "long", year: "numeric" }))}">${+k.slice(8)}</button>`;
  return `<div class="calpop" id="calpop" role="group" aria-label="${t("day.pick")}">
    <div class="calhead"><button data-act="calMonth" data-n="-1" aria-label="${t("cal.prevMonth")}">‹</button><b>${esc(title)}</b><button data-act="calMonth" data-n="1" aria-label="${t("cal.nextMonth")}">›</button></div>
    <div class="calgrid">${wd.map(d => `<span class="wd">${esc(d)}</span>`).join("")}${monthGrid(y, m).flat().map(cell).join("")}</div>
    ${S.date !== td || ym !== td.slice(0, 7) ? `<button class="caltoday" data-act="calToday">${t("day.today")}</button>` : ""}
  </div>`;
}

/** Profile: the account (email and type), then Goals, My foods and Settings. */
export function viewProfile() {
  const n = S.foods.filter(isOwnFood).length, u = Cloud.user, g = S.goals;
  const row = (tab, label, sub) => `<button class="item prow" data-act="tab" data-tab="${tab}"><div class="main"><div class="name"><span class="nm">${label}</span></div>${sub ? `<div class="sub">${sub}</div>` : ""}</div><span class="chev" aria-hidden="true">›</span></button>`;
  const info = (label, value) => `<div class="item kv"><div class="main"><div class="sub">${label}</div><div class="name">${value}</div></div></div>`;
  let h = `<div class="section-title">${t("tab.profile")}</div>`;
  if (u) h += `<div class="list" style="margin-bottom:14px">${info(t("account.email"), esc(u.email))}${info(t("profile.plan"), t("profile.plan." + (u.plan === "premium" ? "premium" : "free")))}</div>`;
  return h + `<div class="list">${row("goals", t("goals.title"), t("profile.goalsSub", { kcal: +g.kcal || 0, protein: +g.protein || 0, fat: +g.fat || 0, carbs: +g.carbs || 0 }))}${row("foods", t("tab.foods"), t("profile.foodsCount", { n }))}${row("settings", t("tab.settings"), t("profile.settingsSub"))}</div>`;
}

export function viewFoods() {
  // The search box and Create food stick under the top bar; watchFoodsHead() slides them away while the
  // list scrolls down and brings them back on scroll up. Typing redraws only #fbody (foodsBody).
  let h = `<div class="section-title">${t("foods.title")}</div><p class="muted small">${t("foods.intro")}</p>`;
  if (!S.foods.some(isOwnFood)) return h + `<button class="btn primary block" data-act="newFood" style="margin-bottom:12px">${t("foods.create")}</button><div class="card empty">${t("foods.empty")}</div>`;
  h += `<div class="fhead" id="fhead">
    <input autocomplete="off" type="search" id="fq" placeholder="${t("foods.search")}" aria-label="${t("foods.search")}" value="${esc(S.foodsQ)}" autocorrect="on" spellcheck="true" enterkeyhint="search">
    <div class="frow2"><select id="fsort" aria-label="${t("foods.sortAria")}">${FOOD_SORTS.map(k => `<option value="${k}" ${S.foodsSort === k ? "selected" : ""}>${t("foods.sort." + k)}</option>`).join("")}</select>
    <button class="btn primary" data-act="newFood">${t("foods.create")}</button></div></div>`;
  return h + `<div id="fbody">${foodsBody()}</div>`;
}

export function foodsBody() {
  // Only products the user made; those saved from Open Food Facts stay out of this list (search and the barcode lookup still use them).
  const foods = sortFoods(searchFoods(S.foods.filter(isOwnFood), S.foodsQ), S.foodsSort, locale()); // the chosen order, also while searching
  if (!foods.length) return `<div class="card empty">${t("foods.nothing", { q: S.foodsQ.trim() })}</div>`;
  // Tapping a product edits it; the "+" after its calories adds it to today's diary. All are the user's own.
  return `<div class="list">${foods.map(f => `<div class="frow"><button class="item" data-act="editFood" data-id="${esc(f.id)}"><div class="main"><div class="name"><span class="nm">${esc(f.name)}${f.brand ? ` <span class="muted small">${esc(f.brand)}</span>` : ""}</span>${ownTag()}</div>
    <div class="sub num">${dots(f)}</div></div><div class="kc num">${Math.round(f.kcal)}<span class="muted small"> ${t("unit.kcal")}</span></div></button><button class="fadd" data-act="foodAdd" data-id="${esc(f.id)}" aria-label="${t("foods.addAria", { name: f.name })}"></button></div>`).join("")}</div>`;
}

/* My foods' sticky head: hidden while the page scrolls down, back as soon as it scrolls up (its own rule,
   stickyHeadState in util.js, not the Add food sheet's headState). One window listener; it finds the current #fhead each time,
   since render() rebuilds it. Layout is measured in measureFoodsHead(), so a scroll only reads scrollY.
   Scrolls while a sheet locks the page, and the jump back when it closes, do not count. */
let foodsHead = { shown: true, anchor: 0 }, headStart = 0, headHeight = 0, maxY = 0, afterLock = false;
export function measureFoodsHead() {
  const html = document.documentElement, head = document.getElementById("fhead"), top = document.querySelector("#app header.top");
  if (!head || !top || html.classList.contains("sheet-open")) return;
  html.style.setProperty("--top-h", top.offsetHeight + "px"); // the head sticks just below the top bar
  const prev = head.previousElementSibling, stick = parseFloat(getComputedStyle(head).top) || 0;
  headStart = prev ? prev.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(prev).marginBottom) || 0) + window.scrollY - stick : 0; // scroll where the head starts to stick
  html.style.setProperty("--fhead-start", headStart + "px"); // keeps it in place while a sheet locks the page
  headHeight = head.offsetHeight;
  maxY = html.scrollHeight - window.innerHeight;
}
export function watchFoodsHead() {
  window.addEventListener("scroll", () => {
    const head = document.getElementById("fhead");
    if (!head) { afterLock = false; return; }
    if (document.documentElement.classList.contains("sheet-open")) { afterLock = true; return; }
    const y = Math.max(0, Math.min(window.scrollY, maxY)); // ignore the rubber-band bounce at either end
    // While the on-screen keyboard is open for the box, iOS scrolls the page to fit it: that must not hide the box.
    const vv = window.visualViewport;
    if (document.activeElement?.id === "fq" && vv && keyboardInset(document.documentElement.clientHeight, vv.height, vv.offsetTop) > 80) { foodsHead.anchor = y; return; }
    if (afterLock) { afterLock = false; measureFoodsHead(); foodsHead = { shown: !head.classList.contains("away"), anchor: y }; return; } // the page put back where it was
    const was = !head.classList.contains("away"); // a redraw brings it back
    foodsHead = stickyHeadState({ shown: was, anchor: was === foodsHead.shown ? foodsHead.anchor : y }, y, headStart, headHeight);
    if (!foodsHead.shown && head.contains(document.activeElement)) document.activeElement.blur(); // never type into a hidden box
    head.classList.toggle("away", !foodsHead.shown);
    head.inert = !foodsHead.shown;
  }, { passive: true });
  // The top bar and the list change size with fonts, text size and rotation.
  window.addEventListener("resize", measureFoodsHead);
  // Saves made in a sheet redraw the list while the page is locked, so measure again once the sheet closes.
  let locked = false;
  new MutationObserver(() => {
    const now = document.documentElement.classList.contains("sheet-open");
    if (locked && !now) measureFoodsHead();
    locked = now;
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  document.fonts?.ready.then(measureFoodsHead);
}

/** One line about the cloud copy: synced at, syncing, offline, waiting changes or the error. Plain text. */
export function syncLine() {
  const at = Sync.lastAt ? new Date(Sync.lastAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "";
  if (Sync.status === "busy") return tText("sync.busy");
  if (Sync.status === "offline") return tText("sync.offline", { n: Sync.pending });
  if (Sync.status === "error") return tText("sync.failed", { msg: cloudErrorText(Sync.error) });
  const skipped = Sync.skipped ? " " + tText("sync.skipped", { n: Sync.skipped }) : "";
  if (Sync.status === "ok") return (Sync.pending ? tText("sync.pending", { n: Sync.pending }) : tText("sync.done", { time: at })) + skipped;
  return "";
}

/** The Google "G" (brand colours, as Google's sign-in guidelines ask). */
const GOOGLE = `<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

/** Settings → Account: sign in or create an account; when signed in, the sync state and Sign out. */
export function viewAccount(onStart = false) {
  const a = S.acct, u = Cloud.user;
  let h = onStart ? "" : `<div class="section-title">${t("account.title")}</div>`; // the start screen has its own intro
  if (a.notice) h += `<div class="banner${a.notice.err ? " warn" : ""}">${esc(a.notice.text)}</div>`;
  if (a.recovery) {
    return h + `<form class="card stack" id="newPassForm">
      <p class="small" style="margin:0">${t("account.newPassFor", { email: a.recovery.email || "…" })}</p>
      <div class="field"><label for="a-newpass">${t("account.newPass")}</label><input id="a-newpass" type="password" autocomplete="new-password" minlength="8" required></div>
      <button class="btn primary" type="submit">${t("account.savePass")}</button>
      <button class="btn" type="button" data-act="acctCancelRecovery">${t("account.cancel")}</button>
      <div class="status" id="acctStatus"></div></form>`;
  }
  if (u) {
    return h + `<div class="card stack">
      <p class="small" style="margin:0">${t("account.signedInAs", { email: u.email })}</p>
      <p class="small muted" style="margin:0">${t("account.syncIntro")}</p>
      <div class="status" id="syncStatus">${esc(syncLine())}</div>
      <button class="btn" data-act="syncNow">${t("sync.now")}</button>
      <div class="status" id="acctStatus"></div></div>`;
  }
  const up = a.mode === "signup";
  const expired = Cloud.expired && !a.notice ? `<p class="small" style="margin:0">${t("account.expired", { email: Cloud.expired.email })}</p>` : "";
  if (a.sent) {
    return h + `<div class="card stack">
      <p class="small" style="margin:0">${t("account.letterSent", { email: a.sent })}</p>
      <p class="small muted" style="margin:0">${t("account.letterHint")}</p>
      <button class="btn primary" data-act="acctToSignIn">${t("account.toSignIn")}</button>
      <button class="btn" data-act="acctResend">${t("account.resend")}</button>
      <div class="status" id="acctStatus"></div></div>`;
  }
  return h + `<form class="card stack" id="accountForm">
    ${onStart ? "" : `<p class="small muted" style="margin:0">${t("account.intro")}</p>`}${expired}
    <div class="seg" role="group" aria-label="${t("account.title")}">
      <button type="button" data-act="acctMode" data-m="signin" aria-pressed="${!up}">${t("account.signIn")}</button>
      <button type="button" data-act="acctMode" data-m="signup" aria-pressed="${up}">${t("account.signUp")}</button>
    </div>
    <div class="field"><label for="a-email">${t("account.email")}</label><input id="a-email" type="email" autocomplete="username" autocapitalize="off" spellcheck="false" inputmode="email" enterkeyhint="next" value="${esc(a.email)}" required></div>
    <div class="field"><label for="a-pass">${t("account.password")}</label><input id="a-pass" type="password" autocomplete="${up ? "new-password" : "current-password"}" ${up ? 'minlength="8"' : ""} enterkeyhint="go" required></div>
    ${up ? `<p class="small muted" style="margin:0">${t("account.passHint")}</p>` : ""}
    <button class="btn primary" type="submit">${up ? t("account.create") : t("account.signIn")}</button>
    ${up ? "" : `<button class="btn" type="button" data-act="acctForgot">${t("account.forgot")}</button>`}
    ${a.unconfirmed ? `<button class="btn" type="button" data-act="acctResend">${t("account.resend")}</button>` : ""}
    <div class="or small muted">${t("account.or")}</div>
    <button class="btn google" type="button" data-act="acctGoogle">${GOOGLE}${up ? t("account.googleUp") : t("account.google")}</button>
    <div class="status" id="acctStatus"></div>
  </form>`;
}

/** The start screen while nobody is signed in: sign in or sign up (the app is for signed-in people only). */
export function viewWelcome() {
  return `<p class="muted" style="margin:0 0 14px">${t("welcome.text")}</p>${viewAccount(true)}${S.localData ? `
  <div class="card stack" style="margin-top:14px">
    <p class="small muted" style="margin:0">${t("welcome.backupHint")}</p>
    <button class="btn" data-act="export">${t("backup.export")}</button>
    <div class="status" id="bkStatus"></div>
  </div>` : ""}`;
}

export function viewSettings() {
  const masked = AI.key ? AI.key.slice(0, 4) + "…" + AI.key.slice(-4) : "";
  return viewAccount() + viewLanguage() + `
  <div class="section-title" style="margin-top:22px">${t("ai.title")}</div>
  <form class="card stack" id="keyForm">
    <p class="small muted" style="margin:0">${t("ai.intro")}</p>
    <div class="seg" role="group" aria-label="${t("ai.providerAria")}">
      <button type="button" data-act="provider" data-p="gemini" aria-pressed="${AI.provider === "gemini"}">${t("ai.geminiFree")}</button>
      <button type="button" data-act="provider" data-p="claude" aria-pressed="${AI.provider === "claude"}">Claude</button>
    </div>
    ${AI.provider === "gemini"
      ? `<p class="small muted" style="margin:0">${t("ai.geminiHelp")}</p>`
      : `<p class="small muted" style="margin:0">${t("ai.claudeHelp")}</p>`}
    ${AI.key ? `<p class="small" style="margin:0">${t("ai.current")} <span class="keybox">${esc(masked)}</span></p>` : ""}
    <div class="field"><label for="k-key">${AI.key ? t("ai.replaceKey") : t("ai.keyFor", { provider: AI.label() })}</label><input id="k-key" type="password" class="keybox" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${AI.provider === "gemini" ? "AIza…" : "sk-ant-…"}"></div>
    ${AI.provider === "gemini" ? `<div class="field"><label for="k-model">${t("ai.model")}</label><input id="k-model" type="text" class="keybox" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(AI.geminiModel)}"></div>` : ""}
    <div class="grid2"><button class="btn primary" type="submit">${t("common.save")}</button>${AI.key ? `<button class="btn" type="button" data-act="testKey">${t("ai.test")}</button>` : ""}</div>
    ${AI.key ? `<button class="btn danger" type="button" data-act="${S.confirmKeyDel ? "delKey" : "askDelKey"}">${S.confirmKeyDel ? t("ai.confirmDeleteKey") : t("ai.deleteKey")}</button>` : ""}
    <div class="status" id="keyStatus"></div>
  </form>
  <div class="section-title" style="margin-top:22px">${t("backup.title")}</div>
  <div class="card stack">
    <p class="small muted" style="margin:0">${Cloud.user ? t("backup.introCloud") : t("backup.intro")}</p>
    <div class="grid2"><button class="btn" data-act="export">${t("backup.export")}</button><button class="btn" data-act="import">${t("backup.import")}</button></div>
    <div class="status" id="bkStatus"></div>
  </div>
  ${Cloud.user && !S.acct.recovery ? viewLeave() : ""}
  <p class="small muted" style="margin-top:18px">${offCredit()}</p>
  <p class="small muted" style="margin-top:4px">Yummer ${esc(APP_VERSION.replace("yummer-", ""))}</p>`;
}
/** Bottom of Settings: Sign out and Delete account, each with a second tap to confirm. */
function viewLeave() {
  const a = S.acct;
  return `<div class="card stack" style="margin-top:22px">
    <p class="small muted" style="margin:0">${t("account.signOutHint")}</p>
    <button class="btn" data-act="${a.confirmOut ? "signOut" : "askSignOut"}">${a.confirmOut ? t("account.confirmSignOut") : t("account.signOut")}</button>
    ${a.confirmDel ? `<p class="small" style="margin:0">${t("profile.deleteWarn")}</p>` : ""}
    <button class="btn danger" data-act="${a.confirmDel ? "deleteAccount" : "askDeleteAccount"}">${a.confirmDel ? t("profile.confirmDelete") : t("profile.delete")}</button>
    ${a.confirmDel ? `<button class="btn" data-act="cancelDeleteAccount">${t("account.cancel")}</button>` : ""}
    <div class="status" id="leaveStatus"></div></div>`;
}
export const offCredit = () => t("common.offData", { link: raw('<a href="https://world.openfoodfacts.org" target="_blank" rel="noopener" style="color:inherit">Open Food Facts</a>') });
export function viewLanguage() {
  const opt = (v, label) => `<option value="${v}" ${I18N.choice === v ? "selected" : ""}>${label}</option>`; // label is t() output or a dictionary constant
  return `<div class="section-title" style="margin-top:22px">${t("lang.title")}</div>
  <div class="card"><select id="langSel" aria-label="${t("lang.title")}">
    ${opt("auto", t("lang.auto", { name: DICTS[deviceLang()]["lang.name"] }))}${LANGS.map(l => opt(l, DICTS[l]["lang.name"])).join("")}
  </select></div>`;
}
export function viewGoals() {
  const g = S.goals, kFromMacros = Math.round(g.protein * 4 + g.fat * 9 + g.carbs * 4);
  return `<div class="section-title">${t("goals.title")}</div>
  <form class="card stack" id="goalsForm">
    <div class="field"><label for="g-kcal">${t("goals.kcal")}</label><input autocomplete="off" id="g-kcal" enterkeyhint="next" type="number" inputmode="numeric" min="800" max="6000" value="${esc(g.kcal)}"></div>
    <div class="grid2">
      <div class="field"><label for="g-protein">${t("goals.protein")}</label><input autocomplete="off" id="g-protein" enterkeyhint="next" type="number" inputmode="numeric" min="0" value="${esc(g.protein)}"></div>
      <div class="field"><label for="g-fat">${t("goals.fat")}</label><input autocomplete="off" id="g-fat" enterkeyhint="next" type="number" inputmode="numeric" min="0" value="${esc(g.fat)}"></div>
      <div class="field"><label for="g-carbs">${t("goals.carbs")}</label><input autocomplete="off" id="g-carbs" enterkeyhint="done" type="number" inputmode="numeric" min="0" value="${esc(g.carbs)}"></div>
      <div class="field"><label>${t("goals.fromMacros")}</label><div class="num" style="padding:10px 0" id="g-calc">${kFromMacros} ${t("unit.kcal")}</div></div>
    </div>
    <p class="small muted">${t("goals.hint")}</p>
    <button class="btn primary" type="submit">${t("goals.save")}</button>
  </form>`;
}

export function render() {
  const app = $("#app"), active = document.activeElement?.id;
  // Typing in My foods search: redraw only the list, since a new input would close the iOS keyboard.
  const fq = active === "fq" && S.tab === "foods" && S.mode !== "loading" && S.foods.length ? document.getElementById("fq") : null;
  const fbody = fq && fq.value === S.foodsQ ? document.getElementById("fbody") : null; // a cleared search redraws all
  if (fbody) { fbody.innerHTML = foodsBody(); measureFoodsHead(); renderTabs(); return; }
  const sub = !S.gate && (S.tab === "foods" || S.tab === "settings" || S.tab === "goals"); // pages inside Profile have a way back
  const head = `<header class="top">${sub ? `<button class="backlink" data-act="tab" data-tab="profile">‹ ${t("tab.profile")}</button>` : `<div class="brand">Yummer</div>`}${S.tab === "diary" && !S.gate ? `<div class="datenav">
    <button data-act="day" data-d="-1" aria-label="${t("day.prev")}">‹</button><div class="label">${esc(dateLabel(S.date))}${dateSub(S.date) ? ` <small>${esc(dateSub(S.date))}</small>` : ""}</div>
    <button data-act="day" data-d="1" aria-label="${t("day.next")}">›</button>
    <button class="cal" data-act="calToggle" aria-label="${t("day.pick")}" aria-expanded="${!!S.calMonth}"${S.calMonth ? ' aria-controls="calpop"' : ""}>${CAL}</button></div>${S.calMonth ? calendar(S.calMonth) : ""}` : ""}</header>`;
  const body = S.mode === "loading" ? `<p class="muted">${t("app.loading")}</p>` : S.gate && S.mode !== "error" ? viewWelcome() : S.tab === "diary" ? viewDiary() : S.tab === "foods" ? viewFoods() : S.tab === "settings" ? viewSettings() : S.tab === "goals" ? viewGoals() : viewProfile();
  app.innerHTML = head + body; // the toast lives outside #app (index.html), so inert under a sheet does not reach it
  if (active && (S.tab === "settings" || S.tab === "goals" || S.gate)) {
    const el = document.getElementById(active);
    if (el) el.focus();
  }
  measureFoodsHead();
  renderTabs();
}
export function renderTabs() {
  let nav = $("nav.tabs");
  if (!nav) { nav = document.createElement("nav"); nav.className = "tabs"; nav.setAttribute("aria-label", t("tab.aria")); document.body.appendChild(nav); }
  nav.hidden = !!S.gate; // the start screen has no tabs
  const on = navTab(S.tab), btn = k => `<button class="nb" data-act="tab" data-tab="${k}" aria-label="${t("tab." + k)}" ${on === k ? 'aria-current="page"' : ""}>${NAV_ICON[k]}</button>`;
  nav.innerHTML = `<div class="in">${btn("diary")}<button class="nb plus" data-act="plus" aria-label="${t("tab.add")}">${NAV_ICON.add}</button>${btn("profile")}</div>`;
}
export let toastTimer;
/** Toast message above the tab bar. action = { label, act } adds a button (e.g. Undo) handled by data-act. */
const toastHTML = () => S.toast ? `<span>${esc(S.toast)}</span>${S.toastAction ? `<button class="toast-act" data-act="${esc(S.toastAction.act)}">${esc(S.toastAction.label)}</button>` : ""}` : "";
export function toast(msg, isErr, action) {
  S.toast = msg; S.toastErr = !!isErr; S.toastAction = action || null;
  const paint = () => { const el = $("#toast"); if (el) { el.innerHTML = toastHTML(); el.classList.toggle("err", S.toastErr); } };
  paint(); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { S.toast = ""; S.toastAction = null; paint(); }, action ? 6000 : 4000);
}
export function clearToast() { clearTimeout(toastTimer); S.toast = ""; S.toastAction = null; const el = $("#toast"); if (el) el.innerHTML = ""; }
