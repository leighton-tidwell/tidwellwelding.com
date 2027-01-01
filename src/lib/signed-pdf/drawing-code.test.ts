import { describe, expect, test } from "vitest";
import { commandsIn, lettersIn } from "./drawing-code";
import { UnreadablePdf } from "./pdf-reader";

const namesIn = (...codes: string[]) =>
  [...commandsIn(codes)].map(({ name }) => name).join(" ");
const inText = (code: string) => `BT ${code} ET`;

describe("drawing code", () => {
  test("is read one command at a time, with its values", () => {
    const code =
      "q 1 0 0 1 -5 .5 cm\n/F 12 Tf % Q\nBT [(a\\)) -20 <62>] TJ ET Q";
    expect([...commandsIn([code])]).toEqual([
      { name: "q", values: [] },
      { name: "cm", values: ["1", "0", "0", "1", "-5", ".5"] },
      { name: "Tf", values: ["/F", "12"] },
      { name: "BT", values: [] },
      { name: "TJ", values: ["(a\\))", "-20", "<62>"] },
      { name: "ET", values: [] },
      { name: "Q", values: [] },
    ]);
  });

  test.each<[string, ...string[]]>([
    ["goes on in the next stream", "0 0 m", "9 9 l S"],
    ["cuts before it paints", "0 0 9 9 re W n"],
    ["names a part of the text", "/P <</MCID 0/A [1 <<>>]>> BDC EMC"],
    ["has lines of dashes", "[3 2] 0 d [] 0 d"],
    ["has a comment on a line of its own", "q % a\n", "Q % b\r"],
    ["has a color of its own", "/S cs .1 .2 scn /P scn"],
    ["draws a line after a box", "0 0 9 9 re 0 0 m 9 9 l S"],
  ])("that %s is fine", (_, ...codes) => {
    expect(() => namesIn(...codes)).not.toThrow();
  });

  test.each<[string, ...string[]]>([
    // Values.
    ["a number that runs into another", "2-500 0 m 9 9 l S"],
    ["a number with two signs", "--5 0 m 9 9 l S"],
    ["a number with a power", "1e3 0 m 9 9 l S"],
    ["a number that is too long", "1234567 0 m 9 9 l S"],
    ["too few values", "0 m 9 9 l S"],
    ["too many values", "1 0 0 m 9 9 l S"],
    ["a name for a number", "/A 0 m 9 9 l S"],
    ["a value without a command", "0 0 m 9 9 l S 5"],
    ["values in one stream and the command in the next", "0 0", "m 9 9 l S"],
    ["a way of writing that doesn't exist", "8 Tr"],
    ["a line less wide than nothing", "-1 w"],
    ["dashes that are all nothing", "[0 0] 0 d"],
    ["a list in a list", inText("[[(a)]] TJ")],
    ["a name in a list of texts", inText("[/A] TJ")],
    // Commands.
    ["a command that doesn't exist", "0 0 m 9 9 l S xyz"],
    ["a command in capitals", "0 0 M 9 9 l S"],
    ["a mark for other commands", "BX EX"],
    // Places.
    ["text outside its block", "(a) Tj"],
    ["a block in a block", "BT BT ET ET"],
    ["a block that stays open", "BT (a) Tj"],
    ["lines that are never painted", "0 0 m 9 9 l"],
    ["a line without a start", "9 9 l S"],
    ["a line that goes on from a box", "0 0 9 9 re 5 5 l f"],
    ["a box that is closed again", "0 0 9 9 re h f"],
    ["lines in a block of text", inText("0 0 9 9 re f")],
    ["a new color between two lines", "0 0 m 1 g 9 9 l S"],
    ["a cut that nothing ends", "0 0 9 9 re W 0 0 m 9 9 l S"],
    ["a state kept in a block of text", inText("q Q")],
    // Pieces.
    ["a comment without an end of its line", "q % a", "Q"],
    ["a text that never ends", inText("(a Tj")],
    ["a list that never ends", inText("[(a) TJ")],
    ["a list that only ends", inText("(a)] TJ")],
    ["a word in a list of texts", inText("[true (a)] TJ")],
    ["an unknown word in a list", "/P <</A xyz>> BDC EMC"],
    ["a bracket of another language", "{ 0 0 m 9 9 l S"],
    ["a list that ends as another", inText("[(a)>> TJ")],
  ])("with %s is refused", (_, ...codes) => {
    expect(() => namesIn(...codes)).toThrow(UnreadablePdf);
  });

  test("with very many values for one command is too detailed", () => {
    const withTexts = (count: number) =>
      namesIn(inText(`[${"(a)".repeat(count)}] TJ`));
    expect(withTexts(9000)).toBe("BT TJ ET");
    expect(() => withTexts(11_000)).toThrow(
      expect.objectContaining({ problem: "detailed" }),
    );
  });

  test("gives the letters of a text", () => {
    expect(lettersIn("(a\\(b\\)\\\\\\101\\n)")).toBe("a(b)\\A\n");
    expect(lettersIn("<61 6 2>")).toBe("ab");
  });

  test.each([
    ["half a letter", "<616>"],
    ["an end of a line that not all read the same", "(a\rb)"],
    ["a short number for a letter", "(\\7)"],
    ["a sign before a plain letter", "(\\q)"],
  ])("with %s in a text is refused", (_, text) => {
    expect(() => lettersIn(text)).toThrow(UnreadablePdf);
  });
});
