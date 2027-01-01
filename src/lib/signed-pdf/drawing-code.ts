import { must } from "./pdf-reader";
import { IN_TEXT, PIECE } from "./sample-band";

/** What a command takes. Each value is one sign: a name "/", a text "(", a list of
 * lengths that aren't all 0 "d", another one of texts and numbers "t", more about a part "<", and a
 * number its own digit from 0 to 3, or "+" or "-". */
const LENGTH = "[+0-3]";
const NUMBER = "[-+0-3]";
const PAINT = "f F f* B B* b b* S s n";
const TAKES: [names: string, values: string][] = [
  [`q Q BT ET T* EMC h W W* ${PAINT}`, ""],
  ["w M", LENGTH],
  ["J j", "[0-2]"],
  ["d", `d${LENGTH}`],
  ["i Tc Tw Tz TL Ts g G", NUMBER],
  ["m l Td TD", `${NUMBER}{2}`],
  ["rg RG", `${NUMBER}{3}`],
  ["v y re k K", `${NUMBER}{4}`],
  ["cm c Tm d1", `${NUMBER}{6}`],
  ["sc SC", `${NUMBER}{1,32}`],
  ["scn SCN", `${NUMBER}{1,32}|/`],
  ["ri gs Do sh cs CS MP BMC", "/"],
  ["DP BDC", "/[/<]"],
  ["Tf", `/${NUMBER}`],
  ["Tr", "[0-3]"],
  ["Tj '", "\\("],
  ['"', `${NUMBER}{2}\\(`],
  ["TJ", "[dt]"],
];
/** Where a command may be, if not both on the page and in a block of text. */
type Place = "page" | "text" | "path" | "box" | "cut";
const PLACES: [names: string, places: Place[]][] = [
  ["q Q cm Do sh BT d1", ["page"]],
  ["m re", ["page", "path", "box"]],
  ["l c v y h", ["path"]], // After a box, a new line starts with "m".
  ["W W*", ["path", "box"]],
  [PAINT, ["path", "box", "cut"]],
  ["ET Td TD Tm T* Tj TJ ' \"", ["text"]],
];
const byName = <T, R>(list: [string, T][], make: (value: T) => R) =>
  new Map(
    list.flatMap(([names, value]) =>
      names.split(" ").map((name): [string, R] => [name, make(value)]),
    ),
  );
const VALUES = byName(TAKES, (values) => new RegExp(`^(?:${values})$`));
const ALLOWED = byName(PLACES, (places) => places);
/** Where the code goes on after these. */
const NEXT = byName<Place, Place>(
  [
    ["BT", "text"],
    [`ET ${PAINT}`, "page"],
    ["m", "path"],
    ["re", "box"],
    ["W W*", "cut"],
  ],
  (place) => place,
);

/** The most values that one command may have. Long texts have some hundreds. */
const MOST_VALUES = 10_000;
const PLAIN_NUMBER = /^[-+]?(?:\d{1,6}(?:\.\d*)?|\.\d+)$/;
const BLANK_OR_COMMENT = /^[\0\t\n\f\r %]/;

function signOf(value: string): string {
  if (/^[0-3]$/.test(value)) return value;
  if (PLAIN_NUMBER.test(value)) return value.startsWith("-") ? "-" : "+";
  if (value.startsWith("/")) return "/";
  must(/^[(<]/.test(value));
  return "(";
}

/** A command, with its values as they are spelled. Those of a list are all here. */
export type Command = { name: string; values: string[] };

/**
 * The commands of drawing code, one at a time. Each has to be in the lists above, with
 * the values that it takes, in a place where it may be. Throws at anything else. The
 * code can be in several streams.
 */
export function* commandsIn(codes: Iterable<string>): Generator<Command> {
  let place: Place = "page";
  for (const code of codes) {
    let values: string[] = [];
    let signs = "";
    let list: { start: string; from: number } | undefined;
    let inner = 0;
    let text: { from: number; open: number } | undefined;
    for (let at = 0; at < code.length; ) {
      const what: RegExp = text ? IN_TEXT : PIECE;
      what.lastIndex = at;
      let word: string | undefined = what.exec(code)?.[0];
      must(word);
      must(values.length <= MOST_VALUES, "detailed");
      const start = at;
      at = what.lastIndex;
      if (text) {
        if (word === "(") text.open += 1;
        if (word === ")") text.open -= 1;
        if (text.open > 0) continue;
        word = code.slice(text.from, at);
        text = undefined;
      } else if (word === "(") {
        text = { from: start, open: 1 };
        continue;
      }
      must(!word.startsWith("%") || at < code.length); // It ends with its line.
      if (BLANK_OR_COMMENT.test(word)) continue;
      if (word === "[" || word === "<<") {
        if (list) inner += 1;
        must(!list || list.start === "<<"); // Only more about a part is nested.
        list ??= { start: word, from: values.length };
      } else if (word === "]" || word === ">>") {
        must(list);
        if (inner > 0) {
          inner -= 1;
          continue;
        }
        must(list.start === (word === "]" ? "[" : "<<"));
        const own = values.slice(list.from).map(signOf);
        const isLengths =
          own.every((sign) => /[+0-3]/.test(sign)) &&
          (own.length === 0 ||
            own.some((_, i) => Number(values.at(-1 - i)) > 0));
        must(list.start === "<<" || !own.includes("/"));
        signs += list.start === "<<" ? "<" : isLengths ? "d" : "t";
        if (list.start === "<<") values = values.slice(0, list.from);
        list = undefined;
      } else if (list) {
        const isWord = /^(?:true|false|null)$/.test(word);
        if (isWord) must(list.start === "<<");
        else values.push(word);
      } else if (/^[-+.\d/(<]/.test(word)) {
        signs += signOf(word);
        values.push(word);
      } else {
        must(word !== "BI", "picture"); // What follows isn't code.
        must(VALUES.get(word)?.test(signs));
        const places = ALLOWED.get(word) ?? ["page", "text"];
        must(places.includes(place));
        place = NEXT.get(word) ?? place;
        yield { name: word, values };
        [values, signs] = [[], ""];
      }
    }
    must(!text && !list && signs === "");
  }
  must(place === "page");
}

const ESCAPED = new Map(
  ["n\n", "r\r", "t\t", "b\b", "f\f", "((", "))", "\\\\"].map((pair) => [
    pair.charAt(0),
    pair.charAt(1),
  ]),
);

/** The codes of the letters in a text, a character a byte. */
export function lettersIn(text: string): string {
  if (text.startsWith("<")) {
    const digits = text.replace(/[^\dA-Fa-f]/g, "");
    must(digits.length % 2 === 0);
    return Buffer.from(digits, "hex").toString("latin1");
  }
  must(!text.includes("\r")); // Only "\n" ends a line in a text.
  return text.slice(1, -1).replace(/\\([0-3][0-7]{2}|[\s\S])/g, (_, what) => {
    if (what.length === 3) return String.fromCharCode(Number.parseInt(what, 8));
    const letter = ESCAPED.get(what);
    must(letter);
    return letter;
  });
}
