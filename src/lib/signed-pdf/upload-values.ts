import { type Dict, must, type PdfReader } from "./pdf-reader";

/** Where a part is drawn and how big, as the six numbers of a PDF. */
export type Place = number[];
export const START: Place = [1, 0, 0, 1, 0, 0];

/** How much bigger or smaller than the page code may draw, and how far from its
 * corner. Real documents stay well inside. */
const MOST_TIMES = 1000;
const MOST_AWAY = 20_000;
/** The shortest way that a shading may go. */
const SHORTEST = 0.001;

/** A place inside another one. The result has to be on a usual scale. */
export function placeIn(outer: Place, inner: Place): Place {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = inner;
  const [A = 0, B = 0, C = 0, D = 0, E = 0, F = 0] = outer;
  const [p, q, r, s] = [
    a * A + b * C,
    a * B + b * D,
    c * A + d * C,
    c * B + d * D,
  ];
  const [x, y] = [e * A + f * C + E, e * B + f * D + F];
  const most = Math.hypot(p, q, r, s) / Math.SQRT2;
  must(most > 0 && most <= MOST_TIMES);
  must(Math.abs(p * s - q * r) * MOST_TIMES >= most); // Not too flat either.
  must(Math.max(Math.abs(x), Math.abs(y)) <= MOST_AWAY);
  return [p, q, r, s, x, y];
}

/** Whether something here is drawn at less than half its size, in any way. */
export function isMuchSmaller([a = 0, b = 0, c = 0, d = 0]: Place): boolean {
  const both = Math.hypot(a, b, c, d) ** 2;
  const area = a * d - b * c;
  const less = (both - Math.sqrt(Math.max(0, both ** 2 - 4 * area ** 2))) / 2;
  return less < 0.249; // The square of a half, and a bit for rounded numbers.
}

const isShare = (one: number) => one >= 0 && one <= 1;

/** Whether these numbers can be a color. Each goes from 0 to 1, or is a number in a
 * list of colors, up to the last one. */
export const isColor = (values: string[], last?: number) =>
  values
    .map(Number)
    .every((one) =>
      last === undefined
        ? isShare(one)
        : Number.isInteger(one) && one >= 0 && one <= last,
    );

/** Checks the numbers of a shading and of the functions that make colors. */
export function checkNumbers(pdf: PdfReader, part: Dict) {
  const at = (key: string) => pdf.resolve(part.get(key));
  const numbers = (key: string) =>
    [at(key) ?? []].flat().map((one) => Number(pdf.resolve(one)));
  if (part.has("/FunctionType")) {
    must(["/C0", "/C1", "/Range"].every((key) => numbers(key).every(isShare)));
    must(at("/FunctionType") !== "0" || numbers("/Decode").every(isShare));
    must(at("/FunctionType") !== "2" || Number(at("/N")) > 0);
  }
  if (!part.has("/ShadingType")) return;
  // Only the two that go from one place to another: along a line, or in circles.
  must(["2", "3"].some((one) => one === at("/ShadingType")));
  must(!part.has("/Background") && !part.has("/BBox"));
  const coords = numbers("/Coords");
  if (coords.length === 0) return;
  const half = coords.length / 2; // The start, then the end.
  const way = coords.slice(half).map((to, i) => to - (coords[i] ?? 0));
  must(Math.hypot(...way) >= SHORTEST);
  if (half === 3) must(Math.min(coords[2] ?? 0, coords[5] ?? 0) >= 0);
}
