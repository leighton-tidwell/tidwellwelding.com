import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { saveDocument } from "./testing.setup";

/** Each kind of record that can hold a stored file, next to a quote request. */
export const HOLDERS = [
  "paper",
  "draft",
  "signed copy",
  "shop quote",
  "invoice",
  "packing slip",
] as const;

/** Saves a made-up record of this kind that points at the file. */
export async function holdFile(
  ctx: MutationCtx,
  holder: (typeof HOLDERS)[number],
  storageId: Id<"_storage">,
): Promise<void> {
  const now = Date.now();
  const ownerId = await ctx.db.insert("adminUsers", {
    email: "owner@example.com",
    role: "owner",
    createdAt: now,
  });
  if (holder === "draft") {
    const draft = { storageId, sha256: "a".repeat(64), bytes: 1, pages: 1 };
    await ctx.db.insert("signDrafts", { ...draft, ownerId, loadedAt: now });
    return;
  }
  if (holder === "paper" || holder === "signed copy") {
    const key = holder === "paper" ? storageId : "another file";
    const taskId = await saveDocument(ctx, ownerId, {
      title: "Example paper",
      kind: "sign",
      files: {
        bucket: "signing",
        file: { key, sha256: "a".repeat(64), bytes: 1 },
      },
    });
    if (holder === "signed copy") {
      await saveSignedCopy(ctx, ownerId, taskId, storageId);
    }
    return;
  }
  const customerId = await ctx.db.insert("customers", {
    ...{ kind: "company", name: "Ruiz Landscaping" },
    ...{ createdAt: now, updatedAt: now },
  });
  const record = {
    ...{ number: "TEST-1", customerId, pdfStorageId: storageId },
    ...{ createdAt: now, updatedAt: now },
  };
  if (holder === "packing slip") {
    await ctx.db.insert("packingSlips", {
      ...{ ...record, shipToName: "Ruiz Landscaping" },
      ...{ shippedAt: now, lineItems: [] },
    });
    return;
  }
  const bill = {
    ...{ ...record, issuedAt: now, lineItems: [] },
    ...{ discountCents: 0, taxRateBasisPoints: 0 },
  };
  if (holder === "invoice") {
    const status = "draft" as const;
    await ctx.db.insert("invoices", { ...bill, status, paymentsCents: 0 });
    return;
  }
  const jobId = await ctx.db.insert("jobs", {
    ...{ number: "TEST-J-1", customerId, title: "Gate", status: "quoted" },
    ...{ createdAt: now, updatedAt: now },
  });
  await ctx.db.insert("shopQuotes", { ...bill, jobId, status: "draft" });
}

async function saveSignedCopy(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  storageId: Id<"_storage">,
): Promise<void> {
  const now = Date.now();
  const versionId = (await ctx.db.get(taskId))?.currentVersion;
  if (!versionId) throw new Error(`No version for task ${taskId}`);
  const user = { userId, versionId };
  const assignmentId = await ctx.db.insert("onboardingAssignments", {
    ...{ ...user, taskId, kind: "sign", order: 0, state: "open" },
    ...{ assignedBy: userId, assignedAt: now },
  });
  const sessionId = await ctx.db.insert("adminSessions", {
    ...{ userId, tokenHash: "b".repeat(64) },
    ...{ createdAt: now, expiresAt: now + 3_600_000 },
  });
  const recordId = await ctx.db.insert("signRecords", {
    ...{ ...user, assignmentId, sessionId, schemaVersion: 1 },
    ...{ signedAt: now, releasedAt: now },
    ...{ passwordCheckedAt: now, passwordSetAt: now },
    ...{ sessionStartedAt: now, passwordSetFrom: null },
    ...{ accountEmail: "owner@example.com", typedName: "Wanda Example" },
    ...{ sha256: "a".repeat(64), act: "received", statement: "Received." },
    ...{ consentVersion: "v1", consentWording: "TEST", linkSent: null },
    ...{ earlierPasswordOnRecord: false, nameDiffers: true },
    nameChanged: false,
  });
  await ctx.db.insert("signFiles", {
    ...{ recordId, storageId, sha256: "c".repeat(64), bytes: 1 },
    madeAt: now,
  });
}
