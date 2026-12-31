"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { LOGO_BYTES } from "./invoiceLogo";
import { action } from "./lib/server";
import { renderPackingSlipPdf } from "./packingSlipPdf";

/** Same flow as invoicePdfAction: render it and hand it back, store nothing. */
export const generate = action({
  args: { token: v.string(), id: v.id("packingSlips") },
  returns: v.bytes(),
  handler: async (ctx, args): Promise<ArrayBuffer> => {
    const { input } = await ctx.runMutation(
      internal.packingSlips.loadForPdf,
      args,
    );
    const bytes = await renderPackingSlipPdf({
      ...input,
      logoPngBytes: LOGO_BYTES,
    });
    return new Uint8Array(bytes).buffer;
  },
});
