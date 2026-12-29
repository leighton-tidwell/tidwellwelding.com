import { describe, expect, it } from "vitest";
import { isDrawnOneWay } from "./drawn-values";

const TINT = "dict/FunctionType2";
const SHADE = "stream/ShadingType4";

// Keys, then what each may be, then what it may not be.
const KINDS: [string, string, string][] = [
  ["ca CA", "0 | 1 | 0.5 | .5 | 1.0", "2 | 1.5 | -1 | () | [ 1 ]"],
  [
    "BM",
    "/Normal | /Compatible | /Multiply | /Screen | /Overlay | /Darken | /Lighten | /ColorDodge | /ColorBurn | /HardLight | /SoftLight | /Difference | /Exclusion | /Hue | /Saturation | /Color | /Luminosity",
    "/Sample | [ /Normal ] | () | 1 | [ ] | [ () ]",
  ],
  ["SMask", "/None | dict | stream", "/Sample | () | 1"],
  ["Mask", "stream | [ 0 10 ]", "dict | /None | [ 0 /X ] | [ ]"],
  ["ImageMask Interpolate AIS TK SA", "true | false", "1 | /true | ()"],
  ["OP op AntiAlias EncodedByteAlign", "true | false", "1 | /true | ()"],
  ["EndOfLine EndOfBlock BlackIs1", "true | false", "1 | ()"],
  ["I K", "true | false | -1 | 0", "() | /true | 0.5"],
  ["Extend", "[ true false ]", "true | [ true ] | [ 1 0 ]"],
  ["LW ML FL SM TI", "1 | 0.5 | -.5 | +1.", "() | /1 | [ 1 ] | 1e3"],
  ["LC LJ", "0 | 2", "3 | 1.0 | ()"],
  ["OPM", "0 | 1", "2 | true"],
  ["RI Intent", "/Sample", "() | 1"],
  ["TR TR2", "/Identity", `() | 1 | ${TINT} | [ /Identity ]`],
  ["TR", "/Identity", "/Default | /Sample"],
  ["TR2", "/Identity | /Default", "/Sample"],
  [
    "BG BG2 UCR UCR2",
    `/Default | ${TINT}`,
    `() | 1 | dict | stream | [ ${TINT} ] | dict/FunctionType4`,
  ],
  ["HT", "/Default | dict | stream", "() | 1 | [ dict ]"],
  ["Width Height Columns", "1 | 200", "0 | -1 | 1.5 | ()"],
  ["BitsPerCoordinate BitsPerSample", "1 | 16", "0 | 3 | 8.0 | ()"],
  ["BitsPerSample", "8 | 16", "12 | 24"],
  ["BitsPerComponent", "1 | 12 | 16", "0 | 3 | 24 | 32 | 8.0 | ()"],
  ["BitsPerFlag", "2 | 4 | 8", "1 | 16 | ()"],
  [
    "Rows Colors EarlyChange ColorTransform SMaskInData Order",
    "0 | 3",
    "-1 | 1.5 | true",
  ],
  ["ColorSpace CS Alternate", "/DeviceRGB", "() | 1 | [ ] | [ () ] | dict"],
  ["Alternate", "/DeviceGray | /DeviceCMYK", "/Pattern | [ /DeviceGray ]"],
  [
    "Decode Domain Encode Bounds Range C0 C1 BC Background Widths Matte",
    "[ 0 1.5 ] | [ ]",
    "0 | [ () ] | [ 0 /X ] | [ [ 0 ] ]",
  ],
  ["Coords", "[ 0 0 9 9 ] | [ 0 0 1 9 9 2 ]", "[ 0 0 9 ] | [ 0 0 9 9 9 ]"],
  ["BBox FontBBox", "[ 0 0 9 9 ]", "[ 0 0 9 ] | [ 0 0 9 () ] | dict"],
  [
    "Matrix",
    "[ 1 0 0 1 0 0 ]",
    "[ 1 0 0 0 1 0 0 0 1 ] | [ 1 0 0 1 0 ] | [ 1 0 0 1 0 /X ]",
  ],
  ["FontMatrix", "[ 0.001 0 0 0.001 0 0 ]", "[ 1 0 0 1 ] | 1"],
  ["Size", "[ 2 ] | [ 2 4 ]", "2 | [ ] | [ 2.5 ]"],
  ["XStep YStep", "10 | -10 | 0.5", "0 | 0.0 | ()"],
  ["FormType", "1", "2 | ()"],
  ["PaintType", "1 | 2", "0 | 3 | ()"],
  ["TilingType", "1 | 3", "0 | 4 | ()"],
  [
    "Function",
    `${TINT} | stream/FunctionType0 | [ ${TINT} ]`,
    "dict | dict/FunctionType0 | stream/FunctionType1 | stream/FunctionType4 | /Identity | [ ]",
  ],
  ["Functions", `[ ${TINT} ${TINT} ]`, `${TINT} | [ dict ] | [ ]`],
  ["N", "1 | 0.5", "() | [ 1 ]"],
  [
    "Pattern",
    "dict/PatternType2 | stream/PatternType1",
    "dict | stream | dict/PatternType1 | stream/PatternType2 | /Sample",
  ],
  [
    "Shading",
    `${SHADE} | dict/ShadingType3`,
    "dict | stream | dict/ShadingType4 | stream/ShadingType8 | /Sample",
  ],
  ["VerticesPerRow", "2 | 10", "1 | 0 | ()"],
  ["Group", "dict", "stream | () | /Sample"],
  ["Encoding", "/Sample | dict | stream", "() | 1 | [ /Sample ]"],
  ["BaseEncoding BaseFont FontName", "/Sample", "() | 1 | dict"],
  [
    "Differences",
    "[ ] | [ 65 /A /B 97 /a ]",
    "[ /A 65 ] | [ 65 () ] | /A | [ 6.5 /A ]",
  ],
  [
    "CharProcs FontDescriptor CIDSystemInfo Resources",
    "dict",
    "stream | () | /Sample",
  ],
  ["DescendantFonts", "[ dict ]", "dict | [ ] | [ dict dict ]"],
  ["ToUnicode CIDToGIDMap", "/Identity | stream", "dict | ()"],
  ["FontFile FontFile2 FontFile3 CIDSet", "stream", "dict | /Sample"],
  ["Ordering Registry", "()", "/Sample | 1"],
  [
    "Flags FirstChar LastChar Supplement Length1 Length2 Length3",
    "0 | 32",
    "-1 | 1.5 | ()",
  ],
  [
    "DW Ascent Descent CapHeight XHeight StemV StemH ItalicAngle",
    "-12.5 | 700",
    "() | /X | [ 1 ]",
  ],
  ["MissingWidth AvgWidth MaxWidth Leading FontWeight", "400", "() | [ 1 ]"],
  ["W W2", "[ ] | [ 1 [ 500 600 ] 7 9 500 ]", "[ () ] | [ 1 [ /X ] ] | 1"],
  ["DW2", "[ 880 -1000 ]", "[ 880 ] | 880"],
];

// What says the kind, then everything that has to be there with it.
const NEEDED: [string, string, string][] = [
  ["/Subtype", "/Image", "/Width 1 | /Height 1"],
  ["/Subtype", "/Type0", "/Encoding /Sample | /DescendantFonts [ dict ]"],
  [
    "/Subtype",
    "/Type3",
    "/FontMatrix [ 1 0 0 1 0 0 ] | /CharProcs dict | /Encoding dict | /FirstChar 0 | /LastChar 0 | /Widths [ 1 ]",
  ],
  [
    "/PatternType",
    "1",
    "/PaintType 1 | /TilingType 1 | /BBox [ 0 0 1 1 ] | /XStep 1 | /YStep 1 | /Resources dict",
  ],
  ["/PatternType", "2", `/Shading ${SHADE}`],
  ["/ShadingType", "1", `/ColorSpace /DeviceRGB | /Function ${TINT}`],
  ...["0 0 1 1", "0 0 1 1 1 2"].map((at, i): [string, string, string] => [
    "/ShadingType",
    String(i + 2),
    `/ColorSpace /DeviceRGB | /Coords [ ${at} ] | /Function ${TINT}`,
  ]),
  ...["4", "5", "6", "7"].map((type): [string, string, string] => [
    "/ShadingType",
    type,
    `/ColorSpace /DeviceRGB | /BitsPerCoordinate 24 | /BitsPerComponent 8 | /Decode [ 0 1 ] | ${type === "5" ? "/VerticesPerRow 2" : "/BitsPerFlag 8"}`,
  ]),
  [
    "/FunctionType",
    "0",
    "/Domain [ 0 1 ] | /Range [ 0 1 ] | /Size [ 2 ] | /BitsPerSample 8",
  ],
  ["/FunctionType", "2", "/Domain [ 0 1 ] | /N 1"],
  [
    "/FunctionType",
    "3",
    `/Domain [ 0 1 ] | /Functions [ ${TINT} ] | /Bounds [ ] | /Encode [ 0 1 ]`,
  ],
];

// What says the kind, then a key, what it may be there, and what it may not be.
const NARROWER: [string, string, string, string][] = [
  ["/Subtype /Image", "/BitsPerComponent", "1 | 2 | 4 | 8 | 16", "12"],
  ["/ImageMask true", "/BitsPerComponent", "1", "2 | 8"],
  ["/PatternType 1", "/Matrix", "[ 1 0 0 1 0 0 ]", "[ 1 0 0 0 1 0 0 0 1 ]"],
  ["/PatternType 2", "/Matrix", "[ 1 0 0 1 0 0 ]", "[ 1 0 0 0 1 0 0 0 1 ]"],
  ["/ShadingType 1", "/Matrix", "[ 1 0 0 1 0 0 ]", "[ 1 0 0 0 1 0 0 0 1 ]"],
  ["/ShadingType 1", "/Domain", "[ 0 1 0 1 ]", "[ 0 1 ] | [ ]"],
  ["/ShadingType 2", "/Domain", "[ 0 1 ]", "[ 0 1 0 1 ] | [ 0 ]"],
  ["/ShadingType 3", "/Domain", "[ 0 1 ]", "[ 0 1 0 1 ] | [ 0 ]"],
  ["/ShadingType 2", "/Coords", "[ 0 0 9 9 ]", "[ 0 0 1 9 9 2 ]"],
  ["/ShadingType 3", "/Coords", "[ 0 0 1 9 9 2 ]", "[ 0 0 9 9 ]"],
  ["/FunctionType 2", "/Domain", "[ 0 1 ]", "[ 0 1 0 1 ] | [ ]"],
  ["/FunctionType 3", "/Domain", "[ 0 1 ]", "[ 0 1 0 1 ] | [ ]"],
];

const split = (values: string) => values.split(" | ");
const drawn = (values: [string, string][]) => {
  const all = new Map(values);
  return isDrawnOneWay([...all.keys()], (key) => all.get(key) ?? "");
};

describe("isDrawnOneWay", () => {
  it.each(KINDS)("takes only values of its kind for %s", (names, good, bad) => {
    for (const name of names.split(" ")) {
      const taken = (value: string) => drawn([[`/${name}`, value]]);
      expect(split(good).filter(taken)).toEqual(split(good));
      expect(split(bad).filter(taken)).toEqual([]);
    }
  });

  it("takes no font among the settings", () => {
    expect(drawn([["/LW", "9"]])).toBe(true);
    expect(drawn([["/Font", "[ dict 9 ]"]])).toBe(false);
    expect(drawn([["/Font", "dict"]])).toBe(false);
  });

  it("takes 32 bits for a corner, but not for a number in a table", () => {
    expect(drawn([["/BitsPerCoordinate", "32"]])).toBe(true);
    expect(drawn([["/BitsPerSample", "32"]])).toBe(false);
  });

  it("takes a list as a color, but not next to a profile", () => {
    const profiled = "[ /ICCBased stream ]";
    expect(drawn([["/ColorSpace", profiled]])).toBe(true);
    expect(drawn([["/CS", profiled]])).toBe(true);
    expect(drawn([["/Alternate", profiled]])).toBe(false);
  });

  it.each(NEEDED)("asks for all that %s %s needs", (key, value, needed) => {
    const all = split(needed).map((one): [string, string] => {
      const [name = "", ...rest] = one.split(" ");
      return [name, rest.join(" ")];
    });
    expect(drawn([[key, value], ...all])).toBe(true);
    for (const [left] of all) {
      const others = all.filter(([name]) => name !== left);
      expect(drawn([[key, value], ...others]), left).toBe(false);
    }
  });

  it.each(NARROWER)(
    "with %s, takes a %s of %s only",
    (kind, key, good, bad) => {
      const [name = "", value = ""] = kind.split(" ");
      const needed = NEEDED.find(([a, b]) => a === name && b === value)?.[2];
      const others = (needed ? split(needed) : []).map((one) => {
        const [other = "", ...rest] = one.split(" ");
        return [other, rest.join(" ")] satisfies [string, string];
      });
      const taken = (how: string) =>
        drawn([[name, value], ...others, [key, how]]);
      expect(split(good).filter(taken)).toEqual(split(good));
      expect(split(bad).filter(taken)).toEqual([]);
      // Without its kind, each is fine.
      expect(drawn([[key, split(good)[0] ?? ""]])).toBe(true);
    },
  );

  // The last one is a kind that is known, whose settings are used here.
  it.each([
    ["/PatternType", "3", "2"],
    ["/ShadingType", "8", "2"],
    ["/FunctionType", "1", "2"],
    ["/FunctionType", "4", "0"],
  ])("knows no %s %s", (key, value, like) => {
    const known = NEEDED.filter(([a, b]) => a === key && b === like);
    const all = known.flatMap(([, , needed]) => split(needed));
    const others = all.map((one): [string, string] => {
      const [name = "", ...rest] = one.split(" ");
      return [name, rest.join(" ")];
    });
    expect(drawn([...others, [key, value]])).toBe(false);
    expect(drawn([...others, [key, like]])).toBe(true);
  });

  // Each part of a list fits in one way only.
  it.each([
    ["Widths", `${"11 ".repeat(26)}/A`],
    ["Widths", `${"1.5 ".repeat(26)}/A`],
    ["W", `${"11 [ 11 1.5 ] ".repeat(26)}()`],
    ["Differences", `${"11 /A ".repeat(26)}()`],
    ["TR", `${`/A ${TINT} `.repeat(26)}()`],
  ])("soon refuses a long list for %s: %s", (name, parts) => {
    expect(drawn([[`/${name}`, `[ ${parts} ]`]])).toBe(false);
  });

  it("leaves a key alone that it doesn't know", () => {
    expect(drawn([["/Sample", "()"]])).toBe(true);
  });
});
