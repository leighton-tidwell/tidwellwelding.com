/** Small MP4 files for the tests, built here box by box. */

export const join = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
export const u32 = (...numbers: number[]) => {
  const view = new DataView(new ArrayBuffer(numbers.length * 4));
  numbers.forEach((number, i) => {
    view.setUint32(i * 4, number);
  });
  return new Uint8Array(view.buffer);
};
export const u64 = (number: number) =>
  u32(Math.floor(number / 2 ** 32), number);
export const name = (type: string) => new TextEncoder().encode(type);
export const box = (type: string, ...body: Uint8Array[]) => {
  const inside = join(...body);
  return join(u32(inside.length + 8), name(type), inside);
};
export const wideBox = (type: string, body: Uint8Array) =>
  join(u32(1), name(type), u64(body.length + 16), body);

const MOVIE_SCALE = 1000;
export const V1 = 0x01000000;
export const NORMAL_SPEED = 0x10000;
export const START = 0xffffffff;
/** The bytes of "trak", read as a number. */
export const NAMED = 0x7472616b;

/** Decoder settings, from rows of [number, how many bits it takes]. */
export const settings = (...rows: [number, number][]) => {
  const bits = rows.map(([n, size]) => n.toString(2).padStart(size, "0"));
  return (bits.join("").match(/.{1,8}/g) ?? []).map((byte) =>
    Number.parseInt(byte.padEnd(8, "0"), 2),
  );
};
/** Plain AAC (kind 2) at 48,000 a second (rate 3), in stereo. */
export const PLAIN = settings([2, 5], [3, 4], [2, 4], [0, 3]);

/** What `esds` says about sound: 0x40 is AAC. */
export const esds = (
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
export const described = (type: string, ...more: Uint8Array[]) =>
  box(type, new Uint8Array(type === "mp4a" ? 28 : 78), ...more);
export const stsd = (...descriptions: Uint8Array[]) =>
  box("stsd", u32(0, descriptions.length), ...descriptions);
const HOLDS: { [kind: string]: Uint8Array } = {
  vide: stsd(described("avc1", box("avcC", u32(0)))),
  soun: stsd(described("mp4a", esds())),
  text: stsd(described("text")),
};

export type Track = {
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
export type Movie = {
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

export const picture = (ms: number, more: Track = {}): Track => ({
  stts: [[ms / 100, 100]],
  ...more,
});
export const sound = (ms: number, more: Track = {}): Track =>
  picture(ms, { kind: "soun", ...more });

/** Sound at 8,000 a second, so a frame lasts 128 ms. The last one ends its table. */
export const frames = (ms: number, more: Track = {}): Track => {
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

export function trak(
  track: Track,
  v1: boolean,
  chunkAt: number,
  wide: boolean,
) {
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

export const FTYP = box("ftyp", name("isom"), u32(0), name("isom"));
export const MEDIA = new Uint8Array(4000);

export function mp4({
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
