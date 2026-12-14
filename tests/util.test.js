import { test } from "node:test";
import assert from "node:assert/strict";
import { fm, r1, shift, scale, norm, dkey, headState, keepsKeyboard, keyboardInset, panelBlocks, pickedDate, revealDelta, monthGrid, shiftMonth, stickyHeadState } from "../js/util.js";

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
test("headState lets the search header scroll away going down and pins it going up", () => {
  const run = (ys, st = { pinned: false, anchor: 0 }) => { for (const y of ys) st = headState(st, y, 60); return st.pinned; };
  assert.equal(run([50]), false);                            // in its own place
  assert.equal(run([200, 220]), false);                      // scrolling down: scrolls away with the list
  assert.equal(run([200, 220, 210]), true);                  // scrolling up: pinned
  assert.equal(run([200, 220, 218, 216, 214, 212, 210]), true); // also when scrolling up slowly
  assert.equal(run([200, 220, 210, 205, 213]), false);       // down again: lets go at once
  assert.equal(run([200, 220, 210, 205, 206]), true);        // 1px of jitter keeps it
  assert.equal(run([200, 220, 210, 40]), false);             // back at the top
});
test("pickedDate accepts real calendar dates only", () => {
  assert.equal(pickedDate("2026-02-28"), "2026-02-28");
  assert.equal(pickedDate("2024-02-29"), "2024-02-29");
  assert.equal(pickedDate("2026-02-30"), null);
  assert.equal(pickedDate(""), null);
  assert.equal(pickedDate(undefined), null);
  assert.equal(pickedDate("2026-1-05"), null);
  assert.equal(pickedDate("0001-01-01"), null);
  assert.equal(pickedDate("2026-12-07<x>"), null);
});
test("revealDelta scrolls a field just into view", () => {
  assert.equal(revealDelta(100, 140, 0, 400), 0);          // already visible
  assert.equal(revealDelta(380, 420, 0, 400), 32);         // under the keyboard: scroll down
  assert.equal(revealDelta(-30, 10, 0, 400), -42);         // above the top: scroll up
  assert.equal(revealDelta(50, 600, 0, 400), 38);          // taller than the view: line up its top
  assert.equal(revealDelta(380, 420, 0, 400, 0), 20);
});
test("monthGrid starts weeks on Monday and pads with null", () => {
  const dec = monthGrid(2026, 12); // 1 December 2026 is a Tuesday
  assert.deepEqual(dec[0], [null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  assert.equal(dec.length, 5);
  assert.deepEqual(dec[4], ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", null, null, null]);
  assert.ok(dec.every(w => w.length === 7));
  const feb = monthGrid(2027, 2); // 1 February 2027 is a Monday, 28 days
  assert.equal(feb.length, 4);
  assert.equal(feb[0][0], "2027-02-01");
  assert.equal(monthGrid(2024, 2).flat().filter(Boolean).length, 29);
});
test("shiftMonth crosses year ends", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-05", 0), "2026-05");
});
test("stickyHeadState keeps My foods' head shown near the top and after a scroll back up", () => {
  const run = (ys, st = { shown: true, anchor: 0 }) => { for (const y of ys) st = stickyHeadState(st, y, 100, 60); return st.shown; };
  assert.equal(run([0]), true);              // at the top (switching to the tab scrolls here)
  assert.equal(run([400, 0]), true);
  assert.equal(run([150]), true);            // not past its own place yet
  assert.equal(run([200, 300]), false);      // scrolling down hides it
  assert.equal(run([200, 300, 295]), false); // a 5px jitter up keeps it hidden
  assert.equal(run([200, 300, 280]), true);  // a real scroll up brings it back
});
