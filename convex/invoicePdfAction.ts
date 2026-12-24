"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { LOGO_BYTES } from "./invoiceLogo";
import { renderInvoicePdf } from "./invoicePdf";

/**
 * Builds a quote, proposal or invoice PDF and hands the file straight back.
 * Nothing is stored, so a PDF made here has no link that works without signing
 * in. Actions cannot touch the database, so the read lives in
 * invoicePdfData.ts. requireAccess runs inside that read, so an
 * unauthenticated caller is rejected before any rendering work happens.
 *
 * Runs on the Node runtime: the renderer is built on @react-pdf/renderer, whose
 * pdfkit dependency needs node:fs, node:stream and node:zlib.
 */
export const generate = action({
  args: { token: v.string(), id: v.id("invoices") },
  returns: v.bytes(),
  handler: async (ctx, args): Promise<ArrayBuffer> => {
    const { input } = await ctx.runQuery(
      internal.invoicePdfData.loadInvoice,
      args,
    );
    const bytes = await renderInvoicePdf({
      ...input,
      logoPngBytes: LOGO_BYTES,
    });
    return new Uint8Array(bytes).buffer;
  },
});

/** A proposal too: it is a quote with milestones. */
export const generateQuote = action({
  args: { token: v.string(), id: v.id("shopQuotes") },
  returns: v.bytes(),
  handler: async (ctx, args): Promise<ArrayBuffer> => {
    const { input } = await ctx.runQuery(
      internal.invoicePdfData.loadQuote,
      args,
    );
    const bytes = await renderInvoicePdf({
      ...input,
      logoPngBytes: LOGO_BYTES,
    });
    return new Uint8Array(bytes).buffer;
  },
});
