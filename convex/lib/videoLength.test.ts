import { describe, expect, test } from "vitest";
import { RESOURCE_FILES } from "./resources";
import { videoLength } from "./videoLength";

/** Small MP4 files, built here box by box. */
const join = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
const u32 = (...numbers: number[]) => {
  const view = new DataView(new ArrayBuffer(numbers.length * 4));
  numbers.forEach((number, i) => {
    view.setUint32(i * 4, number);
  });
  return new Uint8Array(view.buffer);
};
const u64 = (number: number) => u32(Math.floor(number / 2 ** 32), number);
const name = (type: string) => new TextEncoder().encode(type);
const box = (type: string, ...body: Uint8Array[]) => {
  const inside = join(...body);
  return join(u32(inside.length + 8), name(type), inside);
};
const wideBox = (type: string, body: Uint8Array) =>
  join(u32(1), name(type), u64(body.length + 16), body);

const MOVIE_SCALE = 1000;
const V1 = 0x01000000;
const NORMAL_SPEED = 0x10000;
const START = 0xffffffff;
/** The bytes of "trak", read as a number. */
const NAMED = 0x7472616b;

/** Decoder settings, from rows of [number, how many bits it takes]. */
const settings = (...rows: [number, number][]) => {
  const bits = rows.map(([n, size]) => n.toString(2).padStart(size, "0"));
  return (bits.join("").match(/.{1,8}/g) ?? []).map((byte) =>
    Number.parseInt(byte.padEnd(8, "0"), 2),
  );
};
/** Plain AAC (kind 2) at 48,000 a second (rate 3), in stereo. */
const PLAIN = settings([2, 5], [3, 4], [2, 4], [0, 3]);

/** What `esds` says about sound: 0x40 is AAC. */
const esds = (
  more: {
    is?: number;
    flags?: number;
    sizeBytes?: number;
    tags?: number[];
    /** The decoder settings. None leaves that part out. */
    aac?: number[];
    /** The size it gives for them. */
    aacSize?: number;
    /** More bytes after them, still inside. */
    after?: number[];
  } = {},
) => {
  const { is = 0x40, flags = 0, sizeBytes = 1, tags = [3, 4] } = more;
  const { aac = PLAIN, aacSize = aac.length, after = [] } = more;
  const [outer = 0, inner = 0] = tags;
  const sized = (size: number) => [...Array(sizeBytes - 1).fill(0x80), size];
  const last = aac.length || aacSize ? [5, ...sized(aacSize), ...aac] : [];
  const decoder = [is, ...Array(12).fill(0), ...last, ...after];
  const inside = [0, 1, flags, inner, ...sized(decoder.length), ...decoder];
  const bytes = [0, 0, 0, 0, outer, ...sized(inside.length), ...inside];
  return box("esds", Uint8Array.from(bytes));
};
const described = (type: string, ...more: Uint8Array[]) =>
  box(type, new Uint8Array(type === "mp4a" ? 28 : 78), ...more);
const stsd = (...descriptions: Uint8Array[]) =>
  box("stsd", u32(0, descriptions.length), ...descriptions);
const HOLDS: { [kind: string]: Uint8Array } = {
  vide: stsd(described("avc1", box("avcC", u32(0)))),
  soun: stsd(described("mp4a", esds())),
  text: stsd(described("text")),
};

type Track = {
  kind?: string;
  scale?: number;
  /** Rows of [how many samples, how long each]. */
  stts?: number[][];
  ctts?: number[][];
  cttsVersion?: number;
  /** Rows of [first chunk, samples in each, 1]. */
  stsc?: number[][];
  samples?: number;
  sizes?: number[];
  /** The size of every sample, when `sizes` has none. */
  everySize?: number;
  chunks?: number;
  /** How far each chunk lies after the start of the media. */
  places?: number[];
  headerMs?: number;
  trackMs?: number;
  /** Rows of [length in ms, where it starts in the track, speed]. */
  edits?: number[][];
  /** Its description, when not the usual one for its kind. */
  holds?: Uint8Array;
  extra?: Uint8Array;
  /** Puts the parts of `mdia` in another order, or adds to them. */
  media?: (
    mdhd: Uint8Array,
    hdlr: Uint8Array,
    minf: Uint8Array,
  ) => Uint8Array[];
  beforeTables?: Uint8Array;
  atEnd?: Uint8Array;
};
type Movie = {
  tracks?: Track[];
  movieMs?: number;
  movieScale?: number;
  v1?: boolean;
  indexLast?: boolean;
  wide?: boolean;
  inIndex?: Uint8Array;
  beforeHeader?: Uint8Array;
  beforeTracks?: Uint8Array;
  chunkAt?: number;
};

const picture = (ms: number, more: Track = {}): Track => ({
  stts: [[ms / 100, 100]],
  ...more,
});
const sound = (ms: number, more: Track = {}): Track =>
  picture(ms, { kind: "soun", ...more });

/** Sound at 8,000 a second, so a frame lasts 128 ms. The last one ends its table. */
const frames = (ms: number, more: Track = {}): Track => {
  const aac = settings([2, 5], [11, 4], [2, 4], [0, 3]);
  const count = Math.floor(ms / 128);
  const stts = [
    [count, 128],
    [1, ms - count * 128],
  ];
  const holds = stsd(described("mp4a", esds({ aac })));
  return { kind: "soun", stts, holds, ...more };
};

const sum = (rows: number[][] = []) =>
  rows.reduce((all, [count = 0, each = 0]) => all + count * each, 0);

const times = (v1: boolean, scale: number, length: number) =>
  v1
    ? join(u32(V1, 0, 0, 0, 0, scale), u64(length))
    : u32(0, 0, 0, scale, length);

function trak(track: Track, v1: boolean, chunkAt: number, wide: boolean) {
  const { scale = 1000, stts = [], edits, ctts } = track;
  const places = track.places ?? Array(track.chunks ?? 1).fill(0);
  const chunks = places.length;
  const ms = (sum(stts) * 1000) / scale;
  const samples =
    track.samples ?? stts.reduce((all, [count = 0]) => all + count, 0);
  const stsc = track.stsc ?? [[1, samples / chunks, 1]];
  const trackMs = track.trackMs ?? ms;
  const tkhd = v1
    ? join(u32(V1, 0, 0, 0, 0, 1, 0), u64(trackMs))
    : u32(0, 0, 0, 1, 0, trackMs);
  const rows = (edits ?? []).map(([length = 0, from = 0, speed = 0]) => {
    if (!v1) return u32(length, from, speed);
    const start = from === START ? u32(START, START) : u64(from);
    return join(u64(length), start, u32(speed));
  });
  const mdhd = box(
    "mdhd",
    times(v1, scale, ((track.headerMs ?? ms) * scale) / 1000),
    u32(0),
  );
  const hdlr = box("hdlr", u32(0, 0), name(track.kind ?? "vide"), u32(0, 0, 0));
  const minf = box(
    "minf",
    track.beforeTables ?? u32(),
    box(
      "stbl",
      track.holds ?? HOLDS[track.kind ?? "vide"] ?? u32(),
      box("stts", u32(0, stts.length, ...stts.flat())),
      ...(ctts
        ? [
            box(
              "ctts",
              u32(track.cttsVersion ?? 0, ctts.length, ...ctts.flat()),
            ),
          ]
        : []),
      track.sizes
        ? box("stsz", u32(0, 0, track.sizes.length, ...track.sizes))
        : box("stsz", u32(0, track.everySize ?? 1, samples)),
      box("stsc", u32(0, stsc.length, ...stsc.flat())),
      wide
        ? box("co64", u32(0, chunks), ...places.map((at) => u64(chunkAt + at)))
        : box("stco", u32(0, chunks, ...places.map((at) => chunkAt + at))),
      track.extra ?? u32(),
    ),
  );
  const media = track.media ?? ((...parts) => parts);
  return box(
    "trak",
    box("tkhd", tkhd),
    ...(edits
      ? [box("edts", box("elst", u32(v1 ? V1 : 0, edits.length), ...rows))]
      : []),
    box("mdia", ...media(mdhd, hdlr, minf)),
    track.atEnd ?? u32(),
  );
}

const FTYP = box("ftyp", name("isom"), u32(0), name("isom"));
const MEDIA = new Uint8Array(4000);

function mp4({
  tracks = [picture(120_000), sound(120_000)],
  v1 = false,
  wide = false,
  indexLast = false,
  inIndex = u32(),
  beforeHeader = u32(),
  beforeTracks = u32(),
  ...movie
}: Movie = {}) {
  const longest = Math.max(
    0,
    ...tracks.map((one) => (sum(one.stts) * 1000) / (one.scale ?? 1000)),
  );
  const index = (at: number) =>
    box(
      "moov",
      beforeHeader,
      box(
        "mvhd",
        times(v1, movie.movieScale ?? MOVIE_SCALE, movie.movieMs ?? longest),
      ),
      beforeTracks,
      ...tracks.map((one) => trak(one, v1, movie.chunkAt ?? at, wide)),
      inIndex,
    );
  const mdat = wide ? wideBox("mdat", MEDIA) : box("mdat", MEDIA);
  const head = wide ? 16 : 8;
  return indexLast
    ? join(FTYP, mdat, index(FTYP.length + head))
    : join(FTYP, index(FTYP.length + index(0).length + head), mdat);
}

/** Measures it, and checks that the reader kept to its limits. */
async function measure(file: Uint8Array, size = file.length) {
  let reads = 0;
  let bytes = 0;
  const answer = await videoLength(async (start, end) => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(end).toBeLessThanOrEqual(size);
    reads += 1;
    bytes += end - start;
    return file.slice(start, end);
  }, size);
  expect(reads).toBeLessThanOrEqual(24);
  expect(bytes).toBeLessThanOrEqual(10 * 1024 * 1024);
  return answer;
}

const TWO_MINUTES = { lengthMs: 120_000 };

describe("the length of an ordinary file", () => {
  test.each<[string, Movie]>([
    ["index first", {}],
    ["index last", { indexLast: true }],
    ["version 1 boxes", { v1: true }],
    ["64-bit sizes and places", { wide: true }],
    ["64-bit sizes, index last", { wide: true, indexLast: true }],
    ["no sound", { tracks: [picture(120_000)] }],
    ["sound longer", { tracks: [picture(119_900), sound(120_000)] }],
    ["sound much longer", { tracks: [picture(30_000), frames(120_000)] }],
    ["picture longer", { tracks: [picture(120_000), sound(60_000)] }],
    ["samples in more chunks", { tracks: [picture(120_000, { chunks: 4 })] }],
    [
      "64-bit places of two chunks",
      { wide: true, tracks: [picture(120_000, { places: [0, 2000] })] },
    ],
    [
      "chunks with different numbers of samples",
      {
        tracks: [
          picture(120_000, {
            chunks: 3,
            stsc: [
              [1, 500, 1],
              [3, 200, 1],
            ],
          }),
        ],
      },
    ],
    [
      "pictures shown earlier than their place",
      {
        tracks: [picture(120_000, { ctts: [[1200, -100]], cttsVersion: V1 })],
      },
    ],
    [
      "pictures shown earlier, in a version 0 table",
      { tracks: [picture(120_000, { ctts: [[1200, -100]] })] },
    ],
    [
      "one picture a second, stored in another order",
      {
        tracks: [
          {
            stts: [[120, 1000]],
            ctts: Array(24)
              .fill([2000, 5000, 2000, 0, 1000])
              .flat()
              .map((shift) => [1, shift]),
            edits: [[120_000, 2000, NORMAL_SPEED]],
          },
        ],
      },
    ],
    [
      "a time that spells the name of a box",
      {
        tracks: [
          picture(120_000, {
            ctts: [
              [1200, 0],
              [1, NAMED],
            ],
          }),
        ],
      },
    ],
    [
      "16 tracks",
      {
        tracks: [
          picture(120_000),
          sound(120_000),
          ...Array(14).fill(picture(120_000, { kind: "text" })),
        ],
      },
    ],
    [
      "each sample with its own size",
      { tracks: [picture(120_000, { sizes: Array(1200).fill(3) })] },
    ],
    [
      "pictures moved later, with a skip as long",
      {
        v1: true,
        tracks: [
          picture(120_000, {
            ctts: [[1200, 2000]],
            edits: [[120_000, 2000, NORMAL_SPEED]],
          }),
        ],
      },
    ],
    [
      "two names in one track",
      {
        tracks: [
          picture(120_000, {
            extra: box("hdlr", u32(0), name("dhlrurl "), u32(0, 0, 0)),
          }),
          sound(120_000),
        ],
      },
    ],
  ])("%s", async (_, movie) => {
    expect(await measure(mp4(movie))).toEqual(TWO_MINUTES);
  });

  test.each(["avc1", "avc3", "hvc1", "hev1"])("%s pictures", async (type) => {
    const holds = stsd(described(type));
    const file = mp4({ tracks: [picture(120_000, { holds })] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test.each<[string, Uint8Array]>([
    ["with sizes of 4 bytes", esds({ sizeBytes: 4 })],
    ["with a priority", esds({ flags: 0x1f })],
    [
      "described one box deeper",
      box("wave", box("frma", name("mp4a")), esds()),
    ],
  ])("AAC sound %s", async (_, more) => {
    const holds = stsd(described("mp4a", more));
    const file = mp4({ tracks: [picture(120_000), sound(120_000, { holds })] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test.each([
    ["text", "text"],
    ["sbtl", "tx3g"],
    ["tmcd", "tmcd"],
    ["meta", "mebx"],
    ["meta", "mett"],
    ["meta", "gpmd"],
    ["meta", "fdsc"],
  ])("a track of %s with %s", async (kind, type) => {
    const data = picture(120_000, { kind, holds: stsd(described(type)) });
    const file = mp4({ tracks: [picture(120_000), data] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test("counts an empty start in the movie's own time scale", async () => {
    const edits = [
      [900, START, NORMAL_SPEED],
      [240_000, 0, NORMAL_SPEED],
    ];
    const file = mp4({
      movieScale: 2000,
      movieMs: 240_000,
      tracks: [picture(120_000, { edits, trackMs: 240_000 })],
    });
    expect(await measure(file)).toEqual({ lengthMs: 120_450 });
  });

  test("other parts next to the index and media", async () => {
    const types = ["free", "skip", "wide", "uuid", "pdin"];
    const file = join(mp4(), ...types.map((type) => box(type, u32(0))));
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test("samples in two media parts", async () => {
    const places = [0, MEDIA.length + 8];
    const file = mp4({ tracks: [picture(120_000, { places })] });
    expect(await measure(file)).toEqual({ reason: "damaged" });
    expect(await measure(join(file, box("mdat", MEDIA)))).toEqual(TWO_MINUTES);
  });

  test("a last sample that ends where the media does", async () => {
    const sizes = [MEDIA.length - 1199, ...Array(1199).fill(1)];
    const file = mp4({ tracks: [picture(120_000, { sizes })] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test("a file just inside the limits on reading", async () => {
    const free = (size: number) => box("free", new Uint8Array(size - 8));
    const index = mp4().length - FTYP.length - MEDIA.length - 8;
    for (const file of [
      mp4({ inIndex: free(8 * 1024 * 1024 - index) }),
      join(mp4(), ...Array(29).fill(free(8))),
      join(mp4(), ...Array(24).fill(free(300_000))),
    ]) {
      expect(await measure(file)).toEqual(TWO_MINUTES);
    }
  });

  test.each([false, true])(
    "counts an empty start in the edit list (version 1: %s)",
    async (v1) => {
      const edits = [
        [300, START, NORMAL_SPEED],
        [120_000, 0, NORMAL_SPEED],
      ];
      const file = mp4({ v1, tracks: [picture(120_000, { edits })] });
      expect(await measure(file)).toEqual({ lengthMs: 120_300 });
    },
  );

  test.each<[string, number[][], number]>([
    [
      "in a row that spans two rows of the time table",
      [
        [700, 0],
        [500, 500],
      ],
      120_500,
    ],
    [
      "in a table that stops before the last picture",
      [
        [2, 0],
        [1100, 1000],
      ],
      120_000,
    ],
  ])("moved pictures %s", async (_, ctts, lengthMs) => {
    const stts = [
      [600, 100],
      [600, 100],
    ];
    expect(await measure(mp4({ tracks: [{ stts, ctts }] }))).toEqual({
      lengthMs,
    });
  });

  test("adds up a table with more than one speed, and rounds up", async () => {
    const stts = [
      [1000, 3003],
      [1, 1],
    ];
    const file = mp4({
      movieMs: 100_100,
      tracks: [
        { scale: 30_000, stts, sizes: Array(1001).fill(1), trackMs: 100_100 },
      ],
    });
    expect(await measure(file)).toEqual({ lengthMs: 100_101 });
  });

  test("uses the largest when a header is a little longer", async () => {
    expect(await measure(mp4({ movieMs: 120_500 }))).toEqual({
      lengthMs: 120_500,
    });
    expect(await measure(mp4({ movieMs: 119_500 }))).toEqual(TWO_MINUTES);
  });

  test("allows pictures stored in another order than shown", async () => {
    const ctts = [
      [600, 200],
      [600, 0],
    ];
    const edits = [[120_000, 200, NORMAL_SPEED]];
    const file = mp4({ tracks: [picture(120_000, { ctts, edits })] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test("allows a last picture that is stored before an earlier one", async () => {
    const ctts = [
      [118, 0],
      [1, 1000],
      [1, -1000],
    ];
    const track = { stts: [[120, 1000]], ctts, cttsVersion: V1 };
    expect(await measure(mp4({ tracks: [track] }))).toEqual(TWO_MINUTES);
  });
});

describe("a still picture until the end", () => {
  // The table adds up to 102 seconds. The last picture ends at 120 seconds.
  const stts = [[1020, 100]];
  const ctts = [
    [1019, 200],
    [1, 18_200],
  ];
  const all = { headerMs: 120_000, trackMs: 120_000 };

  test.each<[string, Track[]]>([
    ["alone", []],
    ["next to sound of the same length", [sound(120_000)]],
    ["next to shorter sound", [sound(100_000)]],
  ])("%s", async (_, more) => {
    const edits = [[120_000, 200, NORMAL_SPEED]];
    const file = mp4({
      movieMs: 120_000,
      tracks: [{ stts, ctts, edits, ...all }, ...more],
    });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test.each([
    [500, { lengthMs: 120_500 }],
    [501, { reason: "unclear" }],
  ])("with a time of its own of %i ms", async (own, expected) => {
    const table = [
      [1000, 100],
      [1, own],
    ];
    const shifts = [
      [1000, 0],
      [1, 20_000],
    ];
    const ms = 120_000 + own;
    const track = { stts: table, ctts: shifts, headerMs: ms, trackMs: ms };
    const file = mp4({ movieMs: ms, tracks: [track] });
    expect(await measure(file)).toEqual(expected);
  });
});

describe("headers that don't agree with the table", () => {
  const second = [[1000, 0, NORMAL_SPEED]];
  test.each<[string, Movie]>([
    ["mvhd", { movieMs: 1000 }],
    ["mvhd, 501 ms", { movieMs: 119_499 }],
    ["tkhd", { tracks: [picture(120_000, { trackMs: 1000 })] }],
    ["mdhd", { tracks: [picture(120_000, { headerMs: 1000 })] }],
    ["elst", { tracks: [picture(120_000, { edits: second })] }],
    [
      "the headers of the sound",
      { tracks: [picture(120_000), sound(120_000, { headerMs: 1000 })] },
    ],
    ["mvhd, longer", { movieMs: 121_000 }],
    ["tkhd, longer", { tracks: [picture(120_000, { trackMs: 120_501 })] }],
    ["mdhd, longer", { tracks: [picture(120_000, { headerMs: 120_501 })] }],
    [
      "elst, longer",
      { tracks: [picture(120_000, { edits: [[120_501, 0, NORMAL_SPEED]] })] },
    ],
  ])("%s", async (_, movie) => {
    expect(await measure(mp4(movie))).toEqual({ reason: "unclear" });
  });

  test.each<[string, number[][]]>([
    ["no part", []],
    ["only an empty start", [[120_000, START, NORMAL_SPEED]]],
    ["half speed", [[120_000, 0, NORMAL_SPEED / 2]]],
    ["a long skip", [[120_000, 501, NORMAL_SPEED]]],
    [
      "two parts",
      [
        [60_000, 0, NORMAL_SPEED],
        [60_000, 0, NORMAL_SPEED],
      ],
    ],
    [
      "a short part before the whole",
      [
        [300, 0, NORMAL_SPEED],
        [120_000, 0, NORMAL_SPEED],
      ],
    ],
    [
      "two empty starts",
      [
        [100, START, NORMAL_SPEED],
        [100, START, NORMAL_SPEED],
        [120_000, 0, NORMAL_SPEED],
      ],
    ],
    [
      "a long empty start",
      [
        [501, START, NORMAL_SPEED],
        [120_000, 0, NORMAL_SPEED],
      ],
    ],
    [
      "a long empty start before a shorter part",
      [
        [501, START, NORMAL_SPEED],
        [119_600, 0, NORMAL_SPEED],
      ],
    ],
    [
      "a part that is too short after an empty start",
      [
        [300, START, NORMAL_SPEED],
        [119_499, 0, NORMAL_SPEED],
      ],
    ],
  ])("an edit list with %s", async (_, edits) => {
    const file = mp4({ tracks: [picture(120_000, { edits })] });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  test("a version 1 edit list with only an empty start", async () => {
    const edits = [[120_000, START, NORMAL_SPEED]];
    const file = mp4({ v1: true, tracks: [picture(120_000, { edits })] });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  test("a picture shown long after its place in the table", async () => {
    const ctts = [
      [1199, 0],
      [1, 3_600_000],
    ];
    const file = mp4({ tracks: [picture(120_000, { ctts })] });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  test.each([
    [500, { lengthMs: 120_500 }],
    [501, { reason: "unclear" }],
  ])("a last picture that ends %i ms late", async (late, expected) => {
    const ctts = [
      [2, 0],
      [2, late],
    ];
    const file = mp4({ tracks: [{ stts: [[4, 30_000]], ctts }] });
    expect(await measure(file)).toEqual(expected);
  });

  // The movie header lies between the pictures and the text.
  const text = (ms: number, more: Track = {}): Track => ({
    kind: "text",
    stts: [[1, ms]],
    ...more,
  });
  test.each<[string, (ms: number) => Track]>([
    ["table", (ms) => text(ms)],
    ["mdhd", (ms) => text(120_300, { headerMs: ms })],
    ["tkhd", (ms) => text(120_300, { trackMs: ms })],
    ["elst", (ms) => text(120_300, { edits: [[ms, 0, NORMAL_SPEED]] })],
  ])("a track of text with a longer %s than the pictures", async (_, track) => {
    const file = (ms: number) =>
      mp4({ movieMs: 120_300, tracks: [picture(120_000), track(ms)] });
    expect(await measure(file(120_500))).toEqual({ lengthMs: 120_500 });
    expect(await measure(file(120_501))).toEqual({ reason: "unclear" });
  });

  test.each([
    [120_400, { lengthMs: 120_400 }],
    [120_401, { reason: "unclear" }],
  ])("text of %i ms and a shorter mvhd", async (ms, expected) => {
    const file = mp4({
      movieMs: 119_900,
      tracks: [picture(120_000), text(ms)],
    });
    expect(await measure(file)).toEqual(expected);
  });

  test("a header longer than the table and the last picture", async () => {
    const held = { headerMs: 120_000, trackMs: 120_000 };
    const file = mp4({
      movieMs: 120_000,
      tracks: [{ stts: [[1020, 100]], ...held }, sound(120_000)],
    });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  // Each lasts a minute, and starts where the track ends.
  test.each<[string, number[][], number[]]>([
    ["alone", [[1, 60_000]], [60_000]],
    [
      "with a short one stored after it",
      [
        [1, 60_000],
        [1, 0],
      ],
      [60_000, 0],
    ],
    [
      "with a short one stored before it",
      [
        [1, 0],
        [1, 60_000],
      ],
      [60_000, 60_000],
    ],
    [
      "stored before an earlier one",
      [
        [1, 60_000],
        [1, 0],
      ],
      [60_000, -1000],
    ],
  ])("a long last picture, %s", async (_, more, shifts) => {
    const ctts = [[1199, 0], ...shifts.map((shift) => [1, shift])];
    const file = mp4({ tracks: [{ stts: [[1199, 50], ...more], ctts }] });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  test("a long picture that another one follows", async () => {
    const stts = [
      [1, 100],
      [1, 60_000],
      [599, 100],
    ];
    const ctts = [
      [1, 0],
      [1, 119_000],
      [599, 0],
    ];
    const file = mp4({ tracks: [{ stts, ctts }] });
    expect(await measure(file)).toEqual(TWO_MINUTES);
  });

  test("headers that end where the last picture does, before the table", async () => {
    // The table adds up to 120 seconds. The last picture ends at 110 seconds.
    const ctts = [
      [1100, 0],
      [100, -10_000],
    ];
    const track = { stts: [[1200, 100]], ctts, cttsVersion: V1 };
    const file = mp4({
      movieMs: 110_000,
      tracks: [{ ...track, headerMs: 110_000, trackMs: 110_000 }],
    });
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });

  test.each([-500, -501])(
    "a first picture shown %i ms early",
    async (early) => {
      const ctts = [
        [1, early],
        [1199, 0],
      ];
      const file = mp4({
        tracks: [picture(120_000, { ctts, cttsVersion: V1 })],
      });
      expect(await measure(file)).toEqual(
        early < -500 ? { reason: "unclear" } : TWO_MINUTES,
      );
    },
  );
});

describe("a length later than the end of what plays", () => {
  const skip = (ms: number) => ({ edits: [[30_000, ms, NORMAL_SPEED]] });
  const early = (...ctts: number[][]) => ({ ctts, cttsVersion: V1 });

  test.each<[string, number, Track[]]>([
    ["pictures that skip 500 ms", 30_500, [picture(30_000, skip(500))]],
    [
      "sound that skips 500 ms",
      30_500,
      [picture(20_000), frames(30_000, skip(500))],
    ],
    [
      "every picture 500 ms early",
      30_500,
      [picture(30_000, early([300, -500]))],
    ],
    [
      "only the first picture 500 ms early",
      30_500,
      [picture(30_000, early([1, -500], [299, 0]))],
    ],
    [
      "the last pictures 10 s early",
      30_000,
      [picture(30_000, early([150, 0], [150, -10_000]))],
    ],
    [
      "tkhd longer and mvhd shorter",
      29_500,
      [picture(30_000, { trackMs: 30_500 })],
    ],
    [
      "tkhd shorter and mvhd longer",
      30_500,
      [picture(30_000, { trackMs: 29_500 })],
    ],
    [
      "a last frame of sound that is 517 ms in the table",
      30_500,
      [
        picture(29_500),
        sound(0, {
          scale: 48_000,
          stts: [
            [1382, 1024],
            [1, 24_832],
          ],
        }),
      ],
    ],
    [
      "a last frame of sound that is 10 s in the table",
      40_000,
      [
        picture(30_000),
        frames(0, {
          stts: [
            [234, 128],
            [1, 10_048],
          ],
        }),
      ],
    ],
    [
      "a last frame of sound that starts early",
      30_000,
      [
        picture(20_000),
        frames(0, {
          stts: [
            [230, 126],
            [1, 1020],
          ],
        }),
      ],
    ],
    [
      "sound that skips 400 ms, with frames longer in the table",
      30_000,
      [
        picture(20_000),
        frames(0, {
          stts: [
            [231, 129],
            [1, 201],
          ],
          ...skip(400),
        }),
      ],
    ],
    [
      "sound with every frame longer in the table",
      30_000,
      [picture(20_000), frames(0, { stts: [[200, 150]] })],
    ],
  ])("%s", async (_, movieMs, tracks) => {
    expect(await measure(mp4({ movieMs, tracks }))).toEqual({
      reason: "unclear",
    });
  });

  test("allows up to 500 ms after pictures that skip some", async () => {
    const file = (movieMs: number) =>
      mp4({ movieMs, tracks: [picture(30_000, skip(250))] });
    expect(await measure(file(30_250))).toEqual({ lengthMs: 30_250 });
    expect(await measure(file(30_251))).toEqual({ reason: "unclear" });
  });

  test("allows up to 500 ms after sound that skips its first 45 ms", async () => {
    const tracks = [picture(30_000), frames(30_045, skip(45))];
    const file = (movieMs: number) => mp4({ movieMs, tracks });
    expect(await measure(file(30_000))).toEqual({ lengthMs: 30_045 });
    expect(await measure(file(30_500))).toEqual({ lengthMs: 30_500 });
    expect(await measure(file(30_501))).toEqual({ reason: "unclear" });
  });

  test("allows sound with a pause only next to pictures as long", async () => {
    // The frames last 12 seconds together, and the pause 2 seconds.
    const stts = [
      [50, 128],
      [1, 2128],
      [43, 128],
    ];
    const file = (ms: number) =>
      mp4({ tracks: [picture(ms), frames(0, { stts })] });
    expect(await measure(file(14_000))).toEqual({ lengthMs: 14_032 });
    expect(await measure(file(11_000))).toEqual({ reason: "unclear" });
  });
});

describe("a first picture that isn't at the start", () => {
  test.each([
    [500, { lengthMs: 120_500 }],
    [501, { reason: "unclear" }],
  ])("%i ms late", async (late, expected) => {
    const track = { ctts: [[1200, late]], headerMs: 120_300, trackMs: 120_300 };
    const file = mp4({ movieMs: 120_300, tracks: [picture(120_000, track)] });
    expect(await measure(file)).toEqual(expected);
  });

  test.each([
    [-600, TWO_MINUTES],
    [-601, { reason: "unclear" }],
  ])("the second one, moved by %i ms", async (shift, expected) => {
    const ctts = [
      [1, 0],
      [1, shift],
      [1198, 0],
    ];
    const file = mp4({ tracks: [picture(120_000, { ctts, cttsVersion: V1 })] });
    expect(await measure(file)).toEqual(expected);
  });

  test("a version 0 edit list that starts below zero", async () => {
    // As a number above zero, it would be where the first picture is.
    const track = {
      scale: 30_000_000,
      stts: [[1200, 3_000_000]],
      ctts: [[1200, 0x7fffffff]],
      edits: [[120_000, 0x80000000, NORMAL_SPEED]],
    };
    expect(await measure(mp4({ tracks: [track] }))).toEqual({
      reason: "unclear",
    });
  });
});

describe("what a track holds", () => {
  const avc1 = described("avc1");
  const aac = described("mp4a", esds());
  const wfex = box("wfex", new Uint8Array(18));
  const cutOff = (bytes: number) => box("esds", esds().slice(8, 8 + bytes));

  test.each<[string, string, string, Uint8Array]>([
    ["pictures without a description", "damaged", "vide", box("free")],
    ["pictures with no description in it", "unsupported", "vide", stsd()],
    ["two descriptions", "unsupported", "vide", stsd(avc1, avc1)],
    ["other pictures", "unsupported", "vide", stsd(described("mp4v"))],
    ["pictures described as sound", "unsupported", "vide", stsd(aac)],
    [
      "pictures described as text",
      "unsupported",
      "vide",
      stsd(described("text")),
    ],
    [
      "pictures with a sound box",
      "damaged",
      "vide",
      stsd(described("avc1", esds())),
    ],
    [
      "pictures with another sound box",
      "unsupported",
      "vide",
      stsd(described("avc1", wfex)),
    ],
    ["sound described as pictures", "unsupported", "soun", stsd(avc1)],
    ["other sound", "unsupported", "soun", stsd(described("alac", esds()))],
    ["sound without details", "unsupported", "soun", stsd(described("mp4a"))],
    [
      "sound other than AAC",
      "unsupported",
      "soun",
      stsd(described("mp4a", esds({ is: 0x6b }))),
    ],
    [
      "sound with details twice",
      "damaged",
      "soun",
      stsd(described("mp4a", esds(), esds())),
    ],
    ...[7, 11].map((bytes): [string, string, string, Uint8Array] => [
      `sound with details that are cut off after ${bytes} bytes`,
      "damaged",
      "soun",
      stsd(described("mp4a", cutOff(bytes))),
    ]),
    [
      "sound with a size of 5 bytes in its details",
      "unsupported",
      "soun",
      stsd(described("mp4a", esds({ sizeBytes: 5 }))),
    ],
    [
      "sound with its details after the description",
      "unsupported",
      "soun",
      box("stsd", u32(0, 1), described("mp4a"), esds()),
    ],
    ...[0x20, 0x40, 0x80].map((flags): [string, string, string, Uint8Array] => [
      `sound with more fields (${flags})`,
      "unsupported",
      "soun",
      stsd(described("mp4a", esds({ flags }))),
    ]),
    ...[
      [4, 4],
      [3, 5],
    ].map((tags): [string, string, string, Uint8Array] => [
      `sound details in another order (${tags})`,
      "unsupported",
      "soun",
      stsd(described("mp4a", esds({ tags }))),
    ]),
    ["text described as sound", "unsupported", "text", stsd(aac)],
    ["text described as pictures", "unsupported", "text", stsd(avc1)],
    ["an unknown kind of data", "unsupported", "meta", stsd(described("abcd"))],
    [
      "a description larger than its box",
      "damaged",
      "vide",
      box("stsd", u32(0, 1, 100), name("avc1")),
    ],
  ])("%s: %s", async (_, reason, kind, holds) => {
    const others = [picture(120_000), sound(120_000)].filter(
      (one) => (one.kind ?? "vide") !== kind,
    );
    const track = picture(120_000, { kind, holds });
    expect(await measure(mp4({ tracks: [...others, track] }))).toEqual({
      reason,
    });
  });

  test("sound details in another place", async () => {
    const extra = box("udta", esds());
    const file = mp4({ tracks: [picture(120_000, { extra })] });
    expect(await measure(file)).toEqual({ reason: "damaged" });
  });
});

describe("where the sound's settings are", () => {
  /** Sound described in this version, with `more` after the usual fields. */
  const inVersion = (version: number, ...more: Uint8Array[]) => {
    const fields = new Uint8Array(28);
    fields[9] = version;
    return box("mp4a", fields, ...more);
  };
  const withSound = (holds: Uint8Array) =>
    measure(mp4({ tracks: [picture(120_000), sound(120_000, { holds })] }));

  test.each<[string, string, Uint8Array]>([
    [
      "in a free box",
      "unsupported",
      stsd(described("mp4a", box("free", esds()))),
    ],
    [
      "in a btrt box",
      "unsupported",
      stsd(described("mp4a", box("btrt", esds()))),
    ],
    ["in a version 2 description", "unsupported", stsd(inVersion(2, esds()))],
    [
      "in a version 1 list of descriptions",
      "unsupported",
      box("stsd", u32(V1, 1), described("mp4a", esds())),
    ],
    [
      "in a description with a 64-bit size",
      "unsupported",
      stsd(wideBox("mp4a", join(new Uint8Array(28), esds()))),
    ],
    [
      "missing, in a description that is too short",
      "damaged",
      stsd(box("mp4a", new Uint8Array(27))),
    ],
  ])("%s: %s", async (_, reason, holds) => {
    expect(await withSound(holds)).toEqual({ reason });
  });

  test("after all the fields of a version 1 description", async () => {
    const more = new Uint8Array(16);
    const after = stsd(inVersion(1, more, esds()));
    expect(await withSound(after)).toEqual(TWO_MINUTES);
    const deeper = stsd(inVersion(1, more, box("wave", esds())));
    expect(await withSound(deeper)).toEqual(TWO_MINUTES);
    const tooEarly = stsd(inVersion(1, esds()));
    expect(await withSound(tooEarly)).toEqual({ reason: "damaged" });
  });

  test.each(["strf", "dvc1", "dfLa", "mhaC", "dOps", "ddts"])(
    "with those of another format as well, in %s: unsupported",
    async (name) => {
      const inEntry = stsd(described("mp4a", esds(), box(name)));
      expect(await withSound(inEntry)).toEqual({ reason: "unsupported" });
      const inIndex = mp4({ inIndex: box(name) });
      expect(await measure(inIndex)).toEqual({ reason: "unsupported" });
    },
  );

  test.each([1, 4, 8, 12])("with zeros at the end: %i", async (count) => {
    const zeros = new Uint8Array(count);
    const inEntry = stsd(described("mp4a", esds(), zeros));
    expect(await withSound(inEntry)).toEqual(TWO_MINUTES);
    const inWave = stsd(described("mp4a", box("wave", esds(), zeros)));
    expect(await withSound(inWave)).toEqual(TWO_MINUTES);
    // Only there, and only at the end.
    const inIndex = mp4({ inIndex: zeros });
    expect(await measure(inIndex)).toEqual({ reason: "damaged" });
    for (const more of [box("free"), Uint8Array.of(1)]) {
      const inMiddle = stsd(described("mp4a", esds(), zeros, more));
      expect(await withSound(inMiddle)).toEqual({ reason: "damaged" });
    }
  });
});

describe("sound with decoder settings", () => {
  const CHANNELS: [number, number] = [2, 4];
  const REST: [number, number] = [0, 3];
  /** A track of `frames` frames, with a table of `ms` milliseconds. */
  const movie = (frames: number, ms: number, details: Uint8Array) => {
    const holds = stsd(described("mp4a", details));
    const stts = [
      [frames - 1, 1],
      [1, ms - frames + 1],
    ];
    return mp4({ tracks: [picture(ms), sound(ms, { stts, holds })] });
  };

  /** Each rate, at the place that stands for it. */
  const RATES = [
    96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000,
    12_000, 11_025, 8000, 7350,
  ];
  const plain = (kind: number, place: number) =>
    settings([kind, 5], [place, 4], CHANNELS, REST);

  // Rows of [frames in a second, settings].
  test.each<[string, ...[number, number[]][]]>([
    [
      "plain",
      ...RATES.map((rate, place): [number, number[]] => [
        rate / 1024,
        plain(2, place),
      ]),
      ...[1, 3, 4].map((kind): [number, number[]] => [
        48_000 / 1024,
        plain(kind, 3),
      ]),
    ],
    [
      "with 960 samples in a frame",
      [48_000 / 960, settings([2, 5], [3, 4], CHANNELS, [1, 1], [0, 2])],
    ],
    [
      "with its rate written out",
      [50_000 / 1024, settings([2, 5], [15, 4], [50_000, 24], CHANNELS, REST)],
    ],
    [
      "HE-AAC, by the rate before doubling",
      [24_000 / 1024, settings([5, 5], [6, 4], CHANNELS, [3, 4], [2, 5], REST)],
    ],
    [
      "HE-AAC with both rates written out",
      [
        25_000 / 1024,
        settings(
          ...([[5, 5], [15, 4], [25_000, 24], CHANNELS] as [number, number][]),
          ...([[15, 4], [50_000, 24], [2, 5], REST] as [number, number][]),
        ),
      ],
    ],
    [
      "HE-AAC version 2",
      [24_000 / 1024, settings([29, 5], [6, 4], [1, 4], [3, 4], [2, 5], REST)],
    ],
  ])("%s: up to 500 ms past its table", async (_, ...rows) => {
    for (const [perSecond, aac] of rows) {
      const under = Math.floor(perSecond * 30.5);
      const file = (frames: number) => movie(frames, 30_000, esds({ aac }));
      expect(await measure(file(under))).toEqual({ lengthMs: 30_000 });
      expect(await measure(file(under + 1))).toEqual({ reason: "unclear" });
    }
  });

  // For 12 seconds of sound. The first four have the settings and time scale
  // that ffmpeg and Apple's encoder write; the last two are made up.
  test.each<[string, number[], number, number, number]>([
    ["48,000", [0x11, 0x88, 0x56, 0xe5, 0], 48_000, 1024, 564],
    ["44,100", [0x12, 0x08, 0x56, 0xe5, 0], 44_100, 1024, 518],
    ["22,050", [0x13, 0x88, 0x56, 0xe5, 0], 22_050, 1024, 260],
    [
      "HE-AAC, not named first",
      [0x13, 0x08, 0x56, 0xe5, 0x98],
      48_000,
      2048,
      285,
    ],
    ["HE-AAC, named first", [0x2b, 0x09, 0x88, 0], 48_000, 2048, 285],
    ["HE-AAC, not named", [0x13, 0x08], 24_000, 1024, 285],
  ])("a usual file: %s", async (_, aac, scale, each, frames) => {
    const holds = stsd(described("mp4a", esds({ aac })));
    const track = { scale, stts: [[frames, each]], holds };
    const ms = (frames * each * 1000) / scale;
    const file = mp4({ tracks: [picture(12_000), sound(0, track)] });
    expect(await measure(file)).toEqual({ lengthMs: Math.ceil(ms) });
  });

  test.each<[string, string, ...Parameters<typeof esds>[0][]]>([
    ["no settings", "unclear", { aac: [] }],
    ["empty settings", "unclear", { aac: [], after: [5, 0] }],
    ["settings of one byte", "unclear", { aac: PLAIN.slice(0, 1) }],
    ["settings that are cut off", "damaged", { aacSize: 3 }],
    // Each row has the name of its first kind.
    ...[[0], [6, 7], [23, 17], [31]].map(
      (kinds): [string, string, ...{ aac: number[] }[]] => [
        `kind ${kinds[0]}`,
        "unclear",
        ...kinds.map((kind) => ({ aac: [...plain(kind, 3), 0, 0] })),
      ],
    ),
    [
      "HE-AAC on a kind it doesn't know",
      "unclear",
      { aac: settings([5, 5], [6, 4], CHANNELS, [3, 4], [22, 5], [0, 10]) },
    ],
    [
      "a rate without a meaning",
      "unclear",
      { aac: settings([2, 5], [13, 4], CHANNELS, REST) },
    ],
    [
      "a rate of 0, written out",
      "unclear",
      { aac: settings([2, 5], [15, 4], [0, 24], CHANNELS, REST) },
    ],
  ])("%s: %s", async (_, reason, ...all) => {
    for (const more of all) {
      const file = movie(1000, 120_000, esds(more));
      expect(await measure(file)).toEqual({ reason });
    }
  });

  test("another part where the settings belong", async () => {
    // Good settings, under another tag.
    const after = [6, PLAIN.length, ...PLAIN];
    const details = esds({ aac: [], after });
    const file = movie(1000, 120_000, details);
    expect(await measure(file)).toEqual({ reason: "unclear" });
  });
});

describe("the shortest and longest length", () => {
  test.each([
    [9_999, { reason: "tooShort" }],
    [10_000, { lengthMs: 10_000 }],
    [3_600_000, { lengthMs: 3_600_000 }],
    [3_600_001, { reason: "tooLong" }],
  ])("%i ms", async (ms, answer) => {
    const pictures = { stts: [[1, ms]] };
    expect(await measure(mp4({ tracks: [pictures] }))).toEqual(answer);
    // And with sound, 1024 samples in a frame and about a second in a chunk.
    const frames = Math.ceil((ms * 48) / 1024);
    const chunks = Math.ceil(frames / 47);
    const track = sound(0, {
      scale: 48_000,
      stts: [
        [frames - 1, 1024],
        [1, ms * 48 - (frames - 1) * 1024],
      ],
      chunks,
      stsc: [
        [1, 47, 1],
        [chunks, frames - (chunks - 1) * 47, 1],
      ],
    });
    expect(await measure(mp4({ tracks: [pictures, track] }))).toEqual(answer);
  });
});

describe("files it refuses", () => {
  const good = mp4();
  const [first, second] = [picture(120_000), picture(120_000)];
  const moov = good.slice(FTYP.length, good.length - MEDIA.length - 8);
  const mdat = box("mdat", MEDIA);
  const inTable = (extra: Uint8Array): Movie => ({
    tracks: [picture(120_000, { extra })],
  });
  const nested = (depth: number) => {
    let inside = box("trak");
    for (let i = 0; i < depth; i++) inside = box("udta", inside);
    return inside;
  };

  test.each<[string, string, Uint8Array]>([
    ["other bytes", "notMp4", new Uint8Array(5000).fill(65)],
    ["a few bytes", "notMp4", new Uint8Array(3)],
    ["no index", "notMp4", join(FTYP, mdat)],
    ["no media", "notMp4", join(FTYP, moov)],
    ["ftyp not first", "notMp4", join(box("free"), good)],
    ["ftyp without a name", "notMp4", join(box("ftyp"), good)],
    [
      "ftyp above 1 KB",
      "notMp4",
      join(box("ftyp", name("isom"), new Uint8Array(1013)), good),
    ],
    [
      "ftyp with a 64-bit size",
      "notMp4",
      join(wideBox("ftyp", name("isomisom")), good),
    ],
    ...["jp2 ", "jpx ", "jxl "].map((brand): [string, string, Uint8Array] => [
      `a picture (${brand})`,
      "notMp4",
      join(box("ftyp", name(brand), u32(0)), good),
    ]),
    ["two indexes", "notMp4", join(good, moov)],

    ["cut off by one byte", "damaged", good.slice(0, -1)],
    ["bytes at the end", "damaged", join(good, new Uint8Array(5))],
    ["a part of size 0", "damaged", join(good, u32(0), name("free"))],
    ["a part of size 7", "damaged", join(good, u32(7), name("free"))],
    [
      "cut off in the header of a part with a 64-bit size",
      "damaged",
      join(good, u32(1), name("free"), u32(0)),
    ],
    ["a part past the end", "damaged", join(good, u32(9), name("free"))],
    [
      "a 64-bit size above what a number holds",
      "damaged",
      join(good, u32(1), name("free"), u32(START, START)),
    ],
    [
      "a box larger than its parent",
      "damaged",
      mp4({ inIndex: join(u32(100), name("free")) }),
    ],
    ["samples outside the media", "damaged", mp4({ chunkAt: 0 })],
    [
      "samples past the end of the media",
      "damaged",
      mp4({ tracks: [picture(120_000, { sizes: Array(1200).fill(4) })] }),
    ],
    [
      "samples of one size, past the end of the media",
      "damaged",
      mp4({ tracks: [picture(120_000, { everySize: 4 })] }),
    ],
    [
      "larger samples in the second chunk, past the end of the media",
      "damaged",
      mp4({
        tracks: [
          picture(120_000, {
            chunks: 2,
            sizes: [...Array(600).fill(1), ...Array(600).fill(7)],
          }),
        ],
      }),
    ],
    [
      "an index that ends in a header that is too short",
      "damaged",
      join(FTYP, mdat, box("moov", box("mvhd", u32(0)))),
    ],
    ["time scale 0 in mvhd", "damaged", mp4({ movieScale: 0 })],
    [
      "a time scale players read as below zero",
      "damaged",
      mp4({
        v1: true,
        movieMs: 120_000,
        tracks: [
          {
            scale: 0x80000000,
            stts: [[240, 0x40000000]],
            headerMs: 120_000,
            trackMs: 120_000,
          },
        ],
      }),
    ],
    [
      "a row of the time table without samples",
      "damaged",
      mp4({
        tracks: [
          {
            stts: [
              [1200, 100],
              [0, 100],
            ],
          },
        ],
      }),
    ],
    [
      "a number of moved samples players read as below zero",
      "damaged",
      mp4({ tracks: [picture(120_000, { ctts: [[0x80000000, 0]] })] }),
    ],
    [
      "time scale 0 in mdhd",
      "damaged",
      mp4({
        movieMs: 120_000,
        tracks: [picture(120_000, { scale: 0, headerMs: 0, trackMs: 0 })],
      }),
    ],
    [
      "fewer samples than the table",
      "damaged",
      mp4({ tracks: [picture(120_000, { samples: 1100 })] }),
    ],
    [
      "more samples than the table",
      "damaged",
      mp4({ tracks: [picture(120_000, { samples: 1300 })] }),
    ],
    [
      "a time players read as below zero",
      "damaged",
      mp4({ tracks: [{ stts: [[1, 0x80000000]] }] }),
    ],
    [
      "a second time table",
      "damaged",
      mp4(inTable(box("stts", u32(0, 1, 1200, 100)))),
    ],
    [
      "two tables of places",
      "damaged",
      mp4({
        ...inTable(box("co64", u32(0, 1), u64(FTYP.length + 8))),
        indexLast: true,
      }),
    ],
    [
      "chunks that don't start at the first",
      "damaged",
      mp4({ tracks: [picture(120_000, { stsc: [[2, 1200, 1]] })] }),
    ],
    [
      "chunks with too few samples",
      "damaged",
      mp4({ tracks: [picture(120_000, { stsc: [[1, 1100, 1]] })] }),
    ],
    [
      "chunks with too many samples",
      "damaged",
      mp4({ tracks: [picture(120_000, { stsc: [[1, 1300, 1]] })] }),
    ],
    [
      "a length above what a number holds",
      "damaged",
      mp4({ v1: true, movieMs: 2 ** 60 }),
    ],
    [
      "a table in the wrong place, with a size that is too large",
      "damaged",
      mp4({ inIndex: box("udta", u32(START), name("elst"), u32(0, 0)) }),
    ],
    ["a track in the wrong place", "damaged", mp4({ inIndex: nested(1) })],
    ["a track 10,000 deep", "damaged", mp4({ inIndex: nested(10_000) })],

    [
      "fragments at the top",
      "unsupported",
      join(good, box("moof", new Uint8Array(20))),
    ],
    [
      "fragments named in the index",
      "unsupported",
      mp4({ inIndex: box("mvex", new Uint8Array(24)) }),
    ],
    [
      "fragments named elsewhere in the index",
      "unsupported",
      mp4({ inIndex: box("udta", box("trex", new Uint8Array(24))) }),
    ],
    [
      "sample sizes in a small table",
      "unsupported",
      mp4(inTable(box("stz2", u32(0, 8, 0)))),
    ],
    [
      "media named in the index",
      "unsupported",
      mp4({ inIndex: box("udta", box("mdat")) }),
    ],
    [
      "parts of a stream named in the index",
      "unsupported",
      mp4({ inIndex: box("sidx", new Uint8Array(32)) }),
    ],
    [
      "text that goes on after the pictures and sound",
      "unclear",
      mp4({
        tracks: [
          picture(30_000),
          sound(30_000),
          picture(120_000, { kind: "text" }),
        ],
      }),
    ],
    [
      "text that goes on after the movie's own length",
      "unclear",
      mp4({
        movieMs: 30_000,
        tracks: [picture(30_000), picture(120_000, { kind: "text" })],
      }),
    ],
    [
      "an empty index after the first read",
      "damaged",
      join(FTYP, box("mdat", new Uint8Array(300 * 1024)), box("moov")),
    ],
    [
      "a fragment named in the index",
      "unsupported",
      mp4({ inIndex: box("moof") }),
    ],
    [
      "a list of movies named in the index",
      "unsupported",
      mp4({ inIndex: box("rmra") }),
    ],
    [
      "a chunk without samples",
      "damaged",
      mp4({
        tracks: [
          picture(120_000, {
            chunks: 2,
            stsc: [
              [1, 0, 1],
              [2, 1200, 1],
            ],
          }),
        ],
      }),
    ],
    [
      "samples with description 0",
      "unsupported",
      mp4({ tracks: [first, sound(120_000, { stsc: [[1, 1200, 0]] })] }),
    ],
    [
      "samples with a second description",
      "unsupported",
      mp4({
        tracks: [
          picture(120_000, {
            chunks: 2,
            stsc: [
              [1, 600, 1],
              [2, 600, 2],
            ],
          }),
        ],
      }),
    ],
    [
      "sound stored in another order than played",
      "unsupported",
      mp4({ tracks: [first, sound(120_000, { ctts: [[1200, 0]] })] }),
    ],
    [
      "sound moved later, with a skip as long",
      "unsupported",
      mp4({
        tracks: [
          first,
          sound(120_000, {
            ctts: [[1200, 28_000]],
            edits: [[120_000, 28_000, NORMAL_SPEED]],
          }),
        ],
      }),
    ],
    ["a packed index", "unsupported", mp4({ inIndex: box("cmov", u32(0)) })],
    ["an unknown part at the top", "unsupported", join(good, box("abcd"))],
    ["no picture", "unsupported", mp4({ tracks: [sound(120_000)] })],
    ["two pictures", "unsupported", mp4({ tracks: [first, second] })],
    [
      "two sounds",
      "unsupported",
      mp4({ tracks: [first, sound(120_000), sound(120_000)] }),
    ],

    [
      "an index above 8 MB",
      "tooLarge",
      mp4({
        inIndex: box("free", new Uint8Array(8 * 1024 * 1024 - moov.length - 7)),
      }),
    ],
    ["33 parts", "tooLarge", join(good, ...Array(30).fill(box("free")))],
    [
      "very many parts",
      "tooLarge",
      join(good, ...Array(50_000).fill(box("free"))),
    ],
    [
      "parts that take too many reads",
      "tooLarge",
      join(good, ...Array(25).fill(box("free", new Uint8Array(299_992)))),
    ],
    [
      "17 tracks",
      "tooLarge",
      mp4({ tracks: [first, ...Array(16).fill(sound(120_000))] }),
    ],
  ])("%s: %s", async (_, reason, file) => {
    expect(await measure(file)).toEqual({ reason });
  });

  test.each(["stts", "ctts", "stsz", "stsc", "stco", "elst"])(
    "a count of 4 billion in %s",
    async (type) => {
      const file = mp4({
        tracks: [
          picture(120_000, {
            ctts: [[1200, 0]],
            sizes: Array(1200).fill(1),
            edits: [[120_000, 0, NORMAL_SPEED]],
          }),
        ],
      });
      expect(await measure(file)).toEqual(TWO_MINUTES);
      const at = new TextDecoder("latin1").decode(file).indexOf(type);
      // The count comes after the name and version, and in stsz a size too.
      file.set(u32(START), at + (type === "stsz" ? 12 : 8));
      expect(await measure(file)).toEqual({ reason: "damaged" });
    },
  );

  test.each(["mvhd", "tkhd", "mdhd"])(
    "an unknown version of %s",
    async (type) => {
      const file = mp4({ v1: true });
      file[new TextDecoder("latin1").decode(file).indexOf(type) + 4] = 2;
      expect(await measure(file)).toEqual({ reason: "damaged" });
    },
  );

  test("an index full of small boxes, without hanging", async () => {
    const inIndex = new Uint8Array(4_000_000);
    for (let at = 0; at < inIndex.length; at += 8) inIndex.set(box("free"), at);
    expect(await measure(mp4({ inIndex }))).toEqual(TWO_MINUTES);
  });

  test.each([12, 20])("%i bytes after the edit list", async (more) => {
    const edits = [[120_000, 0, NORMAL_SPEED]];
    const file = mp4({
      v1: more === 20,
      indexLast: true,
      tracks: [picture(120_000, { edits })],
    });
    expect(await measure(file)).toEqual(TWO_MINUTES);
    const at = new TextDecoder("latin1").decode(file).indexOf("elst") - 4;
    const size = new DataView(file.buffer).getUint32(at);
    const longer = join(
      file.slice(0, at + size),
      new Uint8Array(more),
      file.slice(at + size),
    );
    // Every box around it gets longer too.
    const text = new TextDecoder("latin1").decode(longer);
    for (const type of ["moov", "trak", "edts", "elst"]) {
      const view = new DataView(longer.buffer, text.indexOf(type) - 4);
      view.setUint32(0, view.getUint32(0) + more);
    }
    expect(await measure(longer)).toEqual({ reason: "damaged" });
  });

  test("cut off anywhere", async () => {
    const small = mp4({ tracks: [picture(120_000)] });
    for (let size = 1; size < small.length; size += 7) {
      expect(await measure(small.slice(0, size))).toHaveProperty("reason");
    }
  });
});

describe("a list of titles and covers", () => {
  const data = box("data", u32(13, 0), new Uint8Array(20));
  const LIST = box("ilst", box("covr", data));
  // Its entries can have a number instead of a name.
  const NUMBERED = box("ilst", join(u32(data.length + 8, 1), data));
  const both = (more: Track): Movie => ({
    tracks: [picture(120_000, more), sound(120_000, more)],
  });

  test.each<[string, Movie]>([
    ["at the end of a track", both({ atEnd: LIST })],
    ["after the tables", both({ extra: LIST })],
    [
      "before hdlr, at the end of mdia",
      both({ media: (mdhd, hdlr, minf) => [mdhd, minf, LIST, hdlr] }),
    ],
    ["before the movie header", { beforeHeader: LIST }],
    ["before the tracks", { beforeTracks: LIST }],
    ["after the tracks", { inIndex: LIST }],
  ])("%s", async (_, movie) => {
    expect(await measure(mp4(movie))).toEqual(TWO_MINUTES);
  });

  test.each<[string, Track]>([
    ["before mdhd", { media: (mdhd, hdlr, minf) => [hdlr, minf, LIST, mdhd] }],
    [
      "with a number, before mdhd",
      { media: (mdhd, hdlr, minf) => [hdlr, minf, NUMBERED, mdhd] },
    ],
    ["before minf", { media: (mdhd, hdlr, minf) => [mdhd, hdlr, LIST, minf] }],
    ["before the tables", { beforeTables: LIST }],
  ])("%s is refused", async (_, more) => {
    const refused = { reason: "unsupported" };
    expect(await measure(mp4(both(more)))).toEqual(refused);
    const second = [picture(120_000), sound(120_000, more)];
    expect(await measure(mp4({ tracks: second }))).toEqual(refused);
  });
});

describe("a list of still pictures", () => {
  const STILLS = box("iinf", u32(0));

  test.each<[string, Movie]>([
    ["in the index", { inIndex: STILLS }],
    ["in a track", { tracks: [picture(120_000, { beforeTables: STILLS })] }],
    [
      "at the end of a track",
      { tracks: [picture(120_000, { atEnd: STILLS })] },
    ],
  ])("%s", async (_, movie) => {
    expect(await measure(mp4(movie))).toEqual({ reason: "unsupported" });
  });
});

describe("the name mhlrMPEG near the start", () => {
  const files: [string, (word: string) => Uint8Array][] = [
    ["in the index", (word) => mp4({ inIndex: box("udta", name(word)) })],
    [
      "in a data track",
      (word) => {
        const holds = stsd(described("mett", name(word)));
        const data = picture(120_000, { kind: "meta", holds });
        return mp4({ tracks: [picture(120_000), data] });
      },
    ],
    ["after the index", (word) => join(mp4(), box("free", name(`-${word}`)))],
  ];

  test.each(files)("%s", async (_, file) => {
    expect(await measure(file("mhlrMPEG"))).toEqual({ reason: "unsupported" });
    expect(await measure(file("mhlrMPEH"))).toEqual(TWO_MINUTES);
    expect(await measure(file("mhlsMPEG"))).toEqual(TWO_MINUTES);
  });

  test("counts up to the end of the first read", async () => {
    const until = 256 * 1024 - mp4().length - 8;
    for (const [at, answer] of [
      [until - 8, { reason: "unsupported" }],
      [until - 7, TWO_MINUTES],
    ] as const) {
      const free = box("free", new Uint8Array(at), name("mhlrMPEG"));
      expect(await measure(join(mp4(), free))).toEqual(answer);
    }
  });
});

describe("the reading itself", () => {
  const never = async () => {
    throw new Error("Nothing should be read");
  };

  test.each([
    [0, "empty"],
    [RESOURCE_FILES.video.max + 1, "overLimit"],
    [-1, "badAnswer"],
    [1.5, "badAnswer"],
    [Number.NaN, "badAnswer"],
  ])("refuses a size of %d without reading", async (size, reason) => {
    expect(await videoLength(never, size)).toEqual({ reason });
  });

  test("refuses fewer or more bytes than it asked for", async () => {
    const file = mp4();
    for (const size of [file.length - 1, file.length + 1]) {
      const read = async () => new Uint8Array(size);
      expect(await videoLength(read, file.length)).toEqual({
        reason: "badAnswer",
      });
    }
  });

  test("bytes that lie further on in a larger buffer", async () => {
    const free = box("free", new Uint8Array(300 * 1024));
    for (const file of [mp4(), mp4({ inIndex: free })]) {
      const larger = join(new Uint8Array(100), file);
      const read = async (start: number, end: number) =>
        larger.subarray(100 + start, 100 + end);
      expect(await videoLength(read, file.length)).toEqual(TWO_MINUTES);
    }
  });

  test("passes on an error from reading", async () => {
    await expect(videoLength(never, 5000)).rejects.toThrow("Nothing should");
  });
});
