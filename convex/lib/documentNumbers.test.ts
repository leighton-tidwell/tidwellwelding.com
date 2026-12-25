import { expect, test } from "vitest";
import { nextNumberAfter } from "./documentNumbers";

const DEC_21 = Date.UTC(2026, 11, 21, 18);

test("each kind of record has its own prefix", () => {
  expect(nextNumberAfter("jobs", DEC_21, [])).toBe("TSWS-J-122126");
  expect(nextNumberAfter("shopQuotes", DEC_21, [])).toBe("TSWS-Q-122126");
  expect(nextNumberAfter("proposals", DEC_21, [])).toBe("TSWS-P-122126");
  expect(nextNumberAfter("invoices", DEC_21, [])).toBe("TSWS-122126");
  expect(nextNumberAfter("packingSlips", DEC_21, [])).toBe("PS-122126");
});

test("the count starts at -2 and goes one past the highest, not the total", () => {
  const next = (used: string[]) => nextNumberAfter("jobs", DEC_21, used);
  expect(next(["TSWS-J-122126"])).toBe("TSWS-J-122126-2");
  // The first two were deleted. Their numbers are on paper somewhere.
  expect(next(["TSWS-J-122126-9", "TSWS-J-122126-10"])).toBe(
    "TSWS-J-122126-11",
  );
  expect(next(["TSWS-J-122026", "TSWS-J-122126-x"])).toBe("TSWS-J-122126");
});

test("the day is the shop's, not London's", () => {
  // 11 pm on the 21st in Granbury is already the 22nd in UTC.
  expect(nextNumberAfter("invoices", Date.UTC(2026, 11, 22, 5), [])).toBe(
    "TSWS-122126",
  );
});
