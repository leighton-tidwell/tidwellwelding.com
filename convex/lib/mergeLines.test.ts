import { expect, test } from "vitest";
import { mergeLines } from "./mergeLines";

const line = (id: string, text = id, qty = 1) => ({ id, text, qty });
const ids = (lines: { id: string }[]) => lines.map(({ id }) => id).join(" ");

test("two people changing one line each keep their own box of it", () => {
  const was = [line("a", "Weld", 1)];
  expect(
    mergeLines(was, [line("a", "Weld", 5)], [line("a", "Weld and grind", 1)]),
  ).toEqual([line("a", "Weld and grind", 5)]);
});

test("a line that one of them removed goes, unless the other changed it", () => {
  const was = [line("a"), line("b"), line("c")];
  const removedB = [line("a"), line("c")];
  expect(ids(mergeLines(was, removedB, was))).toBe("a c");
  expect(ids(mergeLines(was, was, removedB))).toBe("a c");
  const changedB = [line("a"), line("b", "Grind"), line("c")];
  expect(mergeLines(was, changedB, removedB)).toEqual(changedB);
});

test("lines that both of them added are all kept, next to where they were added", () => {
  const was = [line("a"), line("b")];
  const mine = [line("top"), line("a"), line("mid"), line("mid2"), line("b")];
  const theirs = [line("a"), line("b"), line("end")];
  expect(ids(mergeLines(was, mine, theirs))).toBe("top a mid mid2 b end");
  expect(ids(mergeLines([], [line("x")], [line("y")]))).toBe("y x");
});
