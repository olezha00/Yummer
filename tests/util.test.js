import { test } from "node:test";
import assert from "node:assert/strict";
import { fm, r1, shift, scale, norm, dkey, headShown, keepsKeyboard, keyboardInset, panelBlocks } from "../js/util.js";

test("fm rounds big numbers and keeps one decimal for small ones", () => {
  assert.equal(fm(123.6), "124");
  assert.equal(fm(9.94), "9.9");
  assert.equal(fm(undefined), "0");
});
test("r1 rounds to one decimal", () => assert.equal(r1(2.345), 2.3));
test("shift moves a date key across month ends", () => {
  assert.equal(shift("2026-11-30", 1), "2026-12-01");
  assert.equal(shift("2026-03-01", -1), "2026-02-28");
});
test("dkey formats local dates", () => assert.equal(dkey(new Date(2026, 0, 5)), "2026-01-05"));
test("scale converts per-100 g values to an amount", () => {
  assert.deepEqual(scale({ kcal: 200, protein: 10, fat: 5, carbs: 30 }, 150), { kcal: 300, protein: 15, fat: 7.5, carbs: 45 });
});
test("norm ignores case and Polish diacritics", () => assert.equal(norm("Twaróg ŁOWICZ"), "twarog lowicz"));
test("keyboardInset measures the part of the screen under the keyboard", () => {
  assert.equal(keyboardInset(800, 800, 0), 0);
  assert.equal(keyboardInset(800, 460, 0), 340);
  assert.equal(keyboardInset(800, 460, 120), 220);
  assert.equal(keyboardInset(800, 900, 0), 0);
});
test("panelBlocks stops drags a scroll box cannot take", () => {
  assert.equal(panelBlocks(0, 500, 500, -10), true);    // nothing to scroll
  assert.equal(panelBlocks(0, 1000, 500, 10), true);    // at the top, pulling down
  assert.equal(panelBlocks(0, 1000, 500, -10), false);  // at the top, pushing up
  assert.equal(panelBlocks(500, 1000, 500, -10), true); // at the bottom, pushing up
  assert.equal(panelBlocks(250, 1000, 500, 10), false); // in the middle
});
test("keepsKeyboard tells text fields from other taps", () => {
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "search" }), true);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "number" }), true);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "" }), true);
  assert.equal(keepsKeyboard({ tagName: "TEXTAREA" }), true);
  assert.equal(keepsKeyboard({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "text", readOnly: true }), false);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "text", disabled: true }), false);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "date" }), false);
  assert.equal(keepsKeyboard({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(keepsKeyboard({ tagName: "SELECT" }), false);
  assert.equal(keepsKeyboard({ tagName: "BUTTON", type: "submit" }), false);
  assert.equal(keepsKeyboard(null), false);
});
test("headShown hides the search header on scroll down and shows it on scroll up", () => {
  assert.equal(headShown(50, 0, 60, 100, true), true);     // still near the top
  assert.equal(headShown(400, 300, 60, 100, true), false); // scrolling down
  assert.equal(headShown(380, 400, 60, 100, false), true); // scrolling up
  assert.equal(headShown(402, 400, 60, 100, false), false); // jitter keeps the state
  assert.equal(headShown(100, 400, 60, 100, false), true);  // back near the top
});
