import type { Command } from "./drawing-code";
import { must } from "./pdf-reader";
import type { Place } from "./upload-values";

export type Point = [x: number, y: number];
type Shape = { points: Point[]; isClosed: boolean; boxThick?: number };

/** Least thickness in page points, measured across the longer side of a box
 * or across the longest way of any other shape. */
const THINNEST = 0.15;
/** The shortest line. */
const SHORTEST = 0.001;
/** How far a curve may turn back, as a part of its size. Real ones turn by a right
 * angle at most, and this is for their rounded numbers. */
const MOST_BACK = 0.02;

const way = ([x, y]: Point, [toX, toY]: Point): Point => [toX - x, toY - y];
const inWay = ([a, b]: Point, [c, d]: Point) => a * c + b * d;
const across = ([a, b]: Point, [c, d]: Point) => Math.abs(a * d - b * c);

/** How long a shape is, from where it starts to its farthest point, and how thick. */
export function sizeOf(points: Point[]) {
  const [start = [0, 0]] = points;
  const ways = points.map((point) => way(start, point));
  let far: Point = [0, 0];
  for (const to of ways) if (inWay(to, to) > inWay(far, far)) far = to;
  const length = Math.hypot(...far);
  const most = ways.reduce((so, to) => Math.max(so, across(far, to)), 0);
  return { length, thick: length > 0 ? most / length : 0 };
}

/** The shapes of drawing code, from one that is painted to the next. */
export class DrawnShapes {
  private shapes: Shape[] = [];
  private hasTurn = false;
  private isCut = false;

  /** Takes a command in. Throws at a painted shape that programs could draw in
   * different ways: one without a size, or a line along a curve that turns back. */
  add({ name, values }: Command, [a = 0, b = 0, c = 0, d = 0]: Place) {
    const numbers = values.map(Number);
    const points: Point[] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const [x = 0, y = 0] = numbers.slice(i);
      points.push([x * a + y * c, x * b + y * d]);
    }
    const [first = [0, 0], size = [0, 0]] = points;
    const now = this.shapes.at(-1);
    if (name === "m") this.shapes.push({ points, isClosed: false });
    if (name === "re") {
      const [wide = 0, high = 0] = numbers.slice(2);
      const x: Point = [wide * a, wide * b];
      const y: Point = [high * c, high * d];
      const up: Point = [first[0] + y[0], first[1] + y[1]];
      const right: Point = [first[0] + x[0], first[1] + x[1]];
      const last: Point = [first[0] + size[0], first[1] + size[1]];
      const longer = Math.max(Math.hypot(...x), Math.hypot(...y));
      const boxThick = longer > 0 ? across(x, y) / longer : 0;
      this.shapes.push({
        points: [first, right, last, up],
        isClosed: true,
        boxThick,
      });
    }
    if (/^[lcvy]$/.test(name) && now) {
      const from = now.points.at(-1) ?? first;
      if (name !== "l") this.turn(from, points);
      // After a closed shape, a new one starts where that one did.
      if (!now.isClosed) now.points.push(...points);
      else {
        const start = now.points.slice(0, 1);
        this.shapes.push({ points: [...start, ...points], isClosed: false });
      }
    }
    if (name === "h" && now) now.isClosed = true;
    if (/^W/.test(name)) this.isCut = true;
    if (/^[fFBbSsn]\*?$/.test(name)) this.end(name);
  }

  private turn(start: Point, points: Point[]) {
    const all = [start, ...points];
    const ways = all.slice(1).map((to, i) => way(all[i] ?? to, to));
    const most = Math.max(...ways.map((to) => inWay(to, to)));
    const isBack = ways.some((to, i) =>
      ways.slice(i + 1).some((next) => inWay(to, next) < -MOST_BACK * most),
    );
    this.hasTurn ||= isBack;
  }

  private end(name: string) {
    const isFilled = /^[fFBb]/.test(name) || this.isCut;
    const hasLine = /^[BbSs]/.test(name);
    must(!hasLine || !this.hasTurn);
    for (const { points, isClosed, boxThick } of this.shapes) {
      if (!isFilled && !hasLine) break;
      const isWhole = isFilled || isClosed || /^[bs]/.test(name);
      if (points.length === 1 && !isClosed) continue; // Nothing starts there.
      const { length, thick } = sizeOf(points);
      must(length >= SHORTEST && (!isWhole || (boxThick ?? thick) >= THINNEST));
    }
    [this.shapes, this.hasTurn, this.isCut] = [[], false, false];
  }
}
