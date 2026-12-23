import { describe, expect, test } from "vitest";
import {
  type LineUnit,
  formatMoney as serverFormatMoney,
  formatRate as serverFormatRate,
  parseMoneyToCents as serverParse,
} from "../../convex/invoiceMath";
import {
  formatMoney as clientFormatMoney,
  formatRate as clientFormatRate,
  parseMoneyToCents as clientParse,
} from "./invoice-format";

/**
 * The browser cannot import from convex/, so the formatting helpers are
 * duplicated in src/lib/invoice-format.ts. Duplication drifts unless something
 * holds it still: these tests fail the moment the two copies disagree, which is
 * the only reason the duplication is acceptable.
 */
const MONEY_CASES = [
  0, 1, 50, 999, 1000, 3815, 262_50, 528_000, 993_248, -5000, -1,
];
const UNITS: LineUnit[] = ["hr", "ea", "ft", "lb", "lot"];
const PARSE_CASES = [
  "90071992547409.91",
  "90071992547409.93",
  "9".repeat(400),
  "175",
  "165.00",
  "$1,987.35",
  "  38.15 ",
  "10.005",
  "0",
  "",
  "abc",
  "1.2.3",
  ".",
  "-",
];

describe("client and server formatters agree", () => {
  test("formatMoney matches for every representative amount", () => {
    for (const cents of MONEY_CASES) {
      expect(clientFormatMoney(cents), `cents=${cents}`).toBe(
        serverFormatMoney(cents),
      );
    }
  });

  test("formatRate matches for every unit", () => {
    for (const unit of UNITS) {
      for (const cents of [16500, 264500, 3815, 1250, 275]) {
        expect(clientFormatRate(cents, unit), `${cents}/${unit}`).toBe(
          serverFormatRate(cents, unit),
        );
      }
    }
  });

  test("parseMoneyToCents matches, including the junk cases", () => {
    for (const input of PARSE_CASES) {
      expect(clientParse(input), `input=${JSON.stringify(input)}`).toBe(
        serverParse(input),
      );
    }
  });
});
