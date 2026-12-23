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
  "",
  "1,000",
  "2 ea",
  "1/2",
  "0x10",
  "1e999",
  "-1",
  "1000001",
  "0.00001",
])("%j is refused, and counts as 0 in a total", (text) => {
  // One text for all, so it doesn't change with every key.
  expect(quantityProblem(text)).toBe(
    "Enter 0, or a number from 0.0001 to 1,000,000 without commas or units.",
  );
  expect(quantityOf(text)).toBe(0);
});

test.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1e-7, 1e9])(
  "the server refuses %d",
  (qty) => {
    expect(() => assertQuantity(qty)).toThrow("Line quantity must be");
  },
);

test("a quantity that was worked out counts as 0 when no line can have it", () => {
  expect(
    [2.5, 3.3000000000000003, 0.0001, 1e-7, 1e9, Number.NaN].map(
      usableQuantity,
    ),
  ).toEqual([2.5, 3.3, 0.0001, 0, 0, 0]);
});
