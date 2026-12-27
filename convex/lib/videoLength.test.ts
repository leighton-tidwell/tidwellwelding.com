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
  chunks?: number;
  headerMs?: number;
  trackMs?: number;
  /** Rows of [length in ms, where it starts in the track, speed]. */
  edits?: number[][];
  extra?: Uint8Array;
};
type Movie = {
  tracks?: Track[];
  movieMs?: number;
  movieScale?: number;
  v1?: boolean;
  indexLast?: boolean;
  wide?: boolean;
  inIndex?: Uint8Array;
  chunkAt?: number;
};

const picture = (ms: number, more: Track = {}): Track => ({
  stts: [[ms / 100, 100]],
  ...more,
});
const sound = (ms: number, more: Track = {}): Track =>
  picture(ms, { kind: "soun", ...more });

const sum = (rows: number[][] = []) =>
  rows.reduce((all, [count = 0, each = 0]) => all + count * each, 0);

const times = (v1: boolean, scale: number, length: number) =>
  v1
    ? join(u32(V1, 0, 0, 0, 0, scale), u64(length))
    : u32(0, 0, 0, scale, length);

function trak(track: Track, v1: boolean, chunkAt: number, wide: boolean) {
  const { scale = 1000, stts = [], chunks = 1, edits, ctts } = track;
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
  return box(
    "trak",
    box("tkhd", tkhd),
    ...(edits
      ? [box("edts", box("elst", u32(v1 ? V1 : 0, edits.length), ...rows))]
      : []),
    box(
      "mdia",
      box(
        "mdhd",
        times(v1, scale, ((track.headerMs ?? ms) * scale) / 1000),
        u32(0),
      ),
      box("hdlr", u32(0, 0), name(track.kind ?? "vide"), u32(0, 0, 0)),
      box(
        "minf",
        box(
          "stbl",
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
            : box("stsz", u32(0, 1, samples)),
          box("stsc", u32(0, stsc.length, ...stsc.flat())),
          wide
            ? box("co64", u32(0, chunks), ...Array(chunks).fill(u64(chunkAt)))
            : box("stco", u32(0, chunks, ...Array(chunks).fill(chunkAt))),
          track.extra ?? u32(),
        ),
      ),
    ),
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
  ...movie
}: Movie = {}) {
  const longest = Math.max(
    0,
    ...tracks.map((one) => (sum(one.stts) * 1000) / (one.scale ?? 1000)),
  );
  const index = (at: number) =>
    box(
      "moov",
      box(
        "mvhd",
        times(v1, movie.movieScale ?? MOVIE_SCALE, movie.movieMs ?? longest),
      ),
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
    ["sound much longer", { tracks: [picture(30_000), sound(120_000)] }],
    ["picture longer", { tracks: [picture(120_000), sound(60_000)] }],
    ["samples in more chunks", { tracks: [picture(120_000, { chunks: 4 })] }],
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
      "each sample with its own size",
      { tracks: [picture(120_000, { sizes: Array(1200).fill(3) })] },
    ],
  ])("%s", async (_, movie) => {
    expect(await measure(mp4(movie))).toEqual(TWO_MINUTES);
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
});

describe("the shortest and longest length", () => {
  test.each([
    [9_999, { reason: "tooShort" }],
    [10_000, { lengthMs: 10_000 }],
    [3_600_000, { lengthMs: 3_600_000 }],
    [3_600_001, { reason: "tooLong" }],
  ])("%i ms", async (ms, answer) => {
    const file = mp4({ tracks: [{ stts: [[1, ms]] }] });
    expect(await measure(file)).toEqual(answer);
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
    ["two indexes", "notMp4", join(good, moov)],

    ["cut off by one byte", "damaged", good.slice(0, -1)],
    ["bytes at the end", "damaged", join(good, new Uint8Array(5))],
    ["a part of size 0", "damaged", join(good, u32(0), name("free"))],
    ["a part of size 7", "damaged", join(good, u32(7), name("free"))],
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
    ["time scale 0 in mvhd", "damaged", mp4({ movieScale: 0 })],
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
      mp4({ inIndex: box("mvex", box("trex", new Uint8Array(24))) }),
    ],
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
      mp4({ inIndex: box("free", new Uint8Array(8 * 1024 * 1024)) }),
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
      join(good, ...Array(27).fill(box("free", new Uint8Array(300_000)))),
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

  test("cut off anywhere", async () => {
    const small = mp4({ tracks: [picture(120_000)] });
    for (let size = 1; size < small.length; size += 7) {
      expect(await measure(small.slice(0, size))).toHaveProperty("reason");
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

  test("passes on an error from reading", async () => {
    await expect(videoLength(never, 5000)).rejects.toThrow("Nothing should");
  });
});
