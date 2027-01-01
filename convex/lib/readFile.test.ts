import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  box,
  described,
  esds,
  type Movie,
  mp4,
  picture,
  sound,
  stsd,
} from "./mp4.setup";
import { readFile } from "./readFile";
import {
  answerWith,
  asked,
  bytes,
  ENDS,
  give,
  later,
  NOW,
  owner,
  type Part,
  type Say,
  SITE,
  setRow,
  setUpSite,
  status,
  store,
  t,
} from "./readFile.setup";
import { RESOURCE_FILES } from "./resources";

setUpSite();

const going = { run: 1, attempt: 1 };
type Run = Parameters<typeof readFile>[0]["runMutation"];
/** Every test has its own database, so this looks it up each time. */
const action = {
  get runMutation() {
    return t.mutation as Run;
  },
};
const readPart = (
  versionId: Id<"onboardingVersions">,
  part: Part = "file",
  attempt = going,
  endsAt = ENDS,
) => readFile(action, { versionId, part, ...attempt }, endsAt);

let videos = 0;
/** A video in Resources with its version. It has only a file, unless told. */
async function video(
  file: Uint8Array | null = mp4(),
  { extra = false, createdBy = owner } = {},
) {
  const name = `video-${++videos}`;
  if (file) store(name, file);
  const more = extra ? { captions: `${name}-vtt`, cover: `${name}-jpg` } : {};
  for (const key of Object.values(more)) store(key, new Uint8Array(50));
  const keys = { file: name, ...more };
  return await t.run(async (ctx) => {
    const base = { createdBy, updatedAt: NOW };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Other", roles: [], people: [] },
      ...keys,
      ...base,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title: name, resourceId, active: true },
      ...base,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title: name, bucket: "resources", resourceId },
      file: { key: name },
      captions: more.captions ? { key: more.captions } : undefined,
      cover: more.cover ? { key: more.cover } : undefined,
      createdBy,
      createdAt: NOW,
    });
    return { versionId, resourceId, key: name, ...more };
  });
}

/** An attempt for one part of a video is going on. */
const start = (
  { versionId }: { versionId: Id<"onboardingVersions"> },
  part: Part,
  key: string,
) => setRow(key, { ...going, versionId, part, endsAt: ENDS });
/** A video whose file is waiting to be read. */
async function waiting(file?: Uint8Array) {
  const made = await video(file);
  await start(made, "file", made.key);
  return made;
}
const read = async (file?: Uint8Array) =>
  await readPart((await waiting(file)).versionId);

describe("what it finds", () => {
  test("a video's etag, size and length", async () => {
    const file = mp4();
    const { key, versionId } = await waiting(file);
    expect(await readPart(versionId)).toEqual({
      etag: `etag-${key}`,
      size: file.length,
      lengthMs: 120_000,
    });
  });

  test("an etag as long as R2 makes them", async () => {
    const etag = `${"0123456789abcdef".repeat(2)}-10000`;
    answerWith((piece) => give(piece, { ETag: `"${etag}"` }));
    expect(await read()).toMatchObject({ etag, lengthMs: 120_000 });
  });

  test("captions and a cover: only the etag and size, in one request", async () => {
    const { versionId, ...keys } = await video(mp4(), { extra: true });
    for (const part of ["captions", "cover"] as const) {
      const key = keys[part] ?? "";
      await start({ versionId }, part, key);
      const found = await readPart(versionId, part);
      expect(found).toEqual({ etag: `etag-${key}`, size: 50 });
    }
    expect(asked).toHaveLength(2);
  });

  test.each<[string, string, Movie]>([
    ["too short", "tooShort", { tracks: [picture(9000)] }],
    ["too long", "tooLong", { tracks: [picture(0, { stts: [[3700, 1000]] })] }],
    [
      "sound settings in another box than their own",
      "unsupported",
      {
        tracks: [
          picture(120_000),
          sound(120_000, {
            holds: stsd(described("mp4a", box("free", esds()))),
          }),
        ],
      },
    ],
  ])(
    "only the reason when the video is refused: %s",
    async (_, reason, movie) => {
      expect(await read(mp4(movie))).toEqual({ reason });
    },
  );
});

describe("what it asks", () => {
  test("one piece at a time, with a ticket in the header only", async () => {
    const { key, versionId } = await waiting();
    await readPart(versionId);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]?.piece).toEqual({ key, first: 0, last: 0 });
    for (const [i, { url, request, piece }] of asked.entries()) {
      expect(url).toBe(`${SITE}/admin/resources/read`);
      expect(request.method ?? "GET").toBe("GET");
      expect(request.body).toBeUndefined();
      expect(request.redirect).toBe("manual");
      expect(request.headers).toEqual({
        Authorization: expect.stringMatching(/^Bearer [\da-f]{64}$/),
      });
      if (i > 0) expect(piece?.etag).toBe(`etag-${key}`);
    }
  });

  test("nothing without a site", async () => {
    vi.stubEnv("ADMIN_SITE_URL", undefined);
    expect(await read()).toEqual({ reason: "notSetUp" });
    expect(asked).toEqual([]);
  });

  test("nothing for an attempt that isn't the one going on", async () => {
    const { versionId } = await waiting();
    const other = { run: 1, attempt: 2 };
    expect(await readPart(versionId, "file", other)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("the reason for each other answer", () => {
  test("an empty file", async () => {
    expect(await read(new Uint8Array())).toEqual({ reason: "empty" });
    expect(asked).toHaveLength(1);
  });

  test.each<[Part, number]>([
    ["file", RESOURCE_FILES.video.max],
    ["captions", RESOURCE_FILES.captions.max],
    ["cover", RESOURCE_FILES.cover.max],
  ])("a file above the limit: %s", async (part, max) => {
    const made = await video(mp4(), { extra: true });
    const key = part === "file" ? made.key : (made[part] ?? "");
    await start(made, part, key);
    const sized = (size: number): Say => {
      return (piece) => give(piece, { "Content-Range": `bytes 0-0/${size}` });
    };
    answerWith(sized(max + 1));
    const reason = "overLimit";
    expect(await readPart(made.versionId, part)).toEqual({ reason });
    answerWith(sized(max));
    expect(await readPart(made.versionId, part)).not.toEqual({ reason });
  });

  test.each<[string, string, Say]>([
    ["412 later", "changedWhileReading", later(status(412))],
    [
      "another etag later",
      "changedWhileReading",
      later((piece) => give(piece, { ETag: '"other"' })),
    ],
    ["404", "missing", status(404)],
    [
      "no connection",
      "badAnswer",
      () => {
        throw new TypeError(`fetch to ${SITE} failed`);
      },
    ],
    ["200 with the whole file", "badAnswer", () => new Response("all of it")],
    [
      "200 with the piece",
      "badAnswer",
      (piece) => {
        const { body, headers } = give(piece);
        return new Response(body, { headers });
      },
    ],
    ["a redirect", "badAnswer", status(302, { Location: "https://a.example" })],
    ["403", "badAnswer", status(403)],
    ["412 to the first read", "badAnswer", status(412)],
    [
      "416 with a size",
      "badAnswer",
      status(416, { "Content-Range": "bytes */9" }),
    ],
    [
      "416 later",
      "badAnswer",
      later(status(416, { "Content-Range": "bytes */0" })),
    ],
    ["429", "badAnswer", status(429)],
    ["503", "badAnswer", status(503)],
    ["no etag", "badAnswer", (piece) => give(piece, { ETag: "" })],
    ["an empty etag", "badAnswer", (piece) => give(piece, { ETag: '""' })],
    ["a weak etag", "badAnswer", (piece) => give(piece, { ETag: 'W/"e"' })],
    [
      "an etag that is too long",
      "badAnswer",
      (piece) => give(piece, { ETag: `"${"e".repeat(61)}"` }),
    ],
    [
      "another piece",
      "badAnswer",
      (piece) => give(piece, { "Content-Range": "bytes 1-1/9" }),
    ],
    [
      "a piece past the end",
      "badAnswer",
      (piece) => give(piece, { "Content-Range": "bytes 0-0/0" }),
    ],
    [
      "a size that isn't known",
      "badAnswer",
      (piece) => give(piece, { "Content-Range": "bytes 0-0/*" }),
    ],
    [
      "another size later",
      "badAnswer",
      later((piece) =>
        give(piece, {
          "Content-Range": `bytes ${piece.first}-${piece.last}/99999999`,
        }),
      ),
    ],
    ["a byte too many", "badAnswer", bytes(1)],
    ["a byte too few", "badAnswer", later(bytes(-1))],
  ])("%s", async (_, reason, answer) => {
    answerWith(answer);
    expect(await read()).toEqual({ reason });
  });
});

describe("the body of an answer", () => {
  /** Has no end, and counts how often it is read. */
  const endless = (headers?: HeadersInit, code = 200) => {
    const count = { pulls: 0 };
    const pull = (to: ReadableStreamDefaultController) => {
      count.pulls += 1;
      to.enqueue(new Uint8Array(1));
    };
    const body = new ReadableStream({ pull }, { highWaterMark: 0 });
    return { count, answer: new Response(body, { status: code, headers }) };
  };

  test("is read no further than the first byte too many", async () => {
    let count = { pulls: 0 };
    answerWith((piece) => {
      const made = endless(give(piece).headers, 206);
      count = made.count;
      return made.answer;
    });
    expect(await read()).toEqual({ reason: "badAnswer" });
    expect(count.pulls).toBe(2);
    expect(asked[0]?.request.signal?.aborted).toBe(true);
  });

  test("isn't read at all when the headers are wrong", async () => {
    const { count, answer } = endless();
    answerWith(() => answer);
    expect(await read()).toEqual({ reason: "badAnswer" });
    expect(count.pulls).toBe(0);
    expect(asked[0]?.request.signal?.aborted).toBe(true);
  });
});

describe("a request", () => {
  /** Never answers, and ends only when it is broken off. */
  const never: Say = (_, { signal }) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("Aborted")));
    });
  /** Starts to answer, and then says nothing more. */
  const stalls: Say = (piece, { signal }) =>
    new Response(
      new ReadableStream({
        start: (to) => {
          signal?.addEventListener("abort", () =>
            to.error(new Error("Aborted")),
          );
        },
      }),
      { status: 206, headers: give(piece).headers },
    );

  test.each([
    ["no answer", never],
    ["half an answer", stalls],
  ])("is broken off after 30 seconds: %s", async (_, answer) => {
    answerWith(answer);
    const result = read();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(29_900);
    expect(asked[0]?.request.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toEqual({ reason: "timeout" });
    expect(asked[0]?.request.signal?.aborted).toBe(true);
  });

  test("is broken off at the attempt's end when that is sooner", async () => {
    answerWith(never);
    const { versionId } = await waiting();
    const result = readPart(versionId, "file", going, NOW + 10_000);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(9000);
    expect(asked[0]?.request.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toEqual({ reason: "timeout" });
  });

  test("isn't broken off again after its answer", async () => {
    expect(await read()).toHaveProperty("etag");
    await vi.advanceTimersByTimeAsync(30_000);
  });
});

describe("waiting for a ticket", () => {
  test("goes on while too many are open", async () => {
    const { versionId } = await waiting();
    const other = await video();
    await t.run(async (ctx) => {
      for (const hash of ["a", "b"]) {
        await ctx.db.insert("fileReadTickets", {
          ...{ hash, endsAt: NOW + 1500, versionId: other.versionId },
          ...{ part: "file", first: 0, last: 0, ...going, askedBy: owner },
        });
      }
    });
    // The shortest pause there can be.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    onTestFinished(() => random.mockRestore());
    const asks: number[] = [];
    const counted = {
      get runMutation() {
        asks.push(Date.now());
        return action.runMutation;
      },
    };
    let result: unknown;
    const attempt = { versionId, part: "file" as const, ...going };
    void readFile(counted, attempt, ENDS).then((found) => {
      result = found;
    });
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(100);
      expect(result).toMatchObject({ lengthMs: 120_000 });
    });
    expect(Date.now()).toBeGreaterThanOrEqual(NOW + 1500);
    const waits = asks.filter((at) => at < NOW + 1500);
    const pauses = waits.slice(1).map((at, i) => at - (waits[i] ?? 0));
    expect(pauses.length).toBeGreaterThan(1);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(250);
  });

  const busy = "busy" as const;
  const fails = Array.from({ length: 4 }, () => new Error("Too many at once"));
  /** What asking for a ticket gives first. After that all goes as it should. */
  test.each([
    ["four times in a row: goes on", fails, "found"],
    ["five times in a row: gives up", [...fails, fails[0]], "threw"],
    ["again after a busy answer: goes on", [...fails, busy, ...fails], "found"],
  ])("making one fails %s", async (_, answers, how) => {
    const { versionId } = await waiting();
    const left = [...answers];
    const crowded = {
      get runMutation() {
        const next = left.shift();
        if (!next) return action.runMutation;
        return async () => {
          if (next !== busy) throw next;
          return next as never;
        };
      },
    };
    let result: unknown;
    void readFile(crowded, { versionId, part: "file", ...going }, ENDS).then(
      () => {
        result = "found";
      },
      () => {
        result = "threw";
      },
    );
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      expect(result).toBe(how);
    });
  });
});
