import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeAIItem, sanitizeEntry, sanitizeFood, sanitizeGoals, sanitizeLabel } from "../js/data/store.js";

const evil = '"><img src=x onerror=alert(1)>';

test("backup foods with non-numeric macros are rejected", () => {
  assert.equal(sanitizeFood({ id: "a1", name: "X", kcal: evil, protein: 1, fat: 1, carbs: 1 }), null);
});
test("backup foods keep only known fields and clean values", () => {
  const f = sanitizeFood({ id: "a1", name: " Skyr ", kcal: "64", protein: 7.6, fat: 1.8, carbs: 4.3, barcode: "5901939103105", extra: "x", serving: 150 });
  assert.equal(f.name, "Skyr");
  assert.equal(f.kcal, 64);
  assert.equal(f.barcode, "5901939103105");
  assert.equal("extra" in f, false);
});
test("bad ids and barcodes are dropped", () => {
  assert.equal(sanitizeFood({ id: evil, name: "X", kcal: 1, protein: 1, fat: 1, carbs: 1 }), null);
  assert.equal(sanitizeFood({ id: "ok", name: "X", kcal: 1, protein: 1, fat: 1, carbs: 1, barcode: evil }).barcode, null);
});
test("entries need a real date and meal", () => {
  const base = { id: "e1", name: "Egg", grams: 60, kcal: 86, protein: 7.6, fat: 5.7, carbs: 0.4, date: "2026-11-22", meal: "breakfast" };
  assert.ok(sanitizeEntry(base));
  assert.equal(sanitizeEntry({ ...base, date: evil }), null);
  assert.equal(sanitizeEntry({ ...base, meal: "brunch" }), null);
});
test("goals must be numbers in range", () => {
  assert.deepEqual(sanitizeGoals({ kcal: "2000", protein: 120, fat: 60, carbs: 220 }), { kcal: 2000, protein: 120, fat: 60, carbs: 220 });
  assert.equal(sanitizeGoals({ kcal: evil, protein: 1, fat: 1, carbs: 1 }), null);
});
test("food source is limited to known values", () => {
  assert.equal(sanitizeFood({ id: "a1", name: "X", kcal: 1, protein: 1, fat: 1, carbs: 1, source: evil }).source, "custom");
  assert.equal(sanitizeFood({ id: "a1", name: "X", kcal: 1, protein: 1, fat: 1, carbs: 1, source: "off" }).source, "off");
});
test("AI items outside sane ranges are dropped", () => {
  assert.deepEqual(sanitizeAIItem({ name: " Гречка ", grams: "200", kcal: 220, protein: 8, fat: 2, carbs: 42 }), { name: "Гречка", grams: 200, kcal: 220, protein: 8, fat: 2, carbs: 42 });
  assert.equal(sanitizeAIItem({ name: "X", grams: 1e9, kcal: 1, protein: 1, fat: 1, carbs: 1 }), null);
  assert.equal(sanitizeAIItem({ name: "X", grams: 0, kcal: 1, protein: 1, fat: 1, carbs: 1 }), null);
  assert.equal(sanitizeAIItem({ name: "X", grams: 100, kcal: -5, protein: 1, fat: 1, carbs: 1 }), null);
  assert.equal(sanitizeAIItem({ name: "", grams: 100, kcal: 1, protein: 1, fat: 1, carbs: 1 }), null);
  assert.equal(sanitizeAIItem({ name: "x".repeat(500), grams: 100, kcal: 1, protein: 1, fat: 1, carbs: 1 }).name.length, 200);
});
test("label values are range-checked per 100 g", () => {
  const r = sanitizeLabel({ name: "Skyr", brand: null, barcode: "5901 939 103105", kcal: 64, protein: 250, fat: "x", carbs: 4.3, serving: 150 });
  assert.equal(r.barcode, "5901939103105");
  assert.equal(r.protein, null);
  assert.equal(r.fat, null);
  assert.equal(r.kcal, 64);
  assert.deepEqual(sanitizeLabel("nope"), {});
});
test("unreadable label values stay empty instead of becoming 0", () => {
  const r = sanitizeLabel({ name: "X", brand: null, barcode: null, kcal: null, protein: 5, fat: "", carbs: 0, serving: null });
  assert.equal(r.kcal, null);
  assert.equal(r.fat, null);
  assert.equal(r.carbs, 0);
  assert.equal(r.serving, null);
});

test("recent foods: the last same meal first, then the latest meal, then the rest", async () => {
  const { orderRecent } = await import("../js/data/store.js");
  const e = (name, date, meal) => ({ name, date, meal, per100: { kcal: 1 } });
  // newest first
  const list = [
    e("Tea", "2026-12-18", "breakfast"), e("Oats", "2026-12-18", "breakfast"),
    e("Apple", "2026-12-17", "snack"),
    e("Soup", "2026-12-17", "lunch"), e("Bread", "2026-12-17", "lunch"),
    e("Rice", "2026-12-16", "lunch"), e("Tea", "2026-12-16", "dinner"),
  ];
  const names = (m, n) => orderRecent(list, m, "2026-12-19", n).map(x => x.name);
  assert.deepEqual(names("lunch"), ["Soup", "Bread", "Tea", "Oats", "Apple", "Rice"]);
  assert.deepEqual(names("breakfast"), ["Tea", "Oats", "Apple", "Soup", "Bread", "Rice"]);
  assert.deepEqual(orderRecent(list, "dinner", "2026-12-19", 3).map(x => x.name), ["Tea", "Oats", "Apple"]);
  // the two meals are shown whole even past the limit
  assert.deepEqual(names("lunch", 2), ["Soup", "Bread", "Tea", "Oats"]);
  assert.deepEqual(orderRecent([], "lunch", "2026-12-19"), []);
  // the meal being filled now is not "the last lunch": yesterday's lunch comes first
  const now = [e("Pasta", "2026-12-18", "lunch"), ...list];
  assert.deepEqual(orderRecent(now, "lunch", "2026-12-18").map(x => x.name), ["Soup", "Bread", "Tea", "Oats", "Pasta", "Apple", "Rice"]);
  // a meal filled in later for an older day is not the latest meal
  const late = [e("Cake", "2026-12-10", "dinner"), ...list];
  assert.deepEqual(orderRecent(late, "breakfast", "2026-12-19", 3).map(x => x.name), ["Tea", "Oats", "Cake"]);
  assert.deepEqual(orderRecent(late, "dinner", "2026-12-19", 2).map(x => x.name), ["Tea", "Oats"]);
});
