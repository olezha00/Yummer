import { test } from "node:test";
import assert from "node:assert/strict";
import { genericFoods, isOwnFood, mealForHour, sortFoods, makeMatcher, matchesQuery, ownFoodIds, searchFoods, stem } from "../js/data/foods.js";
import { norm } from "../js/util.js";

test("products the user made are own; Open Food Facts and generic ones are not", () => {
  assert.equal(isOwnFood({ source: "custom" }), true);
  assert.equal(isOwnFood({ source: "mine" }), true);
  assert.equal(isOwnFood({ source: "off" }), false);
  assert.equal(isOwnFood({ source: "generic" }), false);
  assert.equal(isOwnFood(null), false);
});
test("ownFoodIds lists only own products", () => {
  const ids = ownFoodIds([{ id: "a", source: "custom" }, { id: "b", source: "off" }, { id: "c", source: "mine" }]);
  assert.deepEqual([...ids].sort(), ["a", "c"]);
  assert.equal(ids.has(undefined), false);
});

test("stem cuts word endings in all four languages", () => {
  assert.equal(stem(norm("помидоры")), "помидор");
  assert.equal(stem(norm("яблоки")), "яблок");
  assert.equal(stem(norm("сыр")), "сыр");          // too short to cut
  assert.equal(stem(norm("jabłka")), "jablk");
  assert.equal(stem("tomatoes"), "tomato");
  assert.equal(stem("berries"), "berry");
  assert.equal(stem("tomaten"), "tomat");
  assert.equal(stem("3.2%"), "3.2%");
});
test("matchesQuery finds a food whatever form of the word is typed", () => {
  const has = (name, q) => matchesQuery(norm(name), norm(q));
  assert.equal(has("Помидор", "Помидоры"), true);
  assert.equal(has("Яблоко", "яблоки"), true);
  assert.equal(has("Куриная грудка", "куриные грудки"), true);
  assert.equal(has("Гречка отварная", "гречку"), true);
  assert.equal(has("Jabłko", "jabłka"), true);
  assert.equal(has("Pomidor", "pomidory"), true);
  assert.equal(has("Tomato", "tomatoes"), true);
  assert.equal(has("Tomate", "Tomaten"), true);
  assert.equal(has("Banana", "bananas"), true);
  assert.equal(has("Молоко 3.2%", "молоко 3.2%"), true);
  assert.equal(has("Огурец", "огурцы"), true);
  assert.equal(has("Яйцо куриное", "яйца"), true);
  assert.equal(has("Яблоко", "яблоки,"), true);
  assert.equal(has("Виноград", "вино"), true);
  assert.equal(has("Салат", "сало"), false);
  assert.equal(has("Сыр твёрдый", "сыры"), true);
  assert.equal(has("Салат", "сал"), true);
  assert.equal(has("Weizenbrot", "wein"), false);
  assert.equal(has("Ricotta", "rice"), false);
  assert.equal(has("Молодой картофель", "молока"), false);
  assert.equal(has("Brown rice", "brownies"), false);
  assert.equal(has("Vollkornbrot", "brot"), true);
  assert.equal(has("Milchkaffee", "kaffee"), true);
  assert.equal(has("Ogórek", "ogórki"), true);
  assert.equal(has("Chickpeas, canned", "chicken"), false);
  assert.equal(has("Pastrami", "pasta"), false);
  assert.equal(has("Сливы", "сливки"), false);
  assert.equal(has("Масло сливочное", "сливки"), false);
  assert.equal(has("Свиная грудинка", "грудки"), false);
  assert.equal(has("Яблоко", "("), false);
  assert.equal(has("Onion", "onions"), true);
  assert.equal(has("Mushroom", "mushrooms"), true);
  assert.equal(has("Lemon", "lemons"), true);
  assert.equal(has("Butter", "button"), false);
  assert.equal(has("Button mushrooms", "butter"), false);
  assert.equal(has("Frankfurters (Wiener)", "wine"), false);
  assert.equal(has("Сыр гауда", "сырая"), false);
  assert.equal(has("Сыр гауда", "сыры"), true);
  assert.equal(has("Cookie", "cookies"), true);
  assert.equal(has("Apple", "apples"), true);
  assert.equal(has("Orange juice", "oranges"), true);
  assert.equal(has("Olives", "olive"), true);
  assert.equal(has("Огурцы маринованные", "огурец"), true);
  assert.equal(has("Ogórki kiszone", "ogórek"), true);
  assert.equal(has("Помидор", "огурец"), false);
  assert.equal(has("Помидор", "помидоры огурцы"), false);
});

test("generic foods use each name's own language, so German Beeren does not find beer", () => {
  const find = q => { const m = makeMatcher(norm(q)); return genericFoods().filter(f => m(f.search, f) > 0).map(f => f.id); };
  const beer = genericFoods().find(f => f.search.includes("piwo")).id;
  assert.equal(find("Beeren").includes(beer), false);
  assert.equal(find("Biere").includes(beer), true);
  assert.ok(find("помидоры").length > 0);
  const m = makeMatcher(norm("сыра")), cheese = genericFoods().find(f => f.search.includes("gouda"));
  assert.equal(m(cheese.search, cheese), 2); // a word form ranks with matches as typed
});

test("searchFoods filters My foods by any word form and keeps the list order among equals", () => {
  const foods = [
    { id: "a", name: "Творог 5%", brand: "Простоквашино" },
    { id: "b", name: "Сыр гауда" },
    { id: "c", name: "Творожок" },
    { id: "d", name: "Skyr", barcode: "4601234567890" },
  ];
  const ids = q => searchFoods(foods, q).map(f => f.id);
  assert.deepEqual(ids(""), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("  "), ["a", "b", "c", "d"]);
  assert.ok(ids("творога").includes("a"));
  assert.deepEqual(ids("сыра"), ["b"]);
  assert.deepEqual(ids("простоквашино"), ["a"]);
  assert.deepEqual(ids("4601234567890"), ["d"]);
  assert.deepEqual(ids("нет такого"), []);
});
test("mealForHour picks the meal by the time of day", () => {
  assert.equal(mealForHour(7), "breakfast");
  assert.equal(mealForHour(10), "breakfast");
  assert.equal(mealForHour(11), "lunch");
  assert.equal(mealForHour(12), "lunch"); // 12:57 is lunch time
  assert.equal(mealForHour(15), "lunch");
  assert.equal(mealForHour(16), "dinner");
  assert.equal(mealForHour(23), "dinner");
});
test("sortFoods orders My foods by date added or by name, both ways", () => {
  const list = [{ name: "Banan", createdAt: 2 }, { name: "ąbc", createdAt: 3 }, { name: "Apple", createdAt: 1 }, { name: "cherry", createdAt: 2 }];
  const names = mode => sortFoods(list, mode, "en-GB").map(f => f.name);
  assert.deepEqual(names("new"), ["ąbc", "Banan", "cherry", "Apple"]); // same time: by name
  assert.deepEqual(names("old"), ["Apple", "Banan", "cherry", "ąbc"]);
  assert.deepEqual(names("az"), ["ąbc", "Apple", "Banan", "cherry"]);
  assert.deepEqual(names("za"), ["cherry", "Banan", "Apple", "ąbc"]);
  assert.deepEqual(names("bogus"), names("az"));
  assert.equal(list[0].name, "Banan"); // the list itself is not changed
  assert.deepEqual(sortFoods(list, "az", "pl-PL").map(f => f.name), ["Apple", "ąbc", "Banan", "cherry"]); // Polish: ą after a
  const milks = [{ name: "Milk", brand: "B", createdAt: 1 }, { name: "Milk", brand: "A", createdAt: 2 }];
  assert.deepEqual(sortFoods(milks, "az", "en-GB").map(f => f.brand), ["A", "B"]); // same name: by brand
});
