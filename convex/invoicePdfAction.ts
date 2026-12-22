"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, action } from "./_generated/server";
import { LOGO_BYTES } from "./invoiceLogo";
import { type InvoicePdfInput, renderInvoicePdf } from "./invoicePdf";

/**
 * Generates a quote or invoice PDF and stores it in Convex file storage,
 * returning a URL the browser can download. Actions cannot touch the database,
 * so the read and the write live in invoicePdfData.ts and are called through
 * the runtime. requireAccess runs inside that read, so an unauthenticated
 * caller is rejected before any rendering work happens.
 *
 * Runs on the Node runtime: the renderer is built on @react-pdf/renderer, whose
 * pdfkit dependency needs node:fs, node:stream and node:zlib.
 */
async function renderAndStore(
  ctx: ActionCtx,
  id: Id<"invoices"> | Id<"shopQuotes">,
  data: {
    input: Omit<InvoicePdfInput, "logoPngBytes">;
    previousStorageId?: Id<"_storage">;
  },
): Promise<string> {
  const bytes = await renderInvoicePdf({
    ...data.input,
    logoPngBytes: LOGO_BYTES,
  });
  const storageId = await ctx.storage.store(
    new Blob([bytes as BlobPart], { type: "application/pdf" }),
  );
  await ctx.runMutation(internal.invoicePdfData.attachPdf, {
    id,
    storageId,
    previousStorageId: data.previousStorageId,
  });
  const url = await ctx.storage.getUrl(storageId);
  if (!url) throw new Error("The PDF was stored but produced no URL");
  return url;
}

export const generate = action({
  args: { token: v.string(), id: v.id("invoices") },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> =>
    await renderAndStore(
      ctx,
      args.id,
      await ctx.runQuery(internal.invoicePdfData.loadInvoice, args),
    ),
});

export const generateQuote = action({
  args: { token: v.string(), id: v.id("shopQuotes") },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> =>
    await renderAndStore(
      ctx,
      args.id,
      await ctx.runQuery(internal.invoicePdfData.loadQuote, args),
    ),
});
