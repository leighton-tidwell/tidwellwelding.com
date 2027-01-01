import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import * as paperTurn from "../paperTurn";
import schema from "../schema";
import * as signedCopies from "../signedCopies";
import * as signedCopyPdf from "../signedCopyPdf";
import * as signedFileCheck from "../signedFileCheck";
import { person, setup, type T } from "../testing.setup";
import * as signing from "./signing";
import * as signSwitches from "./signSwitches";

const { saveConsent, signerEvidence } = signing;

const MINUTE = 60 * 1000;
const NAME = "Wanda Exámple";
const NEW_NAME = "Wanda Placeholder";
const EMAIL = "wanda@example.com";
const PASSWORD = "made-up-password-for-tests";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 2, 15, 16));
});
afterEach(() => {
  vi.useRealTimers();
});

/** Moves the clock on, so that no two steps happen at once */
function later(): number {
  vi.setSystemTime(Date.now() + MINUTE);
  return Date.now();
}

/** Sends somebody a link, by somebody who isn't asked for their password. */
async function prepareLink(
  t: T,
  args: { token: string; userId: Id<"adminUsers"> },
) {
  const link = await t.mutation(internal.people.prepareLink, args);
  if (!("link" in link)) throw new Error("no link");
  return link;
}

/** The owner, and Wanda, whom the owner invited (twice if asked) and gave a
 * task. */
async function start(inviteAgain = false) {
  const t = setup();
  const owner = await person(t, "owner");

  /** Sets Wanda's password with the token from a link, and signs in. */
  async function join(token: string) {
    const passwordSetAt = later();
    await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
    return { passwordSetAt, ...(await signIn()) };
  }
  async function signIn() {
    const sessionStartedAt = later();
    const login = { email: EMAIL, password: PASSWORD };
    const { token } = await t.mutation(api.auth.login, login);
    if (!token) throw new Error("no sign-in for Wanda");
    return { sessionStartedAt, token };
  }
  async function rename(name: string, userId = id) {
    later();
    await t.mutation(api.people.setName, { token: owner.token, userId, name });
  }
  /** Wanda's account, and the one session of whoever is asked for. */
  const rows = (sessionOf: Id<"adminUsers">) =>
    t.run(async (ctx) => {
      const user = await ctx.db.get(id);
      const session = await ctx.db
        .query("adminSessions")
        .withIndex("by_user", (q) => q.eq("userId", sessionOf))
        .unique();
      if (!user || !session) throw new Error("a row is missing");
      return { user, session };
    });
  /** What the rows say now. */
  async function evidence(
    typed = NAME,
    sessionOf = id,
    task = { userId: id, assignedAt },
  ) {
    const { user, session } = await rows(sessionOf);
    return await t.run((ctx) =>
      signerEvidence(ctx, user, session, task, typed),
    );
  }

  const invitedAt = later();
  const invite = {
    email: EMAIL,
    name: NAME,
    role: "employee" as const,
    workType: "contractor" as const,
  };
  const { userId: id, link } = await t.mutation(internal.people.prepareInvite, {
    token: owner.token,
    ...invite,
  });
  const again = { token: owner.token, userId: id };
  // The next link to her may only go out after a while.
  if (inviteAgain) vi.setSystemTime(Date.now() + 15 * MINUTE);
  const used = inviteAgain ? await prepareLink(t, again) : { link };
  const joined = await join(tokenIn(used.link));
  const assignedAt = later();
  /** As if her first password were older than the audit log. */
  const forgetFirstPassword = () =>
    t.run(async (ctx) => {
      const log = await ctx.db.query("auditLog").collect();
      const hers = log.filter((row) => row.targetId === id);
      const set = hers.find((row) => row.action === "user.password.set");
      if (!set) throw new Error("the row is missing");
      await ctx.db.delete(set._id);
    });
  const steps = { join, signIn, rename, forgetFirstPassword };
  return { t, owner, id, invitedAt, ...joined, ...steps, rows, evidence };
}

const tokenIn = (link: string) => new URL(link).searchParams.get("token") ?? "";

/** Every file that could be backend code or the site's, but no tests. The
 * file's own name says whether it is one, not its folder's. */
const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(
      [
        "../**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "../../src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
      {
        query: "?raw",
        import: "default",
        eager: true,
        exhaustive: true,
      } as { query: "?raw"; import: "default"; eager: true },
    ),
  ).filter(([file]) => !/\.test\.tsx?$/.test(file)),
);
/** The code that can run in the backend: its own, and src/lib, which it imports.
 * Without comments, which may use any word. A text that holds a comment's first
 * characters, such as "image/*", starts none. */
const withoutComments = (text: string) =>
  text.replace(
    /("(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g,
    (_, string = "") => string,
  );
const backend = Object.fromEntries(
  Object.entries(sources)
    .filter(
      ([file]) =>
        !/^\.\.\/(\.\.\/src\/(?!lib\/)|_generated\/)|\.setup\.ts$/.test(file),
    )
    .map(([file, text]) => [file, withoutComments(text)]),
);
const backendWith = (form: RegExp) =>
  Object.keys(backend)
    .filter((file) => form.test(backend[file] ?? ""))
    .sort();
const filesNaming = (word: string) =>
  Object.keys(sources)
    .filter((file) => sources[file]?.includes(word))
    .sort();
/** What these files import from outside them: a package by its name, a file by
 * its path, and "?" for an import that doesn't say which. */
function importedBy(files: Record<string, string>): string[] {
  const at = (path: string, from = "file:///convex/lib/") =>
    new URL(path, from).href;
  const own = Object.keys(files).map((file) => at(file));
  const read = new Set([...own, ...own.map((at) => at.replace(/\.\w+$/, ""))]);
  const form =
    /(?<![.\w$])(?:from\s*|(?:import|require)\s*\(?\s*)(["'`])(.*?)\1|\bimport\s*\(|\brequire\b(?!\s+\w)/g;
  const found = Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(form)].map(([, , to = "?"]) =>
      to.startsWith(".") ? at(to, at(file)) : to,
    ),
  );
  return [...new Set(found.filter((to) => !read.has(to)))]
    .map((to) => to.replace("file:///", ""))
    .sort();
}

test("growOnly.ts names tables, and does nothing with them", () => {
  const list = /^export const GROW_ONLY = \[(\s*"\w+",)+\s*\] as const;$/;
  expect(backend["./growOnly.ts"]?.trim()).toMatch(list);
});

/** All the files one imports and the internal functions it names. */
const uses = (file: string) => [
  ...[...(sources[file] ?? "").matchAll(/\b(from|import)\b[\s(]*"(.*?)"/g)].map(
    ([, , path]) => path,
  ),
  ...(sources[file]?.match(/\binternal\b[\w.[\]"]*/g) ?? []),
];

describe("signing has no switch, and nothing can turn W-9s on", () => {
  test("no code asks for a switch, and no text says that signing is off", () => {
    for (const word of ["signingOn", "signingIsOn", "signingOff"]) {
      expect(filesNaming(word), word).toEqual([]);
    }
    const off = /\bsigning(\s+here)?\s+(is|was)\s+(turned\s+)?(off|paused)\b/i;
    for (const said of [
      "Signing is off, so nothing was given.",
      "Signing here is paused.",
      "while signing\n  is turned off",
    ]) {
      expect(said).toMatch(off);
    }
    const saying = Object.entries(sources)
      .filter(([, text]) => off.test(withoutComments(text)))
      .map(([file]) => file);
    expect(saying).toEqual([]);
  });

  // The slice that adds the one function that may changes this test.
  test("no backend code writes the switch", () => {
    // It is the only one there is.
    const { fields } = schema.tables.signSettings.validator;
    expect(Object.keys(fields).sort()).toEqual([
      "updatedAt",
      "updatedBy",
      "w9On",
    ]);
    // The tests here search all the backend's code: what it imports is in
    // `backend` too, but for the packages and the generated files listed here.
    expect(importedBy(backend)).toEqual([
      "@ai-sdk/anthropic",
      "@convex-dev/agent/convex.config.js",
      "@convex-dev/rate-limiter",
      "@convex-dev/rate-limiter/convex.config.js",
      "@convex-dev/resend",
      "@convex-dev/resend/convex.config.js",
      "@pdf-lib/fontkit",
      "@react-pdf/renderer",
      "ai",
      "convex-helpers/validators",
      "convex/_generated/api",
      "convex/_generated/dataModel",
      "convex/_generated/server",
      "convex/server",
      "convex/values",
      "node:zlib",
      "pdf-lib",
      "react",
      "resend",
      "zod",
    ]);
    // Of src/lib, convex/ itself imports these.
    const inConvex = Object.fromEntries(
      Object.entries(backend).filter(([file]) => !file.includes("/src/")),
    );
    const ofSite = importedBy(inConvex).filter((to) => to.startsWith("src/"));
    expect(ofSite).toEqual([
      "src/lib/business",
      "src/lib/signed-pdf/check-page-texts",
      "src/lib/signed-pdf/finish-signed-pdf",
      "src/lib/signed-pdf/limits",
      "src/lib/signed-pdf/page-texts",
      "src/lib/signed-pdf/sample-band",
      "src/lib/signed-pdf/signature-page",
      "src/lib/signed-pdf/upload-problems",
      "src/lib/signed-pdf/upload-rules",
    ]);
    for (const [code, outside] of [
      ['export { x } from "../../scripts/x"', "scripts/x"],
      ['import { x } from "../../src/x"', "src/x"],
      ['import "./x.setup"', "convex/lib/x.setup"],
      ['import { x } from "./x.test"', "convex/lib/x.test"],
      ['import { x } from "../_generated/x"', "convex/_generated/x"],
      ['await import("../../tax/x")', "tax/x"],
      ['const x = require("../../tax/x")', "tax/x"],
      ['import { x } from "@/x"', "@/x"],
      ["await import(x)", "?"],
    ] as const) {
      const files = { "./a.ts": `import "../b"; ${code}`, "../b.tsx": "" };
      expect(importedBy(files), code).toEqual([outside]);
    }
    // A search finds a name only as it is written, so no letter, digit or "_"
    // is written as its number.
    const numbered = /\\(u00|u\{0*|x)(3\d|[46][1-9a-f]|[57][\da]|5f)/i;
    for (const form of ["\\u0053ign", "sign\\x53", "sign\\u{53}ettings"]) {
      expect(form).toMatch(numbered);
    }
    const all = Object.keys(sources);
    expect(all.filter((file) => numbered.test(sources[file] ?? ""))).toEqual(
      [],
    );
    const texts = "a(`image/*`); b(`*/`); // c";
    expect(withoutComments(texts)).toBe("a(`image/*`); b(`*/`); ");

    const allowed = ["../schema.ts", "./signSwitches.ts"];
    // lock.setup.ts is for tests only.
    const naming = ["../lock.setup.ts", ...allowed];
    expect(filesNaming("signSettings")).toEqual(naming);
    // A replace with a pattern is one on text.
    const write = /\b(insert|patch|delete)\b|\breplace\b(?!\(\/)/;
    for (const form of ["const { patch } = ctx.db", 'ctx.db["patch"](id)']) {
      expect(form).toMatch(write);
    }
    // The two writes there, once each, add a consent wording and a signature.
    const rest = sources["./signing.ts"]
      ?.replace('ctx.db.insert("signConsents", ', "")
      .replace('ctx.db.insert("signRecords", ', "");
    expect(rest).not.toMatch(write);
    expect(sources["./signSwitches.ts"]).not.toMatch(write);
  });

  test("the helpers are not public functions", () => {
    // Only these: one that gave out the switch's row would let other code
    // write it. `ownRecord` gives out a signature: "only paperState.ts gets a
    // signature from signing.ts ..." holds who asks it.
    expect(Object.keys(signing).sort()).toEqual([
      "FILE_CHANGED",
      "ownRecord",
      "passwordCheckedAt",
      "prepareSignature",
      "requireOnPages",
      "requireOpened",
      "requirePaper",
      "requireReadyToSign",
      "requireSignedCopy",
      "requireTypedName",
      "saveConsent",
      "saveSignature",
      "signerEvidence",
    ]);
    expect(Object.keys(signSwitches).sort()).toEqual([
      "requireW9CanBeSigned",
      "w9CanBeSigned",
    ]);
    for (const [name, exported] of Object.entries({
      ...signing,
      ...signSwitches,
    })) {
      expect(exported, name).not.toHaveProperty("isPublic");
      expect(exported, name).not.toHaveProperty("isInternal");
    }
    // The job for the lasting copy has functions, and all of them are internal.
    const job = Object.entries({ ...signedCopies, ...signedCopyPdf });
    const having = (property: string) =>
      job.filter(([, made]) => property in Object(made)).map(([name]) => name);
    expect(having("isPublic")).toEqual([]);
    expect(having("isInternal").sort()).toEqual([
      ...["keep", "load", "make", "note", "start", "sweep"],
    ]);
  });
});

describe("signVersions and signOpens", () => {
  test("only `open` in papers.ts adds an opening, and nothing else writes them", () => {
    // "no backend code writes the switch" holds that signing.ts adds only
    // consent wording and signatures.
    const allowed = ["../schema.ts", "./growOnly.ts", "./signing.ts"];
    // signedCopies.ts, starterTasks.ts and paperTrial.ts read one. What the
    // first writes is held below, the second in starterTasks.test.ts and the
    // third in paperGiving.test.ts. onboardingCatalog.ts adds one with the
    // document it belongs to. paperState.ts reads the edition's words to show
    // them, and writes nothing (see below). onboardingAssign.ts reads one for
    // the lists, and paperUpload.ts an edition's name. What both write is held
    // below too.
    expect(filesNaming("signVersions")).toEqual([
      "../lock.setup.ts", // For tests only.
      "../paperState.ts",
      "../paperUpload.ts",
      "../schema.ts",
      "../signedCopies.ts",
      "../starterTasks.ts",
      "./growOnly.ts",
      "./onboardingAssign.ts",
      "./onboardingCatalog.ts",
      "./onboardingUsualLists.ts",
      "./paperTrial.ts",
      "./signing.ts",
    ]);
    expect(
      sources["./onboardingUsualLists.ts"]?.match(/.*signVersions.*/g),
    ).toEqual(['      .query("signVersions")']);
    const catalog = sources["./onboardingCatalog.ts"] ?? "";
    expect(catalog.match(/.*signVersions.*/g)).toEqual([
      '  await ctx.db.insert("signVersions", {',
    ]);
    // Also one without a dot in front, such as `const { patch } = ctx.db`.
    const write = /\b(insert|patch|replace|delete)\b.*/g;
    // An upload writes only drafts and its own row.
    expect(sources["../paperUpload.ts"]?.match(write)).toEqual([
      "patch(row._id, { ...cleared, ...one });",
      'insert("signUploads", one);',
      "delete(_id);",
      "delete(storageId);",
      'insert("signDrafts", {',
      "patch(old._id, {",
    ]);
    const opening = ["../papers.ts", ...allowed];
    expect(filesNaming("signOpens")).toEqual(opening);
    expect(sources["../papers.ts"]?.match(write)).toEqual([
      'insert("signOpens", {',
    ]);
    expect(sources["./onboardingAssign.ts"]?.match(write)).toEqual([
      "patch(assignmentId, {",
      'insert("onboardingAssignments", {',
      "patch(assignmentId, { versionId, startedAt: Date.now() });",
    ]);
    // Nor does other code name the module, so none calls its two steps. A name
    // for the module comes after one of these; a variable of that name doesn't.
    const module = /[."'`/{,]\s*papers\b/;
    expect(backendWith(module)).toEqual(["../papers.ts"]);
    for (const code of [
      "internal.papers.release",
      'internal["papers"].release',
      "const { papers } = internal",
      "const { signing, papers } = internal",
      'import { release } from "./papers"',
    ]) {
      expect(code).toMatch(module);
    }
  });

  test("only `keep` in signedCopies.ts adds a finished file, and nothing changes or removes one", () => {
    // What signedCopies.ts writes is held by the test after this one.
    // testHolders.setup.ts is for tests only.
    expect(filesNaming("signFiles")).toEqual([
      "../schema.ts",
      "../signedCopies.ts",
      "../signedFileCheck.ts",
      "../testHolders.setup.ts",
      "../uploads.ts",
      "./growOnly.ts",
    ]);
    const [, keep] =
      sources["../signedCopies.ts"]?.split("const keep = ") ?? [];
    // Up to its own end, so a function after it doesn't count as `keep`.
    expect(keep?.split("\n});")[0]).toContain('insert("signFiles", ');
    const keeping = Object.keys(sources).filter((file) =>
      /\bsignedCopies\b\W+keep\b/.test(sources[file] ?? ""),
    );
    expect(keeping).toEqual(["../signedCopyPdf.ts"]);
    // Another file could take `keep` out of the module first, so the files that
    // name the module are held too. paperState.ts takes only `finishedFile` and
    // `isCopyStopped`, to say whether the copy is ready or no longer being made,
    // and paperTurn.ts only plans a `start`.
    expect(filesNaming("signedCopies")).toEqual([
      "../_generated/api.d.ts",
      "../crons.ts",
      "../paperState.ts",
      "../paperTurn.ts",
      "../schema.ts",
      "../signedCopies.ts",
      "../signedCopyOpens.ts",
      "../signedCopyPdf.ts",
      "../signedFileCheck.ts",
      "../signing.ts",
    ]);
    expect(sources["../uploads.ts"]).not.toMatch(/\b(insert|patch|replace)\b/);
    // The file itself: only the two cleanups there remove one or list them all,
    // the job that loads a paper removes the one it just stored, and a draft
    // that is thrown away takes its file along if nothing else has it.
    // Others add, read and link to files, and say that an ID is a file's.
    const other =
      /\bstorage\b(?!\s*\.\s*(get|getUrl|store|generateUploadUrl)\()(?!["'`])|\[\s*["'`]storage["'`]/;
    const removers = [
      "../paperLoading.ts",
      "../paperUpload.ts",
      "../uploads.ts",
    ];
    expect(backendWith(other)).toEqual(removers);
    // The rest of the site's code too, and with nothing taken out as a comment.
    const removes =
      /\bstorage\b\s*(\?\.|\.)\s*delete\b|\bstorage\s*(\?\.)?\s*\[|\bdelete\b[^;]*=[^;]*\bstorage\b|\[\s*["'`]storage["'`]/;
    const removing = Object.keys(sources).filter((file) =>
      removes.test(sources[file] ?? ""),
    );
    expect(removing).toEqual(removers);
    expect(sources["../paperLoading.ts"]?.match(/.*\bdelete\b.*/g)).toEqual([
      "    await ctx.storage.delete(storageId);",
    ]);
    const named =
      /(?<!(v\.id\(|Id<|normalizeId\(|\bsystem\.get\()\s*)["'`]_storage["'`]/;
    expect(backendWith(named)).toEqual(["../uploads.ts"]);
    expect(sources["../uploads.ts"]?.match(/\bdelete\b\W/g)).toHaveLength(2);
  });

  test("the job for the lasting copy adds only its own row and the finished file's, changes only its own, and removes nothing", () => {
    const naming = [
      "../lateCopyEmails.ts",
      "../paperState.ts",
      "../paperTurn.ts",
      "../schema.ts",
      "../signedCopies.ts",
      "../signedCopyOpens.ts",
      "../signedCopyPdf.ts",
      "../signedFileCheck.ts", // Only reads it: "the daily check adds ..." below.
    ];
    expect(filesNaming("signCopyJobs")).toEqual(naming);
    const write = /\b(insert|patch|replace|delete)\b|db\[|Object\.values/;
    let rest = sources["../signedCopies.ts"] ?? "";
    for (const [form, times] of [
      ['ctx.db.insert("signCopyJobs", ', 1],
      ['ctx.db.insert("signFiles", ', 1],
      ["ctx.db.patch(jobId, ", 7],
    ] as const) {
      const parts = rest.split(form);
      expect(parts, form).toHaveLength(times + 1);
      rest = parts.join("");
    }
    expect(rest).not.toMatch(write);
    expect(sources["../signedCopyPdf.ts"]).not.toMatch(write);
    // The email about a late copy only reads the job: it writes rows of its own.
    let email = sources["../lateCopyEmails.ts"] ?? "";
    for (const [form, times] of [
      ['ctx.db.insert("lateCopyEmails", ', 1],
      ["ctx.db.patch(row._id, { takenAt: now })", 1],
      ["ctx.db.patch(row._id, { sentAt: Date.now() })", 1],
    ] as const) {
      const parts = email.split(form);
      expect(parts, form).toHaveLength(times + 1);
      email = parts.join("");
    }
    expect(email).not.toMatch(write);
    expect(filesNaming("lateCopyEmails")).toEqual([
      "../_generated/api.d.ts",
      "../crons.ts",
      "../lateCopyEmails.ts",
      "../schema.ts",
    ]);
    // `jobId` has to be a job's ID, never a signature's under that name. It is a
    // function's own argument, which Convex checks against the validator in the
    // first line or, for `giveMoreTries`, in the one mutation that calls it, or the ID
    // of a row just added or read from that table. Every line that names it is here.
    const jobIds = sources["../signedCopies.ts"]?.match(/.*\bjobId\b.*/g);
    expect(jobIds?.map((line) => line.trim())).toEqual([
      'const job = { jobId: v.id("signCopyJobs") };',
      'const jobId = await ctx.db.insert("signCopyJobs", row);',
      "jobId,",
      "handler: async (ctx, { jobId, tries }) => {",
      "const row = await ctx.db.get(jobId);",
      "await ctx.db.patch(jobId, { waits: undefined });",
      'console.error("Signed copy stopped", jobId);',
      "await ctx.db.patch(jobId, { waits: true });",
      "const isFirst = (await firstWaiting(ctx))?._id === jobId;",
      "await ctx.db.patch(jobId, {",
      "jobId,",
      "const run = { jobId, turn };",
      "handler: async (ctx, { jobId }) => {",
      "const row = await ctx.db.get(jobId);",
      "handler: async (ctx, { jobId, turn, ...file }) => {",
      'console.error("Signed copy dropped", jobId, why);',
      "const row = await ctx.db.get(jobId);",
      "await ctx.db.patch(jobId, {",
      "handler: async (ctx, { jobId, turn, problem }) => {",
      "const row = await ctx.db.get(jobId);",
      "if (row && row.doneAt === undefined) await ctx.db.patch(jobId, { problem });",
      'jobId: Id<"signCopyJobs">,',
      "const row = await ctx.db.get(jobId);",
      "await ctx.db.patch(jobId, { tries, problem: undefined });",
      "jobId,",
      "const jobId = row._id;",
      "await ctx.db.patch(jobId, { wrongFileAt });",
      "jobId: _id,",
    ]);
    // A helper elsewhere could do it for them, with the ID of the signature they
    // hold. So these are all the files the two import and the functions they call.
    expect(uses("../signedCopies.ts")).toEqual([
      "convex/values",
      "./_generated/api",
      "./_generated/dataModel",
      "./lib/server",
      "./paperTurn",
      "internal",
      "internal.signedCopies.start",
      "internal.signedCopies.start",
      "internal.signedCopyPdf.make",
      "internal.signedCopies.start",
      "internal.signedCopies.start",
    ]);
    expect(uses("../signedCopyPdf.ts")).toEqual([
      "convex/values",
      "../src/lib/signed-pdf/finish-signed-pdf",
      "../src/lib/signed-pdf/page-texts",
      "./_generated/api",
      "./_generated/dataModel",
      "./lib/server",
      "./paperTurn",
      "./signedCopies",
      "internal",
      "internal.signedCopies.load",
      "internal.signedCopies.keep",
      "internal.signedCopies.note",
    ]);
    // Only the mutation that saves a signature adds a job.
    const queueing = ["../signedCopies.ts", "../signing.ts"];
    expect(filesNaming("queueCopy")).toEqual(queueing);
    expect(sources["../signing.ts"]?.match(/queueCopy\(/g)).toHaveLength(1);
  });

  test("the turn writes only its own row, starts only a copy that waits, and only the four that make a file use it", () => {
    const own = "../paperTurn.ts";
    expect(filesNaming("paperTurns")).toEqual([own, "../schema.ts"]);
    let rest = sources[own] ?? "";
    for (const [form, times] of [
      ['ctx.db.insert("paperTurns", ', 1],
      ["ctx.db.patch(row._id, ", 3],
    ] as const) {
      const parts = rest.split(form);
      expect(parts, form).toHaveLength(times + 1);
      rest = parts.join("");
    }
    const write =
      /\b(insert|patch|replace|delete|storage)\b|db\[|Object\.values/;
    expect(rest).not.toMatch(write);
    // `row` is never another table's row under that name.
    const rows = sources[own]?.match(/.*\b(const|let|var) row\b.*/g);
    expect(new Set(rows?.map((line) => line.trim()))).toEqual(
      new Set(['const row = await ctx.db.query("paperTurns").first();']),
    );
    expect(uses(own)).toEqual([
      "convex/values",
      "./_generated/api",
      "./lib/server",
      "internal",
      "internal.paperTurn.expire",
      "internal.signedCopies.start",
      "internal.paperTurn.begin",
      "internal.paperTurn.end",
      "internal.paperTurn.end",
    ]);
    expect(backend[own]).not.toMatch(/\b(api|anyApi)\b(?!")/);
    const having = (property: string) =>
      Object.entries(paperTurn)
        .filter(([, made]) => property in Object(made))
        .map(([name]) => name);
    expect(having("isPublic")).toEqual([]);
    expect(having("isInternal").sort()).toEqual(["begin", "end", "expire"]);
    // A person takes it only in the three that check who asks.
    const people = [
      "../paperLook.ts",
      "../paperPublishing.ts",
      own,
      "../paperUpload.ts",
    ];
    expect(filesNaming("takeTurnNow")).toEqual(people);
    expect(filesNaming("takeTurn(")).toEqual([own, "../signedCopies.ts"]);
    const working = [
      "../paperCleaning.ts",
      "../paperSample.ts",
      own,
      "../signedCopyPdf.ts",
    ];
    expect(filesNaming("duringTurn")).toEqual(working);
    expect(filesNaming("internal.paperTurn")).toEqual([own]);
  });

  test("the daily check adds and changes only its own row, removes nothing, and only the clock starts it", () => {
    const own = "../signedFileCheck.ts";
    // signedCopyOpens.ts only reads the last one: "opening a signed copy writes
    // only ..." holds that it changes no row.
    const reader = "../signedCopyOpens.ts";
    const naming = ["../schema.ts", reader, own];
    expect(filesNaming("signedFileChecks")).toEqual(naming);
    expect(filesNaming("signedFileCheck")).toEqual([
      "../_generated/api.d.ts",
      "../crons.ts",
      ...naming,
    ]);
    let rest = sources[own] ?? "";
    for (const form of [
      'ctx.db.insert("signedFileChecks", ',
      "ctx.db.patch(checkId, ",
    ]) {
      const parts = rest.split(form);
      expect(parts, form).toHaveLength(2);
      rest = parts.join("");
    }
    const write = /\b(insert|patch|replace|delete)\b|db\[|Object\.values/;
    expect(rest).not.toMatch(write);
    expect(sources["./storedFile.ts"]).not.toMatch(write);
    // `checkId` is never another row's ID under that name.
    const checkIds = sources[own]?.match(/.*\bcheckId\b.*/g);
    expect(checkIds?.map((line) => line.trim())).toEqual([
      'const checkId = await ctx.db.insert("signedFileChecks", {',
      '...{ checkId, part: "documents", cursor: null },',
      'checkId: v.id("signedFileChecks"),',
      "handler: async (ctx, { checkId, part, cursor }) => {",
      "if (check?._id !== checkId || check.finishedAt) return null;",
      "await ctx.db.patch(checkId, {",
      "...{ checkId, part: next },",
    ]);
    expect(uses(own)).toEqual([
      "convex/server",
      "convex/values",
      "./_generated/api",
      "./_generated/dataModel",
      "./_generated/server",
      "./lib/server",
      "./lib/storedFile",
      "./signedCopies",
      "internal",
      "internal.signedFileCheck.step",
      "internal.signedFileCheck.step",
    ]);
    expect(backend[own]).not.toMatch(
      /\bconsole\b|\b(mutation|action|query)\(\{/,
    );
    expect(backend[own]).not.toMatch(/\b(api|anyApi)\b(?!")/);
    // Asked of the functions themselves, whatever name their builder has here.
    const having = (property: string) =>
      Object.entries(signedFileCheck)
        .filter(([, made]) => property in Object(made))
        .map(([name]) => name);
    expect(having("isPublic")).toEqual([]);
    expect(having("isInternal").sort()).toEqual(["start", "step"]);
  });

  test("no backend code takes an ID of any table, and the job calls no public function", () => {
    const general =
      /\b(TableNames|GenericId|TableNamesInDataModel|keyof\s+DataModel)\b|\bas\s+(any|never|Id)\b|\bany\b(?=\s*[>[\]{,;)=|])/;
    // It hands a document to react-pdf.
    expect(backendWith(general)).toEqual(["../pdfLayout.tsx"]);
    // Bytes for Web Crypto, and a customer just read by its own ID.
    expect(backendWith(/\bas\s+unknown\b/)).toEqual(["../auth.ts"]);
    expect(backendWith(/\bas\s+Doc\b/)).toEqual(["./customers.ts"]);
    // An estimate, and what a row in the audit log was before and after.
    const anything = ["../estimate.ts", "../quotes.ts", "../schema.ts"];
    expect(backendWith(/\bv\s*\.\s*any\b/)).toEqual(anything);
    // What it gives can pass for any type. An estimate's schema checks it.
    const parsing = /\bJSON\b(?!\s*\.\s*stringify\b)/;
    expect(backendWith(parsing)).toEqual(["../estimate.ts"]);
    // These are comments, so looked for in the whole text.
    const unchecked = Object.keys(backend).filter((file) =>
      /@ts-(ignore|expect-error|nocheck)/.test(sources[file] ?? ""),
    );
    expect(unchecked).toEqual([]);
    for (const file of ["../signedCopies.ts", "../signedCopyPdf.ts"]) {
      expect(backend[file], file).not.toMatch(/\b(api|anyApi)\b(?!")/);
    }
  });

  test("a job holds no name, nothing typed, no file's ID and no error's text", () => {
    const { fields } = schema.tables.signCopyJobs.validator;
    expect(Object.keys(fields).sort()).toEqual([
      "doneAt",
      "problem",
      "queuedAt",
      "recordId",
      "startedAt",
      "tries",
      "waits",
      "wrongFileAt",
    ]);
    const kinds = fields.problem.members.map(({ kind }) => kind);
    expect(new Set(kinds)).toEqual(new Set(["literal"]));
  });

  test("they hold these fields only: no token, its hash, key or fingerprint", () => {
    const { signVersions, signOpens } = schema.tables;
    expect(Object.keys(signVersions.validator.fields).sort()).toEqual([
      "act",
      "consentSha256",
      "consentVersion",
      "editionDate",
      "editionLabel",
      "pages",
      "statement",
      "versionId",
    ]);
    expect(Object.keys(signOpens.validator.fields).sort()).toEqual([
      "assignmentId",
      "releasedAt",
      "sessionId",
      "userId",
      "versionId",
    ]);
    expect(signOpens.validator.fields.sessionId.tableName).toBe(
      "adminSessions",
    );
  });
});

describe("signRecords and signCorrections", () => {
  // An ID is all it takes to change a row, so naming the table isn't the only
  // way in. An ID of a signature comes from one of these tables, the field that
  // points at one, or `saveSignature`. Only ./signing.ts may name all of them,
  // ../signing.ts, ../signedCopies.ts and ../signedFileCheck.ts only some. "no
  // backend code writes the switch" holds that ./signing.ts only adds, "the job
  // for the lasting copy adds ..." that ../signedCopies.ts changes no signature,
  // and "the daily check ..." the same for ../signedFileCheck.ts. Whatever calls
  // saveSignature has to be added here, and must not change a row either: that
  // convex/signing.ts doesn't is held by "no code changes or removes a check" in
  // its own test.
  test("no code can get a row's ID to change or remove it", () => {
    const allowed = ["../schema.ts", "./signing.ts"];
    expect(filesNaming("oldRecordId")).toEqual(allowed);
    const withList = ["../schema.ts", "./growOnly.ts", "./signing.ts"];
    expect(filesNaming("signCorrections")).toEqual(withList);
    // schema.ts only says who adds the rows, and ../signing.ts gives back an ID.
    // ../paperWithdrawing.ts only counts the signatures on a file: "the
    // withdrawing job adds ..." in signPapers.test.ts holds that it only adds.
    // ../signedCopyOpens.ts names it in the type of a row it is handed, to find
    // who opened that copy: "opening a signed copy writes only ..." holds that it
    // changes no row.
    const withCaller = ["../schema.ts", "../signing.ts", "./signing.ts"];
    for (const name of ["saveSignature", "releaseId"]) {
      expect(filesNaming(name), name).toEqual(withCaller);
    }
    expect(filesNaming("signRecords")).toEqual([
      "../paperWithdrawing.ts",
      "../schema.ts",
      "../signedCopies.ts",
      "../signedCopyOpens.ts",
      "../signedFileCheck.ts",
      "../signing.ts",
      "../testHolders.setup.ts", // For tests only.
      "./growOnly.ts",
      "./signing.ts",
    ]);
    expect(sources["../schema.ts"]).not.toMatch(/\bctx\b/);

    // The fields that hold the ID of a row that may only be added. The files
    // that name them, or their table, are the ones above, and ../uploads.ts for
    // signFiles (see below).
    const fields = Object.entries(schema.tables).flatMap(
      ([table, { validator }]) =>
        [...JSON.stringify(validator).matchAll(/"tableName":"(sign\w+)"/g)].map(
          ([, to]) => `${table} to ${to}`,
        ),
    );
    expect(fields.sort()).toEqual([
      "lateCopyEmails to signCopyJobs",
      "signChecks to signOpens",
      "signCopyJobs to signRecords",
      "signCorrections to signRecords",
      "signFiles to signRecords",
      "signRecords to signRecords",
      "signedFileChecks to signFiles",
    ]);

    // The cleanup reads signFiles, but never the ID of a signature in it.
    expect(sources["../uploads.ts"]).not.toMatch(
      /recordId|db\.delete|db\[|Object\.values/,
    );

    // A loop over every table would name none of them.
    const path = /\/schema(\.js|\.ts)?["'`]/;
    const importing = Object.keys(sources).filter((file) =>
      path.test(sources[file] ?? ""),
    );
    expect(importing.sort()).toEqual([
      "../_generated/dataModel.d.ts",
      "../lock.setup.ts", // For tests only.
      "../testing.setup.ts",
    ]);
  });

  test("only one internal function can sign, and only papers.ts calls it", () => {
    expect(sources["./signing.ts"]).toContain("await requireReadyToSign(");
    expect(filesNaming("requireReadyToSign")).toEqual(["./signing.ts"]);
    const saving = ["../signing.ts", "./signing.ts"];
    expect(filesNaming("saveSignature(")).toEqual(saving);
    expect(sources["../signing.ts"]?.match(/saveSignature\(/g)).toHaveLength(1);
    const papers = sources["../papers.ts"];
    expect(filesNaming("recordSignature")).toEqual([
      "../papers.ts",
      "../signing.ts",
    ]);
    expect(papers).toContain("internal.signing.recordSignature,");
    const calls = backend["../papers.ts"]?.match(/recordSignature/g);
    expect(calls).toHaveLength(1);
    // The checks before it, and the texts, are the ones it uses itself.
    for (const name of ["prepareSignature", "requireOnPages"]) {
      expect(filesNaming(name), name).toEqual(["../papers.ts", "./signing.ts"]);
    }
    // One more of the last: `requireSignedCopy`, held by the test after this one.
    for (const [name, times] of [
      ["requireAll", 2],
      ["forRecord", 2],
      ["ownRecord", 3],
    ] as const) {
      const calls = new RegExp(`await ${name}\\(`, "g");
      expect(sources["./signing.ts"]?.match(calls), name).toHaveLength(times);
    }
    // The test backend knows no second spelling of an ID, so only this holds
    // that another one is refused.
    expect(sources["./signing.ts"]).toContain(
      "if (!assignmentId || assignmentId !== asked.assignmentId) {",
    );
    expect(sources["../signing.ts"]?.match(/recordSignature/g)).toHaveLength(1);
    // Only the ID in its answer.
    expect(sources["../signing.ts"]?.match(/signRecords/g)).toHaveLength(1);
    expect(sources["../signing.ts"]).toContain(
      'recordId: v.id("signRecords"),',
    );
  });

  test("only paperState.ts gets a signature from signing.ts, and it only has queries that write nothing", () => {
    const pages = "../paperState.ts";
    expect(filesNaming("ownRecord")).toEqual([pages, "./signing.ts"]);
    const text = backend[pages];
    expect(text?.match(/^export const \w+ = \w+\(/gm)).toEqual([
      "export const list = query(",
      "export const document = query(",
      "export const openedCopy = query(",
      "export const openedBy = query(",
    ]);
    expect(text).not.toMatch(
      /\b(insert|patch|replace|delete|storage|scheduler|console|mutation|action|internal\w*|run(Query|Mutation|Action))\b|db\[|Object\.values/i,
    );
    // All it takes from the two files that write for a signed copy.
    expect(text?.match(/^import .* from "\.\/signedCop.*$/gm)).toEqual([
      'import { finishedFile, isCopyStopped } from "./signedCopies";',
      'import { copyOpenings } from "./signedCopyOpens";',
    ]);
  });

  test("opening a signed copy writes only who opened it and the job's mark, and only papers.ts does it; starting one again gives it more tries and writes who did", () => {
    const own = "../signedCopyOpens.ts";
    // paperState.ts asks only whether there is a finished file, and if not, whether
    // the site has stopped making it.
    for (const [name, ...files] of [
      ["requireSignedCopy", own, "./signing.ts"],
      ["finishedFile", "../paperState.ts", "../signedCopies.ts", own],
      ["saveFileFound", "../signedCopies.ts", own],
      ["giveMoreTries", "../signedCopies.ts", own],
    ] as const) {
      expect(filesNaming(name), name).toEqual(files);
    }
    expect(sources[own]?.match(/await requireSignedCopy\(/g)).toHaveLength(2);
    expect(sources[own]?.match(/await saveFileFound\(/g)).toHaveLength(1);
    expect(sources[own]?.match(/await writeAudit\(/g)).toHaveLength(2);
    expect(sources[own]?.match(/await giveMoreTries\(/g)).toHaveLength(1);
    expect(sources[own]?.match(/.*v\.id\("signCopyJobs"\).*/g)).toEqual([
      '          id: v.id("signCopyJobs"),',
      '  args: { token: v.string(), jobId: v.id("signCopyJobs") },',
    ]);
    for (const file of [own, "./storedFile.ts"]) {
      expect(sources[file], file).not.toMatch(
        /\b(insert|patch|replace|delete)\b(?!\(\/)|db\[|Object\.values|console/,
      );
    }
    // paperState.ts takes only `copyOpenings`, which reads who opened a copy.
    expect(filesNaming("signedCopyOpens")).toEqual([
      "../../src/app/admin/files-attention.tsx",
      "../../src/app/admin/paper-test-setup.tsx", // For tests only.
      "../../src/app/admin/wrong-copies.tsx",
      "../_generated/api.d.ts",
      "../paperState.ts",
      "../papers.ts",
    ]);
    expect(sources["../papers.ts"]?.match(/signedCopyOpens\.\w+/g)).toEqual([
      "signedCopyOpens.locate",
      "signedCopyOpens.releaseCopy",
    ]);
    // The page only asks for the list and starts a copy again.
    const page = sources["../../src/app/admin/files-attention.tsx"];
    expect([...new Set(page?.match(/signedCopyOpens\b.\w*/g))].sort()).toEqual([
      "signedCopyOpens.list",
      "signedCopyOpens.startAgain",
    ]);
    const found = sources["../../src/app/admin/wrong-copies.tsx"];
    expect(new Set(found?.match(/signedCopyOpens\b.\w*/g))).toEqual(
      new Set(["signedCopyOpens.foundWrong"]),
    );
    // The test backend knows no second spelling of an ID, so only this holds
    // that another one is refused.
    expect(sources["./signing.ts"]).toContain(
      "assignmentId === asked ? await ctx.db.get(assignmentId) : null;",
    );
  });

  test("a signature holds a session's ID, and no field for a token, a hash of one or a consent's ID", () => {
    const { signRecords, signCorrections } = schema.tables;
    expect(Object.keys(signRecords.validator.fields).sort()).toEqual([
      "accountEmail",
      "accountName",
      "act",
      "assignmentId",
      "consentVersion",
      "consentWording",
      "earlierName",
      "earlierPasswordOnRecord",
      "layoutVersion",
      "linkSent",
      "nameChanged",
      "nameDiffers",
      "passwordCheckedAt",
      "passwordSetAt",
      "passwordSetFrom",
      "reason",
      "releasedAt",
      "replaces",
      "schemaVersion",
      "sessionId",
      "sessionStartedAt",
      "sha256",
      "signedAt",
      "statement",
      "textsSha256",
      "typedName",
      "userId",
      "versionId",
    ]);
    expect(signRecords.validator.fields.sessionId.tableName).toBe(
      "adminSessions",
    );
    expect(Object.keys(signCorrections.validator.fields).sort()).toEqual([
      "askedAt",
      "askedBy",
      "assignmentId",
      "oldRecordId",
      "reason",
    ]);
  });

  test("a version and a signature say received or agreed, and nothing else", () => {
    const { signVersions, signRecords } = schema.tables;
    for (const { validator } of [signVersions, signRecords]) {
      const { act } = validator.fields;
      expect(act.kind).toBe("union");
      expect(act.members.map((member) => member.value)).toEqual([
        "received",
        "agreed",
      ]);
    }
  });
});

describe("requireTypedName", () => {
  const refusal = (name: string) => {
    try {
      signing.requireTypedName(name);
    } catch (error) {
      return String(error);
    }
  };
  test.each([
    ["nothing or only spaces", "Type your name.", ["", " \u00a0\u3000 "]],
    ["no letter", "Type your name.", ["\u0301.", "..."]],
    [
      "a control or format character, or a line break",
      "hidden character",
      ["Wanda\tE", "Wanda\nE", "W\u2028E", "W\u2029E", "Wanda\u202eE"],
    ],
    [
      "a character that shows as nothing",
      "hidden character",
      [
        "Wanda\u200bE",
        "Wanda\ufe0f",
        "Wanda\u3164",
        "Wanda\uffa0",
        "Wanda\u115f",
        "Wanda\u2800",
        "Wanda\u{1d159}",
        "Wanda\u{13441}",
        "Wanda\u{13442}",
        "Wanda\u{16fe4}",
        "Wanda\ufffc",
      ],
    ],
    ["over 100 characters", "Keep the name to 100", ["é".repeat(101)]],
  ])("%s: refused", (_, message, names) => {
    for (const name of names) {
      expect(refusal(name), JSON.stringify(name)).toContain(message);
    }
  });

  test("a very long name is refused before the slow work", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      const long = `Wanda${"\u0301\u0316".repeat(40_000)}`;
      expect(refusal(long)).toContain("Keep the name to 100");
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });

  test("real names pass, also with accents typed as their own character", () => {
    const names = ["Łukasz", "Nguyễn", "O’Neil", "Anne-Marie", " Wanda  E "];
    names.push("Nguyễn".normalize("NFD"), "e\u0301".repeat(100));
    names.push("α\u0313\u0300\u0345".repeat(100));
    // A script without capitals.
    names.push("王小明");
    for (const name of names) expect(refusal(name), name).toBeUndefined();
  });
});

describe("saveConsent", () => {
  const WORDING =
    "TEST WORDING, not for real use. I agree to sign the “Exámple” papers here.";
  const first = {
    _id: expect.any(String),
    _creationTime: expect.any(Number),
    version: "test-1",
    wording: WORDING,
    // From `shasum -a 256`, not from our own code.
    sha256: "091017f310d6fea6ca744c3c9c7efe70f58f08874767317190159654e3ab31a0",
  };
  const rows = (t: ReturnType<typeof setup>) =>
    t.run((ctx) => ctx.db.query("signConsents").collect());

  test("keeps the version, the full wording and its own SHA-256 of it", async () => {
    const t = setup();
    await t.run((ctx) =>
      // @ts-expect-error A caller can't give a SHA-256.
      saveConsent(ctx, "test-1", WORDING, "0".repeat(64)),
    );
    expect(await rows(t)).toEqual([first]);

    // Exactly as given: spaces at the edges, how an accent is stored, and a
    // version that differs only by a space.
    const wording = ` ${WORDING.normalize("NFD")}\n`;
    await t.run((ctx) => saveConsent(ctx, "test-1 ", wording));
    // Also from `shasum -a 256`.
    const sha256 =
      "c106c444abed2fe1cd5b5a5599cdcd2792bddf4c83905b2f7986bda2156d2df5";
    const other = { ...first, version: "test-1 ", wording, sha256 };
    expect(await rows(t)).toEqual([first, other]);
  });

  test("the same version and wording again gives the first row and adds none", async () => {
    const t = setup();
    const save = (version: string) =>
      t.run((ctx) => saveConsent(ctx, version, WORDING));
    const id = await save("test-1");
    expect(await save("test-1")).toBe(id);
    expect(await save("test-2")).not.toBe(id);
    expect(await save("test-1")).toBe(id);
    expect(await rows(t)).toEqual([
      { ...first, _id: id },
      { ...first, version: "test-2" },
    ]);
  });

  test.each([
    ["one letter more", WORDING.replace("agree", "agreed")],
    ["a capital", WORDING.replace("papers", "Papers")],
    ["a space at the end", `${WORDING} `],
    ["how an accent is stored", WORDING.normalize("NFD")],
  ])("other wording for a version is refused: %s", async (_, other) => {
    const t = setup();
    await t.run((ctx) => saveConsent(ctx, "test-1", WORDING));
    // Caught inside, so that anything it wrote before would be kept.
    await t.run(async (ctx) => {
      await expect(saveConsent(ctx, "test-1", other)).rejects.toThrow(
        "the consent wording isn't the one saved for its version",
      );
    });
    expect(await rows(t)).toEqual([first]);
  });

  test.each([
    ["version", " ", WORDING],
    ["wording", "test-1", " \n"],
  ])("a blank %s is refused", async (_, version, wording) => {
    const t = setup();
    await t.run(async (ctx) => {
      await expect(saveConsent(ctx, version, wording)).rejects.toThrow(
        "A consent needs its version and its wording",
      );
    });
    expect(await rows(t)).toEqual([]);
  });

  test("no code changes or removes a saved wording, and only a signature saves one", () => {
    // "no backend code writes the switch" holds that signing.ts only adds.
    const allowed = ["../schema.ts", "./growOnly.ts", "./signing.ts"];
    expect(filesNaming("signConsents")).toEqual(allowed);
    expect(filesNaming("saveConsent")).toEqual(["./signing.ts"]);
    expect(sources["./signing.ts"]?.match(/saveConsent\(/g)).toHaveLength(2);
    // The only way to its row's ID. "no code can get a row's ID to change or
    // remove it" holds that no other row has one.
    expect(filesNaming("currentConsentId")).toEqual(["./signing.ts"]);
  });
});

describe("signerEvidence: names", () => {
  test("renaming someone and back again still shows, and so does the first name", async () => {
    const { rename, evidence } = await start();
    const renamed = { nameChanged: true, earlierName: NAME };
    await rename(NEW_NAME);
    const during = await evidence(NEW_NAME);
    expect(during).toMatchObject({ ...renamed, nameDiffers: false });
    await rename(NAME);
    const after = await evidence(NEW_NAME);
    expect(after).toMatchObject({ ...renamed, nameDiffers: true });
    await rename("Wanda Sample");
    expect(await evidence()).toMatchObject(renamed);
  });

  test("a rename from before the task, or of someone else, does not count", async () => {
    const { t, id, rename, evidence } = await start();
    const other = await person(t, "hr");
    await rename("Otto Sample", other.id);
    await t.run(async (ctx) => {
      await ctx.db.insert("auditLog", {
        action: "user.name",
        targetId: id,
        before: "Wanda Before",
        after: NAME,
        at: Date.UTC(2027, 2, 15, 16),
      });
    });
    const found = await evidence();
    expect(found.nameChanged).toBe(false);
    expect(found).not.toHaveProperty("earlierName");
  });

  test("a rename at the very moment of the task counts", async () => {
    const { id, rename, evidence } = await start();
    await rename(NEW_NAME);
    const task = { userId: id, assignedAt: Date.now() };
    const renamed = { nameChanged: true, earlierName: NAME };
    expect(await evidence(NAME, id, task)).toMatchObject(renamed);
  });

  test("renaming yourself counts, also from before you signed in", async () => {
    const { t, id, token, signIn, rows, evidence } = await start();
    const renamedAt = later();
    await t.mutation(api.people.updateMyProfile, { token, name: NEW_NAME });
    const renamed = {
      nameDiffers: false,
      nameChanged: true,
      earlierName: NAME,
    };
    expect(await evidence(NEW_NAME)).toMatchObject(renamed);
    await t.mutation(api.auth.logout, { token });
    await signIn();
    const { session } = await rows(id);
    expect(session.createdAt).toBeGreaterThan(renamedAt);
    expect(await evidence(NEW_NAME)).toMatchObject(renamed);
  });

  test.each([
    { none: "missing", name: undefined },
    { none: "empty", name: "" },
    { none: "only spaces", name: " \u00a0 " },
  ])(
    "a $none name differs from any, and naming it is a change",
    async ({ name }) => {
      const { t, id, rename, evidence } = await start();
      await t.run((ctx) => ctx.db.patch(id, { name }));
      const unnamed = { nameDiffers: true, nameChanged: false };
      expect(await evidence()).toMatchObject(unnamed);
      expect(await evidence("")).toMatchObject(unnamed);
      await rename(NAME);
      const named = {
        nameDiffers: false,
        nameChanged: true,
        earlierName: null,
      };
      expect(await evidence()).toMatchObject(named);
    },
  );

  test("case and spacing don't make a name differ, letters do", async () => {
    const { t, id, evidence } = await start();
    const same = [NAME, " wANDA\u00a0  EXÁMPLE ", "WandaExámple"];
    // The accent as a character of its own.
    for (const typed of [...same, NAME.normalize("NFD")]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(false);
    }
    for (const typed of ["Wanda Exámples", "Wanda Example", "Wanda", ""]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
    // Only ß is spelled out: a dotless ı, the single character ﬁ and a long ſ
    // stay letters of their own.
    const pairs = [
      ["Wanda Ilgın", "Wanda Ilgin"],
      ["Seraﬁna Example", "SERAFINA EXAMPLE"],
      ["Roſa Example", "Rosa Example"],
    ];
    for (const [name, typed] of pairs) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      expect((await evidence(name)).nameDiffers, name).toBe(false);
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
  });

  test("a curly or straight apostrophe is the same, no apostrophe is not", async () => {
    const { t, id, evidence } = await start();
    const spellings = ["Wanda O'Example", "Wanda O’Example", "Wanda O‘Example"];
    for (const name of spellings) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      for (const typed of spellings) {
        const { nameDiffers } = await evidence(typed);
        expect(nameDiffers, `${typed} for ${name}`).toBe(false);
      }
      expect((await evidence("Wanda OExample")).nameDiffers, name).toBe(true);
    }
  });

  test("other punctuation counts", async () => {
    const { t, id, evidence } = await start();
    const pairs = [
      ["Ann-Lee Example", "Ann Lee Example"],
      ["Lee... Example", "Lee… Example"],
      ["J. Example", "J Example"],
      ['Lee "L" Example', "Lee “L” Example"],
    ];
    for (const [name, typed] of pairs) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
  });

  test("a Greek name in capitals is the same, with or without the space", async () => {
    const { t, id, evidence } = await start();
    // Lower case ends the first word in ς, and capitals split the ΐ in two.
    const name = "Ταΐς Δείγμα";
    await t.run((ctx) => ctx.db.patch(id, { name }));
    const capitals = name.toUpperCase();
    for (const typed of [capitals, capitals.replace(" ", "")]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(false);
    }
  });

  test("a German name in capitals is the same, ß or ss, and is kept as it is", async () => {
    const { t, id, rename, evidence } = await start();
    const spellings = ["Weiß Groß", "WEISS GROSS", "WEIẞ GROẞ"];
    for (const name of spellings) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      for (const typed of spellings) {
        const { nameDiffers } = await evidence(typed);
        expect(nameDiffers, `${typed} for ${name}`).toBe(false);
      }
      expect((await evidence("Weiß Gros")).nameDiffers, name).toBe(true);
    }
    await t.run((ctx) => ctx.db.patch(id, { name: "Weiß Groß" }));
    await rename(NEW_NAME);
    expect((await evidence()).earlierName).toBe("Weiß Groß");
  });
});

describe("signerEvidence: the password and its link", () => {
  test("a reset someone sent, and not a link from after it", async () => {
    const { t, id, join, evidence } = await start();
    const hr = await person(t, "hr");
    vi.setSystemTime(Date.now() + 15 * MINUTE);
    const at = later();
    const args = { token: hr.token, userId: id };
    const { link } = await prepareLink(t, args);
    const { passwordSetAt } = await join(tokenIn(link));
    await t.run(async (ctx) => {
      const tooLate = { action: "user.reset.send", targetId: id, at: later() };
      await ctx.db.insert("auditLog", tooLate);
    });
    expect(await evidence()).toMatchObject({
      passwordSetAt,
      passwordSetFrom: "reset",
      linkSent: { by: hr.id, at },
    });
  });

  test("a link from the very moment the password was set counts", async () => {
    const { t, id, owner, invitedAt, evidence } = await start();
    await t.run((ctx) => ctx.db.patch(id, { passwordSetAt: invitedAt }));
    const linkSent = { by: owner.id, at: invitedAt };
    expect(await evidence()).toMatchObject({ linkSent });
  });

  test("links from the command line, and an earlier password only if it left a row", async () => {
    const { t, owner, id, join, forgetFirstPassword, evidence } = await start();
    await forgetFirstPassword();
    // Someone else's reset, which is not hers.
    const { id: userId } = await person(t, "hr");
    const theirs = { token: owner.token, userId };
    await prepareLink(t, theirs);
    const by = "command line";
    let at = later();
    const reset = { userId: id };
    await join(await t.mutation(internal.auth.issuePasswordReset, reset));
    const fromReset = { passwordSetFrom: "reset", linkSent: { by, at } };
    expect(await evidence()).toMatchObject({
      ...fromReset,
      earlierPasswordOnRecord: false,
    });
    // Back to an account that was never set up, for the other command.
    await t.mutation(internal.auth.issuePasswordReset, reset);
    at = later();
    await join(await t.mutation(internal.auth.issueSetupToken, reset));
    const fromInvite = { passwordSetFrom: "invite", linkSent: { by, at } };
    expect(await evidence()).toMatchObject({
      ...fromInvite,
      earlierPasswordOnRecord: true,
    });
  });

  test("an unused invite sent again is no earlier password", async () => {
    const { evidence } = await start(true);
    const first = { passwordSetFrom: "invite", earlierPasswordOnRecord: false };
    expect(await evidence()).toMatchObject(first);
  });

  test.each([
    { first: "left a row", forget: false },
    { first: "left no row", forget: true },
  ])(
    "a reset, then off and on: the first password $first",
    async ({ forget }) => {
      const { t, id, join, forgetFirstPassword, evidence } = await start();
      if (forget) await forgetFirstPassword();
      const hr = await person(t, "hr");
      const args = { token: hr.token, userId: id };
      vi.setSystemTime(Date.now() + 15 * MINUTE);
      await prepareLink(t, args);
      await t.mutation(api.people.setActive, { ...args, active: false });
      const at = later();
      const on = await t.mutation(internal.accounts.prepareTurnOn, args);
      if (!("link" in on)) throw new Error("no link");
      await join(tokenIn(on.link.link));
      expect(await evidence()).toMatchObject({
        passwordSetFrom: "reset",
        earlierPasswordOnRecord: true,
        linkSent: { by: hr.id, at },
      });
    },
  );

  test("the link that was used, also when a newer one was sent", async () => {
    const { t, id, join, evidence } = await start();
    const args = { token: (await person(t, "hr")).token, userId: id };
    const developer = await person(t, "developer");
    vi.setSystemTime(Date.now() + 15 * MINUTE);
    const at = later();
    const first = await prepareLink(t, {
      ...args,
      token: developer.token,
    });
    vi.setSystemTime(Date.now() + 15 * MINUTE);
    await prepareLink(t, args);
    await join(tokenIn(first.link));
    expect(await evidence()).toMatchObject({
      passwordSetFrom: "reset",
      linkSent: { by: developer.id, at },
    });
  });

  test("not known when only an older password left a row", async () => {
    const { t, id, passwordSetAt, evidence } = await start();
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("auditLog").collect();
      const hers = rows.filter((row) => row.targetId === id);
      for (const row of hers) await ctx.db.delete(row._id);
      await ctx.db.insert("auditLog", {
        action: "user.password.set",
        targetId: id,
        after: { purpose: "reset" },
        at: passwordSetAt - MINUTE,
      });
    });
    const unknown = { passwordSetFrom: null, linkSent: null };
    expect(await evidence()).toMatchObject({ passwordSetAt, ...unknown });
  });
});

describe("signerEvidence: only the audit rows it needs", () => {
  type Row = Omit<Doc<"auditLog">, "_id" | "_creationTime" | "targetId">;

  const T = Date.UTC(2027, 2, 15, 12);
  const others = (at: number): Row[] =>
    Array.from({ length: 30 }, () => ({ action: "user.workType", at }));

  /** What it finds, and how many rows it reads, for an account with a password
   * from T, a task from T + 10, these rows, and others at T. */
  async function withRows(rows: (by: Id<"adminUsers">) => Row[]) {
    const t = setup();
    const { id: by } = await person(t, "owner");
    const { id } = await person(t, "employee");
    return await t.run(async (ctx) => {
      for (const row of await ctx.db.query("auditLog").collect()) {
        await ctx.db.delete(row._id);
      }
      for (const row of [...others(T), ...rows(by), ...others(T)]) {
        await ctx.db.insert("auditLog", { ...row, targetId: id });
      }
      const session = await ctx.db
        .query("adminSessions")
        .withIndex("by_user", (q) => q.eq("userId", id))
        .unique();
      if (!session) throw new Error("the session is missing");
      const signer = { _id: id, name: NAME, passwordSetAt: T };
      const task = { userId: id, assignedAt: T + 10 };
      const read = async () =>
        (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      const before = await read();
      const found = await signerEvidence(ctx, signer, session, task, NAME);
      return { by, found, read: (await read()) - before };
    });
  }

  const needed = (by: Id<"adminUsers">): Row[] => [
    { action: "user.invite", actorId: by, at: T - 50 },
    { action: "user.password.set", after: { purpose: "invite" }, at: T - 40 },
    { action: "user.reset.send", actorId: by, at: T - 30 },
    { action: "user.invite.send", actorId: by, at: T - 20 },
    { action: "user.password.set", after: { purpose: "reset" }, at: T },
    { action: "user.name", before: "Wanda First", at: T + 10 },
  ];
  const evidenceOf = (by: Id<"adminUsers">) => ({
    passwordSetFrom: "reset",
    earlierPasswordOnRecord: true,
    linkSent: { by, at: T - 20 },
    nameChanged: true,
    earlierName: "Wanda First",
  });

  test("many other rows before, between and after change nothing, and none is read", async () => {
    const alone = await withRows(needed);
    expect(alone.found).toMatchObject(evidenceOf(alone.by));

    const crowded = await withRows((by) =>
      needed(by).flatMap((row) => [
        ...others(row.at - 1),
        ...others(row.at),
        row,
        ...others(row.at),
        ...others(row.at + 1),
      ]),
    );
    expect(crowded.found).toMatchObject(evidenceOf(crowded.by));
    expect(crowded.read).toBe(alone.read);
    // The two passwords, the three kinds of link and the rename.
    expect(alone.read).toBe(6);
  });

  test("many of the same kind: only the first or the newest is read", async () => {
    const many = (row: Row, step: number) =>
      Array.from({ length: 100 }, (_, i) => ({
        ...row,
        at: row.at + step * i,
      }));
    const { by, found, read } = await withRows((actorId) => [
      ...many({ action: "user.invite", at: T - 900 }, 1),
      ...many({ action: "user.reset.send", actorId, at: T - 700 }, 1),
      ...many({ action: "user.invite.send", at: T - 500 }, 1),
      ...needed(actorId),
      ...many({ action: "user.name", before: "Wanda Before", at: T + 9 }, -1),
      ...many({ action: "user.name", before: "Wanda Later", at: T + 11 }, 1),
      ...many({ action: "user.password.set", at: T + 1 }, 1),
      ...many({ action: "user.reset.send", at: T + 1 }, 1),
    ]);
    expect(found).toMatchObject(evidenceOf(by));
    expect(read).toBe(6);
  });

  // The test tool doesn't count a row that a filter skips.
  test("no filter hides rows that were read", () => {
    const source = sources["./signing.ts"] ?? "";
    // The one in `passwordCheckedAt`.
    expect(source.match(/\.filter\(\(q\)/g)).toHaveLength(1);
    expect(source).not.toMatch(/\.collect\(/);
  });

  test.each([
    ["user.invite", "user.invite.send"],
    ["user.invite.send", "user.reset.send"],
    ["user.reset.send", "user.invite"],
  ])(
    "links at the same moment: the one added last, %s and %s",
    async (one, other) => {
      for (const [first, last] of [
        [one, other],
        [other, one],
      ] as const) {
        const { by, found, read } = await withRows((actorId) => [
          { action: first, at: T },
          { action: last, actorId, at: T },
        ]);
        expect(found.linkSent, `${last} last`).toEqual({ by, at: T });
        expect(read).toBe(2);
      }
    },
  );

  test("a link that doesn't say who sent it: the row of when it was sent, not a newer one", async () => {
    const { by, found, read } = await withRows((actorId) => [
      { action: "user.reset.send", at: T - 30 },
      { action: "user.reset.send", actorId, at: T - 20 },
      { action: "user.reset.send", at: T - 10 },
      {
        action: "user.password.set",
        after: { purpose: "reset", link: { id: "old", sentAt: T - 20 } },
        at: T,
      },
    ]);
    expect(found.linkSent).toEqual({ by, at: T - 20 });
    // The password's row, the two resets that say there was an earlier one, and
    // the reset that was used.
    expect(read).toBe(4);
  });

  test("rows of one kind at the same moment: the first, and of links the last", async () => {
    const { by, found, read } = await withRows((actorId) => [
      { action: "user.reset.send", at: T },
      { action: "user.reset.send", actorId, at: T },
      { action: "user.password.set", after: { purpose: "reset" }, at: T },
      { action: "user.password.set", after: { purpose: "invite" }, at: T },
      { action: "user.name", before: "Wanda First", at: T + 10 },
      { action: "user.name", before: "Wanda Second", at: T + 10 },
    ]);
    expect(found).toMatchObject({
      passwordSetFrom: "reset",
      // Neither the password nor the reset is from before.
      earlierPasswordOnRecord: false,
      linkSent: { by, at: T },
      earlierName: "Wanda First",
    });
    expect(read).toBe(3);
  });

  describe("resets from the command line", () => {
    const resets = (length: number): Row[] =>
      Array.from({ length }, (_, i) => ({
        action: "user.reset.send",
        at: T - 2000 + i,
      }));

    test("are skipped until one that a person sent", async () => {
      const none = await withRows(() => resets(1000));
      expect(none.found.earlierPasswordOnRecord).toBe(false);
      // All of them, and the newest once more as the link.
      expect(none.read).toBe(1001);
      const one = await withRows((actorId) => [
        ...resets(1000),
        ...resets(100).map((row) => ({ ...row, actorId, at: T - 1 })),
      ]);
      expect(one.found.earlierPasswordOnRecord).toBe(true);
      expect(one.read).toBe(1002);
    });

    test("too many are refused, never taken as no earlier password", async () => {
      await expect(withRows(() => resets(1001))).rejects.toThrow(
        "This account has had too many password resets to sign here.",
      );
      // An earlier password already says it.
      const { found } = await withRows(() => [
        { action: "user.password.set", at: T - 3000 },
        ...resets(1001),
      ]);
      expect(found.earlierPasswordOnRecord).toBe(true);
    });
  });
});

describe("signerEvidence: whose it is", () => {
  test("someone else's session or task, or no password, is refused", async () => {
    const { t, id, owner, evidence } = await start();
    const refusal = "You can only sign for yourself.";
    await expect(evidence(NAME, owner.id)).rejects.toThrow(refusal);
    const theirs = { userId: owner.id, assignedAt: Date.now() };
    await expect(evidence(NAME, id, theirs)).rejects.toThrow(refusal);
    await t.run((ctx) => ctx.db.patch(id, { passwordSetAt: undefined }));
    await expect(evidence()).rejects.toThrow("Not signed in.");
  });

  test("an invite someone sent: every field, and none is a secret", async () => {
    const { owner, id, rows, evidence, ...known } = await start();
    const { user, session } = await rows(id);
    const found = await evidence();
    expect(found).toEqual({
      sessionId: session._id,
      sessionStartedAt: known.sessionStartedAt,
      passwordSetAt: known.passwordSetAt,
      passwordSetFrom: "invite",
      earlierPasswordOnRecord: false,
      linkSent: { by: owner.id, at: known.invitedAt },
      nameDiffers: false,
      nameChanged: false,
    });
    const secrets = [known.token, user.passwordHash, user.passwordSalt];
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(JSON.stringify(found)).not.toContain(secret);
    }
  });
});
