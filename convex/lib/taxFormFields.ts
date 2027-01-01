import { v } from "convex/values";

/** What the W-9 tables (schema.ts) and their functions (taxForms.ts) share. */

/** What is signed: the person's task, or a newer form after a signed one. */
export const subjectValidator = v.union(
  v.id("onboardingAssignments"),
  v.literal("update"),
);

/** The official blank form it is made on. The same as `W9_REVISION` in `tax/w9-form.ts`. */
export const formRevisionValidator = v.literal("2024-03");

export const attemptStatusValidator = v.union(
  /** Checked, and signing never began. */
  v.literal("ready"),
  v.literal("pending"),
  v.literal("committed"),
  v.literal("failed"),
  v.literal("expired"),
);

/** An encrypted file, and its own key, wrapped. */
export const sealedFileValidator = v.object({
  /** Its name in the bucket: `w9/`, the record's random ID, and more. */
  name: v.string(),
  /** Of the encrypted file, never of the readable one. */
  sha256: v.string(),
  wrappedKey: v.bytes(),
});
