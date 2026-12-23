import { v } from "convex/values";

/**
 * Where a device was when someone clocked in or out, or the reason that is
 * unknown (permission denied, no signal, no location sent). Captured at the
 * two punches only. Spec: docs/admin-rbac-jobs.md, "Time clock".
 */
const found = {
  ok: v.literal(true),
  lat: v.number(),
  lng: v.number(),
  accuracyM: v.number(),
};
const missing = { ok: v.literal(false), reason: v.string() };

/** What a device may send. */
export const punchLocationValidator = v.union(
  v.object(found),
  v.object(missing),
);

/** What is stored. The extra times are the server's own, so a device can't
 * claim that a late location came with the punch. */
export const storedPunchLocationValidator = v.union(
  // addedAfterMs: how long after the punch the location came, if it came later.
  v.object({ ...found, addedAfterMs: v.optional(v.number()) }),
  // waitingSince: when the punch was made, while its location may still come.
  // Not the shift's own time, because a correction can move that.
  v.object({ ...missing, waitingSince: v.optional(v.number()) }),
);
