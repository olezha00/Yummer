import { DEFAULT_GOALS } from "./data/foods.js";
import { today } from "./util.js";

/* ---------- State ---------- */
export const S = {
  mode: "loading", // loading | db | local | error
  tab: "diary",
  foodsQ: "", // the search typed in My foods
  foodsSort: "az", // My foods order: FOOD_SORTS in data/foods.js
  date: today(),
  calMonth: null, // the month shown in the open Diary calendar ("YYYY-MM"), null when it is closed
  goals: { ...DEFAULT_GOALS },
  foods: [],
  entries: [],
  sample: null, imagesOK: false,
  // Account card in Settings: mode signin | signup; sent = email a confirmation letter went to;
  // notice = { text, err } after an email link; recovery = { token, email } while setting a new password.
  acct: { mode: "signin", email: "", sent: null, notice: null, recovery: null, confirmOut: false, confirmDel: false, unconfirmed: false },
  localData: false, // a diary is already on this phone (the start screen offers a backup)
  gate: false, // the start screen with sign-in and sign-up: the app is used only by a signed-in person
};

/** UI state for the bottom sheet that is currently open (null when closed). */
export const ui = { sheet: null };

/* Change notification: the data layer calls changed(), main.js subscribes render().
   This keeps data/ free of any import from ui/ (no import cycles). */
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function changed() { for (const fn of listeners) fn(); }
