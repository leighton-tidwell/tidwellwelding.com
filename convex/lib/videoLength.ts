import { RESOURCE_FILES } from "./resources";

/**
 * How long an MP4 video plays, worked out from the file itself. Pure: the
 * caller reads the bytes. The length comes from the tables of pictures and
 * sound that a player follows, and the headers have to agree with them.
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
/** How far two answers about one length may be apart. */
const SLACK_MS = 500;

/** The parts of a file that can lie next to its index. Players skip the rest of
 * these. Any other part, such as a fragment, is one this can't judge. */
const PLAIN_PARTS = ["ftyp", "free", "skip", "wide", "uuid", "pdin"];

/** Where each box that matters belongs. */
const INSIDE = {
  moov: ["mvhd", "trak"],
  trak: ["tkhd", "edts", "mdia"],
  edts: ["elst"],
  mdia: ["mdhd", "minf"],
  minf: ["stbl"],
  stbl: ["stts", "ctts", "stsz", "stsc", "stco", "co64"],
} as const;

const code = (type: string) =>
  [...type].reduce((all, char) => all * 256 + char.charCodeAt(0), 0);
const PLACED = new Set(Object.values(INSIDE).flat().map(code));
const UNSUPPORTED = new Set(
  ["mvex", "trex", "moof", "traf", "trun", "stz2", "cmov"].map(code),
);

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

  let index: Span | undefined;
  const media: Span[] = [];
  for (let at = 0, parts = 0; at < size; parts++) {
    if (parts === MAX_PARTS) refuse("tooLarge");
    const view = await bytes(at, Math.min(at + 16, size));
    if (parts === 0 && (size < 8 || view.getUint32(4) !== code("ftyp"))) {
      refuse("notMp4");
    }
    const box = header(view, 0, size - at);
    const span = { start: at + box.head, end: at + box.size };
    if (box.type === "mdat") media.push(span);
    else if (box.type === "moov") {
      if (index) refuse("notMp4");
      if (box.size > MAX_INDEX) refuse("tooLarge");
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
  let left = placedBoxes(moov);
  const open = <Parent extends keyof typeof INSIDE>(box: Box, type: Parent) => {
    const inside = children(box, INSIDE[type]);
    left -= inside.count;
    return inside;
  };

  const { found, tracks } = open(moov, "moov");
  const movie = clock(need(found.mvhd));
  let pictures = 0;
  let sounds = 0;
  let tableMs = 0;
  let longestMs = movie.ms;
  for (const trak of tracks) {
    const track = open(trak, "trak").found;
    const edits = track.edts && open(track.edts, "edts").found.elst;
    const mdia = need(track.mdia);
    const inMedia = open(mdia, "mdia").found;
    const stbl = need(open(need(inMedia.minf), "minf").found.stbl);
    const tables = open(stbl, "stbl").found;

    const kind = u32(need(children(mdia, ["hdlr"]).found.hdlr), 8);
    if (kind === code("vide")) pictures += 1;
    if (kind === code("soun")) sounds += 1;

    const { scale, ms: headerMs } = clock(need(inMedia.mdhd));
    const samples = sampleCount(tables, media);
    const trackMs = (tableUnits(need(tables.stts), samples) * 1000) / scale;
    const edit = edits && editList(edits);
    const shownMs = [either(need(track.tkhd), 20, 28)]
      .concat(edit ? [edit.play, edit.wait + edit.play] : [])
      .map((units) => (units * 1000) / movie.scale);
    const lengths = [trackMs, headerMs, ...shownMs];
    // What is skipped at the start, and pictures shown late, only move a track.
    const skipped = edit?.skipped ?? 0;
    const moved = [skipped, latestShift(tables.ctts) - skipped];
    if (
      lengths.some((ms) => Math.abs(ms - trackMs) > SLACK_MS) ||
      moved.some((units) => (Math.abs(units) * 1000) / scale > SLACK_MS)
    ) {
      refuse("unclear");
    }
    tableMs = Math.max(tableMs, trackMs);
    longestMs = Math.max(longestMs, ...lengths);
  }
  if (left !== 0) refuse("damaged");
  if (pictures !== 1 || sounds > 1) refuse("unsupported");
  if (Math.abs(movie.ms - tableMs) > SLACK_MS) refuse("unclear");
  return longestMs;
}

/** How many boxes that matter the index holds, at any depth. */
function placedBoxes({ view, at, end }: Box): number {
  let count = 0;
  for (let i = at + 4; i + 4 <= end; i++) {
    const type = view.getUint32(i);
    if (!PLACED.has(type) && !UNSUPPORTED.has(type)) continue;
    // In front of a box's name is its size. Other text has none that fits.
    if (view.getUint32(i - 4) > end - at) continue;
    if (UNSUPPORTED.has(type)) refuse("unsupported");
    count += 1;
  }
  return count;
}

/** The boxes named, straight inside this one. Only a track may be there twice. */
function children<Name extends string>(parent: Box, names: readonly Name[]) {
  const found: { [name in Name]?: Box } = {};
  const tracks: Box[] = [];
  let count = 0;
  for (let at = parent.at; at < parent.end; ) {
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

/** How long the samples last together, from the table a player follows. */
function tableUnits(stts: Box, samples: number): number {
  const runs = rowsOf(stts, 8);
  let units = 0;
  let seen = 0;
  for (let run = 0; run < runs; run++) {
    const count = u32(stts, 8 + run * 8);
    const each = u32(stts, 12 + run * 8);
    seen += count;
    units += count * each;
    // Players read a time above this as one below zero.
    if (each > 0x7fffffff || !Number.isSafeInteger(units)) refuse("damaged");
  }
  return seen === samples ? units : refuse("damaged");
}

/** The most that any picture is shown later than its place in the table. */
function latestShift(ctts: Box | undefined): number {
  let latest = 0;
  for (let run = 0; ctts && run < rowsOf(ctts, 8); run++) {
    const shift = u32(ctts, 12 + run * 8);
    latest = Math.max(latest, version(ctts) ? shift | 0 : shift);
  }
  return latest;
}

/** An edit list may hold an empty start, and has one part at normal speed. */
function editList(elst: Box) {
  const word = version(elst) ? 8 : 4;
  const rows = rowsOf(elst, word * 2 + 4);
  const rowAt = (row: number) => {
    const at = 8 + row * (word * 2 + 4);
    if (u32(elst, at + word * 2) !== 0x10000) refuse("unclear");
    return { at, empty: u32(elst, at + word) === 0xffffffff };
  };
  if (rows !== 1 && rows !== 2) refuse("unclear");
  const part = rowAt(rows - 1);
  const wait = rows === 2 ? rowAt(0) : undefined;
  if (part.empty || wait?.empty === false) refuse("unclear");
  return {
    wait: wait ? either(elst, wait.at, wait.at) : 0,
    play: either(elst, part.at, part.at),
    skipped: either(elst, part.at + word, part.at + word),
  };
}

/** The time scale and length in a movie or media header. */
function clock(box: Box) {
  const scale = u32(box, version(box) ? 20 : 12);
  if (scale === 0) refuse("damaged");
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
