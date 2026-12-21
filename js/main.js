import { applyStaticText, bindEvents, handleAuthLink, paintSync } from "./actions.js";
import { setLang, tText } from "./i18n.js";
import { DEFAULT_GOALS, FOOD_SORTS } from "./data/foods.js";
import { hooks, IDB, sanitizeGoals, watchDay } from "./data/store.js";
import { AI } from "./services/ai.js";
import { Cloud, parseAuthHash, parseAuthQuery } from "./services/cloud.js";
import { Sync, syncNow, syncSoon } from "./services/sync.js";
import { watchForUpdates } from "./services/updates.js";
import { onChange, S, ui } from "./state.js";
import { render } from "./ui/views.js";

/* Yummer entry point: open storage, load settings, wire events, render. */
async function init(authLink) {
  try {
    await IDB.open();
    setLang(await IDB.get("kv", "lang")); applyStaticText();
    try { if (navigator.storage && navigator.storage.persist) S.persisted = await navigator.storage.persist(); } catch {}
    const g = sanitizeGoals(await IDB.get("kv", "goals")); if (g) { S.goals = g; S.goalsSet = true; } else S.goals = { ...DEFAULT_GOALS };
    const fs = await IDB.get("kv", "foodsSort"); if (FOOD_SORTS.includes(fs)) S.foodsSort = fs;
    const ai = await IDB.get("kv", "ai");
    if (ai) { AI.provider = ai.provider || "gemini"; AI.keys = { ...AI.keys, ...(ai.keys || {}) }; AI.geminiModel = ai.geminiModel || AI.geminiModel; }
    await Cloud.load();
    // Only a signed-in person uses the app: without a session it opens on the sign-in / sign-up screen.
    // A diary already on the phone stays there and goes up to the cloud at the first sign-in.
    S.gate = !Cloud.user;
    S.mode = "ready";
    S.foods = await IDB.all("foods");
    // The start screen offers a backup of a diary kept on this phone (it can always be saved, even without signing in).
    S.localData = S.foods.length > 0 || (await IDB.tx("entries", "readonly", st => st.count())) > 0;
    await watchDay();
    // Cloud sync: after each local change, and now (when signed in). Status changes repaint only the sync line.
    hooks.localWrite = () => syncSoon();
    Sync.onChange = paintSync;
    // A session that ended (refused refresh) brings back the start screen. An open sheet stays, so nothing typed is lost;
    // what it saves stays on the phone and goes up after the next sign-in.
    Cloud.onChange = () => { if (!Cloud.user && !S.gate) { S.gate = true; render(); } };
    if (authLink) await handleAuthLink(authLink);
    if (Cloud.user) syncNow();
  } catch (e) {
    S.mode = "error"; S.error = tText("app.storageError", { msg: e && e.message || e }); render();
  }
  // Reload into a new version only when no bottom sheet (search, food form…) is open.
  // Nor on the start screen, where an email and password may be half typed (it reloads when the app goes to the background).
  watchForUpdates({ canReload: () => !ui.sheet && !S.gate });
}


// Anti-framing: CSP frame-ancestors cannot be set from a <meta> tag on GitHub Pages, so refuse to run inside a frame.
if (window.top !== window.self) {
  document.body.hidden = true;
} else {
  // A link from a Supabase letter carries tokens after "#": read them once and take them out of the address at once.
  // Coming back from Google: ?code=… (or ?error=…). Both are taken out of the address straight away too.
  const authLink = parseAuthHash(location.hash) || (() => { const q = parseAuthQuery(location.search); return q && { ...q, oauth: true }; })();
  if (authLink) history.replaceState(null, "", location.pathname);
  setLang("auto"); applyStaticText();
  onChange(render);
  bindEvents();
  render();
  init(authLink);
}
