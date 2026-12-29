// What a value may look like, once it is described: a number, a name, true and
// false as they are spelled, a text as (), a dictionary as dict and a stream as
// stream, each with its type if it has one, a list with a blank after each part.
// Each fits in one way only, so a long list is checked quickly.
const N = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const NAME = "/[^ ]+";
const FUNCTION = "(?:dict/FunctionType[23]|stream/FunctionType[0234])";
const list = (part: string, count = "+") => `\\[ (?:${part} )${count}\\]`;
const either = (...ways: string[]) => `(?:${ways.join("|")})`;

/** Keys that decide how something is drawn, and all that each may be. */
const KINDS: Record<string, string> = {
  // How things are painted.
  "ca CA": "(?:0|1|0?\\.\\d+|1\\.0*)",
  BM: either(NAME, list(NAME)),
  SMask: "(?:/None|dict|stream)",
  Mask: either("stream", list("\\d+")),
  "ImageMask Interpolate AIS TK SA OP op AntiAlias EncodedByteAlign": either(
    "true",
    "false",
  ),
  "EndOfLine EndOfBlock BlackIs1": "(?:true|false)",
  "I K": "(?:true|false|-?\\d+)",
  Extend: list("(?:true|false)", "{2}"),
  "LW ML FL SM TI": N,
  "LC LJ": "[0-2]",
  OPM: "[01]",
  "RI Intent": NAME,
  "TR TR2 BG BG2 UCR UCR2": either(
    NAME,
    FUNCTION,
    list(either(NAME, FUNCTION)),
  ),
  HT: either(NAME, "dict", "stream"),
  Font: "(?!)", // Fonts are for text, not for settings: this fits nothing.
  // Pictures, forms, patterns, shadings and functions.
  "Width Height Columns": "[1-9]\\d*",
  "BitsPerCoordinate BitsPerSample": "(?:1|2|4|8|12|16|24|32)",
  BitsPerComponent: "(?:1|2|4|8|12|16)",
  BitsPerFlag: "[248]",
  "Rows Colors EarlyChange ColorTransform SMaskInData Order": "\\d+",
  "ColorSpace CS Alternate": either(NAME, "\\[ /.*\\]"),
  "Decode Domain Encode Bounds Range C0 C1 BC Background Widths Matte": list(
    N,
    "*",
  ),
  Coords: either(list(N, "{4}"), list(N, "{6}")),
  "BBox FontBBox": list(N, "{4}"),
  Matrix: either(list(N, "{6}"), list(N, "{9}")),
  FontMatrix: list(N, "{6}"),
  "WhitePoint BlackPoint": list(N, "{3}"),
  Gamma: either(N, list(N, "{3}")),
  Size: list("\\d+"),
  "XStep YStep": `(?=.*[1-9])${N}`,
  FormType: "1",
  "PatternType PaintType": "[12]",
  TilingType: "[1-3]",
  ShadingType: "[1-7]",
  FunctionType: "[0234]",
  Function: either(FUNCTION, list(FUNCTION)),
  Functions: list(FUNCTION),
  N,
  Pattern: "(?:dict/PatternType2|stream/PatternType1)",
  Shading: "(?:dict/ShadingType[1-3]|stream/ShadingType[1-7])",
  VerticesPerRow: "(?:[2-9]|[1-9]\\d+)",
  Group: "dict",
  // Fonts.
  Encoding: either(NAME, "dict", "stream"),
  "BaseEncoding BaseFont FontName": NAME,
  Differences: `\\[ (?:\\d+ (?:${NAME} )*)*\\]`,
  "CharProcs FontDescriptor CIDSystemInfo Resources": "dict",
  DescendantFonts: "\\[ dict \\]",
  "ToUnicode CIDToGIDMap": either(NAME, "stream"),
  "FontFile FontFile2 FontFile3 CIDSet": "stream",
  "Ordering Registry": "\\(\\)",
  "Flags FirstChar LastChar Supplement Length1 Length2 Length3": "\\d+",
  "DW Ascent Descent CapHeight XHeight StemV StemH ItalicAngle": N,
  "MissingWidth AvgWidth MaxWidth Leading FontWeight": N,
  "W W2": list(either(N, list(N, "*")), "*"),
  DW2: list(N, "{2}"),
};

const PATTERNS = new Map<string, RegExp>(
  Object.entries(KINDS).flatMap(([names, how]) =>
    names
      .split(" ")
      .map((name) => [`/${name}`, new RegExp(`^${how}$`)] as const),
  ),
);

const MESH = "ColorSpace BitsPerCoordinate BitsPerComponent Decode";
/** What has to be there with each kind. */
const NEEDED: Record<string, string> = {
  "/Subtype /Image": "Width Height",
  "/Subtype /Type0": "Encoding DescendantFonts",
  "/Subtype /Type3": "FontMatrix CharProcs Encoding FirstChar LastChar Widths",
  "/PatternType 1": "PaintType TilingType BBox XStep YStep Resources",
  "/PatternType 2": "Shading",
  "/ShadingType 1": "ColorSpace Function",
  "/ShadingType 2": "ColorSpace Coords Function",
  "/ShadingType 3": "ColorSpace Coords Function",
  "/ShadingType 4": `${MESH} BitsPerFlag`,
  "/ShadingType 5": `${MESH} VerticesPerRow`,
  "/ShadingType 6": `${MESH} BitsPerFlag`,
  "/ShadingType 7": `${MESH} BitsPerFlag`,
  "/FunctionType 0": "Domain Range Size BitsPerSample",
  "/FunctionType 2": "Domain N",
  "/FunctionType 3": "Domain Functions Bounds Encode",
  "/FunctionType 4": "Domain Range",
};

const [TWO, FOUR, SIX] = ["{2}", "{4}", "{6}"].map((count) => list(N, count));
/** What one kind takes less of than the others with the same key. */
const NARROWER: Record<string, Record<string, string | undefined>> = {
  "/Subtype /Image": { BitsPerComponent: "(?:1|2|4|8|16)" },
  "/ImageMask true": { BitsPerComponent: "1" },
  "/PatternType 1": { Matrix: SIX },
  "/PatternType 2": { Matrix: SIX },
  "/ShadingType 1": { Domain: FOUR, Matrix: SIX },
  "/ShadingType 2": { Domain: TWO, Coords: FOUR },
  "/ShadingType 3": { Domain: TWO, Coords: SIX },
  "/FunctionType 2": { Domain: TWO },
  "/FunctionType 3": { Domain: TWO },
};

/** Whether the values that these tables know are of their kind, and whether what
 * a kind needs is there. */
export function isDrawnOneWay(
  keys: string[],
  describe: (key: string) => string,
): boolean {
  return keys.every((key) => {
    const pattern = PATTERNS.get(key);
    if (!pattern && key !== "/Subtype") return true;
    const how = describe(key);
    const needed = NEEDED[`${key} ${how}`]?.split(" ") ?? [];
    const narrower = Object.entries(NARROWER[`${key} ${how}`] ?? {});
    return (
      (pattern?.test(how) ?? true) &&
      needed.every((one) => keys.includes(`/${one}`)) &&
      narrower.every(
        ([one, less]) =>
          !keys.includes(`/${one}`) ||
          new RegExp(`^${less}$`).test(describe(`/${one}`)),
      )
    );
  });
}
