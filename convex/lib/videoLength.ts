import { RESOURCE_FILES } from "./resources";

/**
 * How long an MP4 video plays, worked out from the file itself. Pure: the
 * caller reads the bytes. The length is the longest that the tables of the
 * tracks and the headers give. Each track's headers have to agree with its own
 * table, and the movie's header with the longest track. A sound track's length
 * also comes from its decoder settings, and its table has to cover that. The
 * length may be only a little later than the end of what plays. All of this
 * comes from the file's index: the sound itself isn't decoded.
 */

/** The shortest and longest a video can be, in milliseconds. */
export const VIDEO_LENGTH_MS = { min: 10_000, max: 60 * 60_000 } as const;

/** Why there is no length. */
export type VideoLengthReason =
  | "notMp4"
  | "unsupported"
  | "damaged"
  | "unclear"
  | "tooShort"
  | "tooLong"
  | "tooLarge"
  | "overLimit"
  | "empty"
  | "badAnswer";

export type VideoLength = { lengthMs: number } | { reason: VideoLengthReason };

/** Gives the file's bytes from `start` up to, not including, `end`. */
export type ReadBytes = (start: number, end: number) => Promise<Uint8Array>;

const KB = 1024;
const FIRST_READ = 256 * KB;
const MAX_INDEX = 8 * KB * KB;
const MAX_READ = 10 * KB * KB;
const MAX_READS = 24;
const MAX_PARTS = 32;
const MAX_TRACKS = 16;
const MAX_FIRST_PART = KB;
/** Players read a number of 32 bits above this as one below zero. */
const MAX_INT = 0x7fffffff;
/** How far two answers about one length may be apart. */
const SLACK_MS = 500;

/** The parts a file may have besides its index (`moov`) and media (`mdat`). They
 * hold no pictures or sound. Any other part, such as a fragment, is one this
 * can't judge. */
const PLAIN_PARTS = ["ftyp", "free", "skip", "wide", "uuid", "pdin"];

/** Where each box that matters belongs. */
const INSIDE = {
  moov: ["mvhd", "trak"],
  trak: ["tkhd", "edts", "mdia"],
  edts: ["elst"],
  mdia: ["mdhd", "minf"],
  minf: ["stbl"],
  stbl: ["stsd", "stts", "ctts", "stsz", "stsc", "stco", "co64"],
} as const;

const code = (type: string) =>
  [...type].reduce((all, char) => all * 256 + char.charCodeAt(0), 0);
const PLACED = new Set([...Object.values(INSIDE).flat(), "esds"].map(code));
const UNSUPPORTED = new Set(
  [
    ...["mvex", "trex", "moof", "sidx", "stz2", "cmov", "mdat", "wfex", "rmra"],
    // Still pictures.
    "iinf",
    // Settings of other formats.
    ...["strf", "dvc1", "dfLa", "mhaC", "dOps", "ddts"],
  ].map(code),
);
/** A list of titles and covers. In a track it has to come after the boxes that
 * matter. */
const LIST = code("ilst");
/** Names of the first part that players take for a picture, not a video. */
const PICTURES = ["jp2 ", "jpx ", "jxl "];
/** A file with this name near its start is not a kind of video this can judge. */
const OTHER_KIND = { start: code("mhlr"), end: code("MPEG") };

/** What a track may say it holds. `other` is text, times and data that players
 * don't show as pictures or play. */
const HOLDS = {
  pictures: ["avc1", "avc3", "hvc1", "hev1"],
  sound: ["mp4a"],
  other: ["text", "tx3g", "tmcd", "mebx", "mett", "gpmd", "fdsc"],
};
/** The number `esds` has for AAC. */
const AAC = 0x40;
/** The kinds of AAC with 1024 samples in a frame, or 960 with a flag. */
const AAC_KINDS = [1, 2, 3, 4];
/** HE-AAC: one of the kinds above, with a doubled rate that is named apart. */
const HE_AAC_KINDS = [5, 29];
const AAC_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000,
  12_000, 11_025, 8000, 7350,
];

class Refused extends Error {
  constructor(readonly reason: VideoLengthReason) {
    super(reason);
  }
}

function refuse(reason: VideoLengthReason): never {
  throw new Refused(reason);
}

/** What a box holds, without its header: `at` up to `end` in `view`. */
type Box = { view: DataView; at: number; end: number };
type Span = { start: number; end: number };

/** The length, or one fixed reason. An error from `read` itself is passed on. */
export async function videoLength(
  read: ReadBytes,
  size: number,
): Promise<VideoLength> {
  try {
    return { lengthMs: await measure(read, size) };
  } catch (error) {
    if (error instanceof Refused) return { reason: error.reason };
    throw error;
  }
}

async function measure(read: ReadBytes, size: number): Promise<number> {
  if (!Number.isSafeInteger(size) || size < 0) refuse("badAnswer");
  if (size === 0) refuse("empty");
  if (size > RESOURCE_FILES.video.max) refuse("overLimit");

  let first: DataView | undefined;
  let reads = 0;
  let total = 0;
  const bytes = async (start: number, end: number): Promise<DataView> => {
    if (first && end <= first.byteLength) {
      return new DataView(first.buffer, first.byteOffset + start, end - start);
    }
    reads += 1;
    total += end - start;
    if (reads > MAX_READS || total > MAX_READ) refuse("tooLarge");
    const got = await read(start, end);
    if (got.byteLength !== end - start) refuse("badAnswer");
    return new DataView(got.buffer, got.byteOffset, got.byteLength);
  };
  first = await bytes(0, Math.min(FIRST_READ, size));
  for (let at = 0; at + 8 <= first.byteLength; at++) {
    if (
      first.getUint32(at) === OTHER_KIND.start &&
      first.getUint32(at + 4) === OTHER_KIND.end
    ) {
      refuse("unsupported");
    }
  }

  let index: Span | undefined;
  const media: Span[] = [];
  for (let at = 0, parts = 0; at < size; parts++) {
    if (parts === MAX_PARTS) refuse("tooLarge");
    const view = await bytes(at, Math.min(at + 16, size));
    if (parts === 0 && (size < 8 || view.getUint32(4) !== code("ftyp"))) {
      refuse("notMp4");
    }
    const box = header(view, 0, size - at);
    if (parts === 0) {
      const usual = box.head === 8 && box.size >= 16;
      if (!usual || box.size > MAX_FIRST_PART) refuse("notMp4");
      if (PICTURES.includes(typeAt(view, 8))) refuse("notMp4");
    }
    const span = { start: at + box.head, end: at + box.size };
    if (box.type === "mdat") media.push(span);
    else if (box.type === "moov") {
      if (index) refuse("notMp4");
      if (box.size > MAX_INDEX) refuse("tooLarge");
      if (box.size === box.head) refuse("damaged");
      index = span;
    } else if (!PLAIN_PARTS.includes(box.type)) refuse("unsupported");
    at = span.end;
  }
  if (!index || media.length === 0) refuse("notMp4");

  const view = await bytes(index.start, index.end);
  const moov = { view, at: 0, end: view.byteLength };
  const lengthMs = Math.ceil(movieMs(moov, media));
  if (lengthMs < VIDEO_LENGTH_MS.min) refuse("tooShort");
  if (lengthMs > VIDEO_LENGTH_MS.max) refuse("tooLong");
  return lengthMs;
}

function movieMs(moov: Box, media: Span[]): number {
  // Every box that matters has to be where it belongs, so none is left out.
  let opened = 0;
  const rows = new Map<number, number>();
  const open = <Parent extends keyof typeof INSIDE>(box: Box, type: Parent) => {
    const inside = children(box, INSIDE[type]);
    opened += inside.count;
    return inside;
  };

  const { found, tracks } = open(moov, "moov");
  const movie = clock(need(found.mvhd));
  let pictures = 0;
  let sounds = 0;
  let tableMs = 0;
  let longestMs = movie.ms;
  let endsMs = 0;
  for (const trak of tracks) {
    const track = open(trak, "trak").found;
    const edits = track.edts && open(track.edts, "edts").found.elst;
    const mdia = need(track.mdia);
    const inMedia = open(mdia, "mdia").found;
    const stbl = need(open(need(inMedia.minf), "minf").found.stbl);
    const tables = open(stbl, "stbl").found;
    for (const [name, table] of Object.entries(tables)) {
      if (name !== "stsd") rows.set(table.at, table.end);
    }

    const kind = u32(need(children(mdia, ["hdlr"]).found.hdlr), 8);
    const frameMs = checkHolds(need(tables.stsd), kind);
    if (kind === code("soun")) opened += 1; // Its one `esds`.
    if (kind === code("vide")) pictures += 1;
    if (kind === code("soun")) sounds += 1;
    // Only pictures are stored in another order than shown.
    if (tables.ctts && kind !== code("vide")) refuse("unsupported");

    const { scale, ms: headerMs } = clock(need(inMedia.mdhd));
    const samples = sampleCount(tables, media);
    const table = timeTable(need(tables.stts), tables.ctts, samples);
    const edit = edits && editList(edits);
    // The last picture can stay longer than the table's sum. Some players stop
    // where it starts.
    const skipped = edit?.skipped ?? 0;
    const trackMs = (Math.max(table.units, table.end - skipped) * 1000) / scale;
    const stopMs = (Math.max(table.units, table.last - skipped) * 1000) / scale;
    const shownMs = [either(need(track.tkhd), 20, 28)]
      .concat(edit ? [edit.play, edit.wait + edit.play] : [])
      .map((units) => (units * 1000) / movie.scale);
    const lengths = [trackMs, stopMs, headerMs, ...shownMs];
    // The first one shown has to be where the track starts.
    const startMs = ((table.first - skipped) * 1000) / scale;
    const waitMs = ((edit?.wait ?? 0) * 1000) / movie.scale;
    if (
      lengths.some((ms) => Math.abs(ms - trackMs) > SLACK_MS) ||
      Math.max(Math.abs(startMs), waitMs) > SLACK_MS
    ) {
      refuse("unclear");
    }
    if (samples * frameMs - trackMs > SLACK_MS) refuse("unclear");
    tableMs = Math.max(tableMs, trackMs);
    if (kind === code("vide") || kind === code("soun")) {
      // Where it ends, by whichever of these is the earliest.
      const at = (units: number) => ((units - skipped) * 1000) / scale;
      const left = Math.max(table.units, table.end) + Math.min(table.first, 0);
      const ends = [at(left), at(table.end)];
      if (frameMs) {
        ends.push(at(table.last) + frameMs, at(0) + samples * frameMs);
      }
      endsMs = Math.max(endsMs, Math.min(...lengths, ...ends));
    }
    longestMs = Math.max(longestMs, ...lengths);
  }
  if (placedBoxes(moov, rows) !== opened) refuse("damaged");
  if (pictures !== 1 || sounds > 1) refuse("unsupported");
  // The length may be only a little later than the end of what plays.
  if (
    Math.abs(movie.ms - tableMs) > SLACK_MS ||
    longestMs - Math.min(endsMs, movie.ms) > SLACK_MS
  ) {
    refuse("unclear");
  }
  return longestMs;
}

/** How often the index has the name of a box that matters, at any depth. `rows`
 * says where tables start and end: any number can be in there. */
function placedBoxes({ view, at, end }: Box, rows: Map<number, number>) {
  let count = 0;
  let listed = false;
  for (let i = at + 4; i + 4 <= end; i++) {
    i = rows.get(i) ?? i;
    if (i + 4 > end) break;
    const type = view.getUint32(i);
    if (UNSUPPORTED.has(type)) refuse("unsupported");
    if (type === LIST) listed = true;
    if (!PLACED.has(type)) continue;
    count += 1;
    // The movie's own list may come before its header and its tracks.
    if (type === code("trak")) listed = false;
    else if (listed && type !== code("mvhd")) refuse("unsupported");
  }
  return count;
}

/** The boxes named, straight inside this one. Only a track may be there twice.
 * With `zerosEnd`, zeros may follow the last box, but nothing else. */
function children<Name extends string>(
  parent: Box,
  names: readonly Name[],
  zerosEnd = false,
) {
  const found: { [name in Name]?: Box } = {};
  const tracks: Box[] = [];
  let count = 0;
  const { buffer, byteOffset } = parent.view;
  for (let at = parent.at; at < parent.end; ) {
    const rest = new Uint8Array(buffer, byteOffset + at, parent.end - at);
    if (zerosEnd && rest.every((byte) => byte === 0)) break;
    const { type, head, size } = header(parent.view, at, parent.end - at);
    const box = { view: parent.view, at: at + head, end: at + size };
    const name = names.find((one) => one === type);
    if (name) {
      count += 1;
      if (name === "trak") tracks.push(box);
      else if (found[name]) refuse("damaged");
      else found[name] = box;
      if (tracks.length > MAX_TRACKS) refuse("tooLarge");
    }
    at += size;
  }
  return { found, tracks, count };
}

/** A track has one description, of something this can judge, and sound is AAC.
 * Gives how long a frame of sound lasts, and 0 for a track without sound. */
function checkHolds(stsd: Box, kind: number): number {
  const { view, at, end } = stsd;
  if (u32(stsd, 4) !== 1) refuse("unsupported");
  const { type, head, size } = header(view, at + 8, end - at - 8);
  const sound = kind === code("soun");
  const names =
    HOLDS[sound ? "sound" : kind === code("vide") ? "pictures" : "other"];
  if (!names.includes(type)) refuse("unsupported");
  if (!sound) return 0;
  // The sound's settings are read only from the box where they belong: straight
  // inside the description, after the fixed fields, or in a `wave` there. Other
  // boxes may come before it. Version 1 has 16 bytes more of those fields. They
  // are counted from a header with a short size.
  if (head !== 8) refuse("unsupported");
  if (size < 36) refuse("damaged");
  const extra = view.getUint16(at + 24) * 16;
  if (u32(stsd, 0) !== 0 || extra > 16) refuse("unsupported");
  const entry = { view, at: at + 44 + extra, end: at + 8 + size };
  const { esds, wave } = children(entry, ["esds", "wave"], true).found;
  const settings = esds ?? (wave && children(wave, ["esds"], true).found.esds);
  return aacFrameMs(settings ?? refuse("unsupported"));
}

/** How long a frame of AAC lasts, from the decoder settings in `esds`. */
function aacFrameMs({ view, at, end }: Box): number {
  at += 4;
  const byte = () => (at < end ? view.getUint8(at++) : refuse("damaged"));
  /** The size of the part with this tag, if that is the one that comes next. */
  const opens = (tag: number) => {
    if (byte() !== tag) return undefined;
    let size = 0;
    // It takes one to four bytes.
    for (let i = 0; i < 4; i++) {
      const next = byte();
      size = size * 128 + (next & 0x7f);
      if (next < 0x80) break;
    }
    return size;
  };
  if (opens(3) === undefined) refuse("unsupported");
  at += 2;
  // More fields could follow these flags.
  if ((byte() & 0xe0) !== 0) refuse("unsupported");
  if (opens(4) === undefined || byte() !== AAC) refuse("unsupported");
  at += 12;
  if (at === end) refuse("unclear");
  const size = opens(5) ?? refuse("unclear");
  if (at + size > end) refuse("damaged");

  let bit = at * 8;
  const stop = bit + size * 8;
  const bits = (count: number) => {
    if (bit + count > stop) refuse("unclear");
    let number = 0;
    for (const last = bit + count; bit < last; bit++) {
      const one = (view.getUint8(bit >> 3) >> (7 - (bit & 7))) & 1;
      number = number * 2 + one;
    }
    return number;
  };
  const rate = () => {
    const place = bits(4);
    return place === 15 ? bits(24) : AAC_RATES[place];
  };
  // 31 stands for a longer number. Those kinds aren't ones this knows.
  let kind = bits(5);
  const perSecond = rate();
  bits(4); // Channels.
  if (HE_AAC_KINDS.includes(kind)) {
    rate();
    kind = bits(5);
  }
  if (!AAC_KINDS.includes(kind) || !perSecond) refuse("unclear");
  return ((bits(1) ? 960 : 1024) * 1000) / perSecond;
}

/** The samples of a track. All of them have to lie in the media parts. */
function sampleCount(
  tables: { [name in "stsz" | "stsc" | "stco" | "co64"]?: Box },
  media: Span[],
): number {
  const sizes = need(tables.stsz);
  const runs = need(tables.stsc);
  const wide = tables.co64;
  if (wide && tables.stco) refuse("damaged");
  const places = need(wide ?? tables.stco);
  const everySize = u32(sizes, 4);
  const samples = everySize ? u32(sizes, 8) : rowsOf(sizes, 4, 12);
  const chunks = rowsOf(places, wide ? 8 : 4);
  const runCount = rowsOf(runs, 12);

  let sample = 0;
  let chunk = 1;
  for (let run = 0; run < runCount; run++) {
    const row = 8 + run * 12;
    const next = run + 1 < runCount ? u32(runs, row + 12) : chunks + 1;
    const each = u32(runs, row + 4);
    // Samples that use a description other than the first are ones this can't
    // judge.
    if (u32(runs, row + 8) !== 1) refuse("unsupported");
    if (u32(runs, row) !== chunk || next <= chunk || next > chunks + 1) {
      refuse("damaged");
    }
    for (; chunk < next; chunk++) {
      if (each === 0) refuse("damaged");
      let length = everySize * each;
      if (!everySize) {
        for (let i = 0; i < each; i++) {
          length += u32(sizes, 12 + (sample + i) * 4);
        }
      }
      sample += each;
      const start = wide
        ? u64(wide, 8 + (chunk - 1) * 8)
        : u32(places, 8 + (chunk - 1) * 4);
      const inMedia = media.some(
        (part) => start >= part.start && start + length <= part.end,
      );
      if (!inMedia) refuse("damaged");
    }
  }
  if (sample !== samples) refuse("damaged");
  return samples;
}

/** How long the samples last together, from the table a player follows, and when
 * the first one starts and the last one shown starts and ends. `ctts` moves
 * each. */
function timeTable(stts: Box, ctts: Box | undefined, samples: number) {
  const runs = rowsOf(stts, 8);
  const shifts = ctts ? rowsOf(ctts, 8) : 0;
  let units = 0;
  let seen = 0;
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  let end = 0;
  let row = 0;
  let shift = 0;
  let shifted = 0;
  for (let run = 0; run < runs; run++) {
    const each = u32(stts, 12 + run * 8);
    let left = u32(stts, 8 + run * 8);
    if (left === 0 || each > MAX_INT) refuse("damaged");
    seen += left;
    while (left > 0) {
      for (; ctts && shifted === 0 && row < shifts; row++) {
        shifted = u32(ctts, 8 + row * 8);
        if (shifted > MAX_INT) refuse("damaged");
        // Below zero in version 0 too: Apple's files have that.
        shift = u32(ctts, 12 + row * 8) | 0;
      }
      if (shifted === 0) {
        shifted = left;
        shift = 0;
      }
      const count = Math.min(left, shifted);
      first = Math.min(first, units + shift);
      const start = units + (count - 1) * each + shift;
      if (start >= last) {
        end = Math.max(start === last ? end : 0, start + each);
        last = start;
      }
      units += count * each;
      if (!Number.isSafeInteger(units)) refuse("damaged");
      left -= count;
      shifted -= count;
    }
  }
  return seen === samples ? { units, first, last, end } : refuse("damaged");
}

/** An edit list may hold an empty start, and has one part at normal speed. */
function editList(elst: Box) {
  const word = version(elst) ? 8 : 4;
  const rowBytes = word * 2 + 4;
  const rows = rowsOf(elst, rowBytes);
  // The rows it says it has have to fill it.
  if (elst.at + 8 + rows * rowBytes !== elst.end) refuse("damaged");
  const rowAt = (row: number) => {
    const at = 8 + row * rowBytes;
    if (u32(elst, at + word * 2) !== 0x10000) refuse("unclear");
    return { at, empty: u32(elst, at + word) === 0xffffffff };
  };
  if (rows !== 1 && rows !== 2) refuse("unclear");
  const part = rowAt(rows - 1);
  const wait = rows === 2 ? rowAt(0) : undefined;
  if (part.empty || wait?.empty === false) refuse("unclear");
  const skipped = either(elst, part.at + word, part.at + word);
  // Players read it as a time before the start.
  if (!version(elst) && skipped > MAX_INT) refuse("unclear");
  return {
    wait: wait ? either(elst, wait.at, wait.at) : 0,
    play: either(elst, part.at, part.at),
    skipped,
  };
}

/** The time scale and length in a movie or media header. */
function clock(box: Box) {
  const scale = u32(box, version(box) ? 20 : 12);
  if (scale === 0 || scale > MAX_INT) refuse("damaged");
  return { scale, ms: (either(box, 16, 24) * 1000) / scale };
}

function header(view: DataView, at: number, room: number) {
  if (room < 8) refuse("damaged");
  const short = view.getUint32(at);
  const head = short === 1 ? 16 : 8;
  if (room < head) refuse("damaged");
  const size = short === 1 ? u64({ view, at, end: at + 16 }, 8) : short;
  if (size < head || size > room) refuse("damaged");
  return { type: typeAt(view, at + 4), head, size };
}

/** How many rows a table says it has. They have to fit in it. */
function rowsOf(box: Box, rowBytes: number, start = 8): number {
  const rows = u32(box, start - 4);
  if (start + rows * rowBytes > box.end - box.at) refuse("damaged");
  return rows;
}

function need<Found>(box: Found | undefined): Found {
  return box ?? refuse("damaged");
}

function version(box: Box): number {
  const number = u32(box, 0) >>> 24;
  return number <= 1 ? number : refuse("damaged");
}

/** A number of 32 bits in version 0 of a box, and of 64 in version 1. */
function either(box: Box, short: number, long: number): number {
  return version(box) ? u64(box, long) : u32(box, short);
}

function u32(box: Box, offset: number): number {
  if (box.at + offset + 4 > box.end) refuse("damaged");
  return box.view.getUint32(box.at + offset);
}

function u64(box: Box, offset: number): number {
  const number = u32(box, offset) * 2 ** 32 + u32(box, offset + 4);
  return Number.isSafeInteger(number) ? number : refuse("damaged");
}

const typeAt = (view: DataView, at: number) =>
  String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
