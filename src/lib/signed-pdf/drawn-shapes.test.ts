import { describe, expect, test } from "vitest";
import { commandsIn } from "./drawing-code";
import { DrawnShapes } from "./drawn-shapes";
import { UnreadablePdf } from "./pdf-reader";
import { type Place, START } from "./upload-values";

const draw = (code: string, place: Place = START) => {
  const shapes = new DrawnShapes();
  for (const command of commandsIn([code])) shapes.add(command, place);
};

describe("the shapes of drawing code", () => {
  test.each([
    ["a line", "0 0 m 9 0 l S"],
    ["a line without a width", "0 w 0 0 m 9 0 l S"],
    ["a line of dashes", "[3]0 d 0 0 m 9 0 l S"],
    ["a line with a corner", "0 0 m 9 0 l 9 9 l S"],
    ["a line that ends where it starts", "0 0 m 9 0 l 9 9 l 0 0 l S"],
    ["a box", "0 0 9 9 re B"],
    ["a box to the left and down", "9 9 -9 -9 re f"],
    ["a thin box", "0 0 99 .2 re f"],
    ["the corner of a thin table line", "0 0 .24 .24 re f"],
    ["a quarter of a circle", "0 0 m 5 0 9 4 9 9 c S"],
    ["a round corner", "0 0 m 9 0 9 9 v S"],
    ["a curve that ends in a corner", "0 0 m 9 0 9 9 y S"],
    ["a filled curve that turns back", "0 0 m 9 9 0 9 9 0 c f"],
    ["a cutout", "0 0 9 9 re W n"],
    ["a start that nothing follows", "0 0 m 0 0 9 9 re f"],
    ["a flat shape that isn't painted", "0 0 m 9 0 l n"],
    ["a new line from a closed shape", "0 0 m 9 0 l 9 9 l h 5 5 l S"],
    ["a shape after one that isn't painted", "0 0 m 9 0 l n 0 0 9 9 re f"],
  ])("can be %s", (_, code) => {
    expect(() => draw(code)).not.toThrow();
  });

  test.each([
    ["a filled line", "0 0 m 9 0 l f"],
    ["a filled line there and back", "0 0 m 9 9 l 3 3 l f*"],
    ["a closed line", "0 0 m 9 0 l h S"],
    ["a line that is closed as it is drawn", "0 0 m 9 0 l s"],
    ["a box without a height", "0 0 9 0 re S"],
    ["a box that is too thin", "0 0 99 .1 re f"],
    ["a cutout that is too thin", "0 0 99 .1 re W n"],
    ["a flat cutout by the other rule", "0 0 m 9 0 l W* n"],
    ["a line without a length", "5 5 m 5 5 l S"],
    ["a closed point", "5 5 m h S"],
    ["a line along a curve that turns back", "0 0 m 9 9 0 9 9 0 c S"],
    ["a line along a sharp corner", "0 0 m 9 0 1 1 v S"],
    ["a flat shape after a good one", "0 0 9 9 re 20 0 m 30 0 l f"],
    ["a flat shape before a good one", "20 0 m 30 0 l 0 0 9 9 re f"],
  ])("can't be %s", (_, code) => {
    expect(() => draw(code)).toThrow(UnreadablePdf);
  });

  test("measure a box across its longer side on the page", () => {
    expect(() => draw("0 0 .1 50 re f")).toThrow(UnreadablePdf);
    expect(() => draw("0 0 50 .1 re f")).toThrow(UnreadablePdf);

    const corner = (scale: number) =>
      draw("0 0 .24 .24 re f", [scale, 0, 0, scale, 0, 0]);
    expect(() => corner(0.85)).not.toThrow();
    expect(() => corner(0.65)).not.toThrow();
    expect(() => corner(0.6)).toThrow(UnreadablePdf);
  });

  test("have the size that they get on the page", () => {
    expect(() => draw("0 0 0 0 re f")).toThrow(UnreadablePdf);
    expect(() => draw("0 0 0 9 re f")).toThrow(UnreadablePdf);
    const thin = "0 0 99 1 re f";
    expect(() => draw(thin, [0.5, 0, 0, 0.5, 9, 9])).not.toThrow();
    expect(() => draw(thin, [0, 1, -1, 0, 0, 0])).not.toThrow();
    expect(() => draw(thin, [0, 1, -0.14, 0, 0, 0])).toThrow(UnreadablePdf);
    expect(() => draw(thin, [1, 0, 1, 0.14, 0, 0])).toThrow(UnreadablePdf);
    expect(() => draw(thin, [0.1, 0, 0, 0.1, 0, 0])).toThrow(UnreadablePdf);
    expect(() => draw(thin, [1, 0, 0, 0.1, 0, 0])).toThrow(UnreadablePdf);
  });
});
