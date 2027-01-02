import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference as fn } from "convex/server";
import {
  agreement,
  byRole,
  videos,
} from "../convex/lib/onboardingDefaultLists.ts";
import { demoAgreement, words } from "./demo-agreement.mjs";
import { OWNER } from "./owner.mjs";

function local(...args) {
  const { status, stdout } = spawnSync("pnpm", ["exec", "convex", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      CONVEX_DEPLOY_KEY: "",
      CONVEX_DEPLOYMENT_TOKEN: "",
      CONVEX_DEPLOYMENT: "",
    },
  });
  if (status !== 0) throw new Error(`seed: convex ${args[0]} failed`);
  return stdout.trim();
}

async function addVideos(convex, token, createdBy) {
  const { rows, canManage } = await convex.query(fn("resources:list"), {
    token,
  });
  if (!canManage) throw new Error("seed: cannot see all Resources");
  const missing = videos.filter(
    (name) => !rows.some((row) => row.kind === "video" && row.name === name),
  );
  if (missing.length) {
    const data = missing.map((name) => ({
      name,
      kind: "video",
      topic: "Other",
      file: `demo/${videos.indexOf(name)}.mp4`,
      roles: ["employee", "manager"].filter((role) =>
        byRole[role].includes(name),
      ),
      people: [],
      createdBy,
      updatedAt: Date.now(),
    }));
    const dir = mkdtempSync(join(tmpdir(), "seed-videos-"));
    try {
      const file = join(dir, "videos.json");
      writeFileSync(file, JSON.stringify(data));
      local("import", "--table", "resources", "--append", "--yes", file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  await convex.mutation(fn("resourceTasks:makeMissing"), {});
}

async function addAgreement(convex, token, id) {
  const ownerId = local("env", "get", "ADMIN_OWNER_ID");
  if (!ownerId) local("env", "set", "ADMIN_OWNER_ID", id);
  const tasks = await convex.query(fn("onboarding:tasks"), { token });
  if (tasks.some((task) => task.kind === "sign" && task.title === agreement))
    return;
  if (tasks.some((task) => task.kind === "sign")) {
    console.log(
      "seed: kept the existing document to sign; no demo agreement added.",
    );
    return;
  }
  // The local owner must run signing to look at the draft and publish it.
  if (ownerId && ownerId !== id) {
    console.log("seed: another account runs signing; no demo agreement added.");
    return;
  }
  const file = await demoAgreement();
  const sha256 = createHash("sha256").update(file).digest("hex");
  const result = await convex.mutation(fn("paperLoading:loadPaper"), {
    file: file.buffer,
    sha256,
    typedName: "Demo seed",
    words,
    yesOn: words.editionDate,
  });
  if (result !== "accepted")
    throw new Error(
      "seed: demo agreement refused. Local ADMIN_OWNER_ID may not name an active owner or may have changed. Run make reset to start clean.",
    );
  const { wordsSha256, sampleSha256 } = await convex.action(
    fn("paperLook:check"),
    { token, sha256 },
  );
  const published = await convex.action(fn("paperPublishing:publish"), {
    token,
    sha256,
    wordsSha256,
    sampleSha256,
    statementChecked: true,
    sampleChecked: true,
    password: OWNER.password,
  });
  if (published.result !== "published")
    throw new Error("seed: demo agreement not published");
}

export async function seedDefaultLists(token) {
  if (process.env.SEED_PREVIEW_NAME) {
    console.log("seed: skipping demo items and default lists on a preview.");
    return;
  }
  const url = process.env.CONVEX_SELF_HOSTED_URL ?? "";
  if (
    !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url) ||
    !process.env.CONVEX_SELF_HOSTED_ADMIN_KEY
  )
    throw new Error("seed: default lists need the local backend");
  const convex = new ConvexHttpClient(url);
  convex.setAdminAuth(process.env.CONVEX_SELF_HOSTED_ADMIN_KEY);
  const owner = await convex.query(fn("people:me"), { token });
  if (owner?.email !== OWNER.email || owner.role !== "owner")
    throw new Error("seed: expected the local owner");
  await addVideos(convex, token, owner.id);
  await addAgreement(convex, token, owner.id);
  const counts = await convex.mutation(fn("onboardingLists:fillMissing"), {});
  console.log("seed: default lists", counts);
  const files = await convex.mutation(fn("fileJobs:askForAll"), {});
  console.log("seed: video files", files);
  return counts;
}
