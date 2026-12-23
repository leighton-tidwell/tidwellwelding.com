import { expect, test } from "vitest";
import { linesToStore, mergeLines } from "./mergeLines";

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

test("a form from before lines had ids keeps each line's own id", () => {
  const priced = (description: string, rate: number, id?: string) => ({
    ...(id ? { id } : {}),
    description,
    rate,
  });
  const stored = [
    priced("Post", 1, "a"),
    priced("Rail", 2, "b"),
    priced("Rail", 3, "c"),
  ];
  const kept = linesToStore(
    stored,
    [priced("Rail", 3), priced("Rail", 5), priced("Gate", 9)],
    undefined,
  );
  expect(kept.slice(0, 2)).toEqual([
    priced("Rail", 3, "c"),
    priced("Rail", 5, "b"),
  ]);
  // The new line must not pass for the one that was removed.
  expect(["a", "b", "c", "seed-2", undefined]).not.toContain(kept[2]?.id);
});

test("a form without ids: of two lines that say the same, each stays in its place", () => {
  const stored: { id?: string; description: string; rate: number }[] = [
    { id: "a", description: "Rail", rate: 2 },
    { id: "b", description: "Rail", rate: 2 },
  ];
  const sent: typeof stored = [
    { description: "Rail", rate: 5 },
    { description: "Rail", rate: 2 },
  ];
  expect(linesToStore(stored, sent, undefined).map(({ id }) => id)).toEqual([
    "a",
    "b",
  ]);
});

test("a save sent before its sender could see a change to the same box is refused, then goes through", () => {
  const post = (qty: number, id = "a") => ({ id, description: "Post", qty });
  const [was, mine] = [[post(1)], [post(5)]];
  expect(() => linesToStore([post(3)], mine, was)).toThrow("save again");
  expect(() => linesToStore([], mine, was)).toThrow("save again");
  // Saved with the same number, or once theirs has been seen, nothing is lost.
  expect(linesToStore([post(5)], mine, was)).toEqual(mine);
  expect(linesToStore([post(3)], mine, [post(3)])).toEqual(mine);
  expect(linesToStore([], mine, [])).toEqual(mine);
});

test("two sent lines with one id are refused, not merged into one", () => {
  const post = { id: "a", description: "Post" };
  expect(() =>
    linesToStore([post], [post, { ...post, description: "Rail" }], [post]),
  ).toThrow("same id");
});

test("a form without ids: a part number tells lines without words apart", () => {
  const part = (partNumber: string, qty: number, id?: string) => ({
    ...(id ? { id } : {}),
    partNumber,
    description: "",
    qty,
  });
  const stored = [part("P1", 1, "a"), part("P2", 1, "b")];
  expect(linesToStore(stored, [part("P2", 4)], undefined)).toEqual([
    part("P2", 4, "b"),
  ]);
});

test("a form without ids: a line corrected in every box is the same line, if none is gone", () => {
  type Sent = { id?: string; description: string; rate: number };
  const stored: Sent[] = [
    { id: "a", description: "Pots", rate: 10 },
    { id: "b", description: "Rail", rate: 10 },
  ];
  const fixed: Sent = { description: "Posts", rate: 12 };
  const rail: Sent = { description: "Rail", rate: 10 };
  const idsFor = (sent: Sent[]) =>
    linesToStore(stored, sent, undefined).map(({ id }) => id);
  expect(idsFor([fixed, rail])).toEqual(["a", "b"]);
  // One is gone: nobody can tell which of the two this was.
  expect(["a", "b"]).not.toContain(idsFor([fixed])[0]);
});

test.each(["constructor", "__proto__"])("a line can have the id %s", (id) => {
  const post = (qty: number) => ({ id, description: "Post", qty });
  expect(() => linesToStore([post(3)], [post(5)], [post(1)])).toThrow(
    "save again",
  );
  expect(linesToStore([post(1)], [post(5)], [post(1)])).toEqual([post(5)]);
});

test("a line stored with a space at its end, or too many, can be corrected", () => {
  const stored = [{ id: "a", description: "Post ", qty: 2_000_000 }];
  const mine = [{ id: "a", description: "Post", qty: 5 }];
  expect(linesToStore(stored, mine, stored)).toEqual(mine);
});
