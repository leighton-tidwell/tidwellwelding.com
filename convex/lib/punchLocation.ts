import { v } from "convex/values";

/**
 * Where a device was when someone clocked in or out, or the reason that is
 * unknown (permission denied, no signal, no location sent). Captured at the
 * two punches only. Spec: docs/admin-rbac-jobs.md, "Time clock".
 */
export const punchLocationValidator = v.union(
  v.object({
    ok: v.literal(true),
    lat: v.number(),
    lng: v.number(),
    accuracyM: v.number(),
  }),
  v.object({ ok: v.literal(false), reason: v.string() }),
);
