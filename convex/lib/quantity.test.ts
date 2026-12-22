import { expect, test } from "vitest";
import {
  assertQuantity,
  quantityOf,
  quantityProblem,
  usableQuantity,
} from "./quantity";

test.each([
  ["0", 0],
  [" 2.5 ", 2.5],
  [".5", 0.5],
  ["5.", 5],
  ["1000000", 1_000_000],
])("%j is a quantity", (text, qty) => {
  expect(quantityProblem(text)).toBeNull();
  expect(quantityOf(text)).toBe(qty);
  expect(() => assertQuantity(qty)).not.toThrow();
});

test.each([
  ["", /Enter a quantity/],
  ["1,000", /without commas/],
  ["2 ea", /without commas or units/],
  ["1/2", /such as 1000 or 2.5/],
  ["0x10", /numbers only/],
  ["1e999", /numbers only/],
  ["-1", /Enter 0, or/],
  ["1000001", /to 1,000,000/],
  ["0.00001", /from 0.0001/],
])("%j is refused, and counts as 0 in a total", (text, problem) => {
  expect(quantityProblem(text)).toMatch(problem);
  expect(quantityOf(text)).toBe(0);
});

test.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1e-7, 1e9])(
  "the server refuses %d",
  (qty) => {
    expect(() => assertQuantity(qty)).toThrow("Line quantity must be");
  },
);

test("a quantity that was worked out counts as 0 when no line can have it", () => {
  expect([2.5, 0.0001, 1e-7, 1e9, Number.NaN].map(usableQuantity)).toEqual([
    2.5, 0.0001, 0, 0, 0,
  ]);
});
