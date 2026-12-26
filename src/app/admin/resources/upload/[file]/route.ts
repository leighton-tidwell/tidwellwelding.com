import { fetchMutation, fetchQuery } from "convex/nextjs";
import { z } from "zod";
import { api } from "../../../../../../convex/_generated/api";
import { PART_BYTES } from "../../../../../../convex/lib/resources";
import { bucket, notFound, tokenOf } from "../../server";

/**
 * A file on its way into the bucket, in parts: POST begins, PUT sends one part,
 * PATCH puts them together, DELETE gives up. In parts because the server holds a whole request in
 * memory. `file` is what `resources:startUpload` gave.
 *
 * One upload for each file. A file that no resource gets is deleted through its
 * row (`session/route.ts`).
 */

type Context = { params: Promise<{ file: string }> };

/** The upload this person may send, or null. */
async function uploadOf(request: Request, { params }: Context) {
  const token = tokenOf(request);
  const { file: id } = await params;
  if (!token) return null;
  const upload = await fetchQuery(api.resources.uploadFor, { token, id }).catch(
    () => null,
  );
  return upload && { ...upload, token };
}

/** The same, with the one upload that was begun for it. Null when none was. */
async function begunOf(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload?.uploadId) return null;
  const { key, uploadId } = upload;
  return { ...upload, parts: bucket().resumeMultipartUpload(key, uploadId) };
}

const wrong = (status: 400 | 413) => new Response(null, { status });

export async function POST(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload) return notFound();
  const { token, id, key } = upload;
  const begun = await bucket().createMultipartUpload(key);
  const { uploadId } = begun;
  let kept = false;
  try {
    const asked = { token, id, uploadId };
    kept = await fetchMutation(api.resources.beginUpload, asked);
  } finally {
    if (!kept) await begun.abort().catch(() => {});
  }
  return kept ? Response.json({}) : wrong(400);
}

const partOf = z.object({ part: z.coerce.number().int().min(1) });

export async function PUT(request: Request, context: Context) {
  const upload = await begunOf(request, context);
  if (!upload) return notFound();
  const asked = partOf.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!asked.success) return wrong(400);
  const { part } = asked.data;
  // Before this reads it. On Cloudflare that saves no memory, since OpenNext
  // has read all of it by now.
  const says = Number(request.headers.get("Content-Length") ?? Infinity);
  if (!(says <= PART_BYTES)) return wrong(413);
  const body = await request.arrayBuffer();
  if (body.byteLength > PART_BYTES || part > partsIn(upload.size)) {
    return wrong(413);
  }
  const sent = await upload.parts.uploadPart(part, body);
  return Response.json({ etag: sent.etag });
}

const partsIn = (size: number) => Math.ceil(size / PART_BYTES);

const finished = z.object({ etags: z.array(z.string()).min(1) });

export async function PATCH(request: Request, context: Context) {
  const upload = await begunOf(request, context);
  if (!upload) return notFound();
  const asked = finished.safeParse(await request.json().catch(() => null));
  if (!asked.success) return wrong(400);
  const { etags } = asked.data;
  const stored = await upload.parts.complete(
    etags.map((etag, index) => ({ partNumber: index + 1, etag })),
  );
  if (stored.size !== upload.size) return wrong(400);
  const { token, id } = upload;
  const waited = await fetchMutation(api.resources.finishUpload, { token, id });
  return waited ? Response.json({}) : wrong(400);
}

export async function DELETE(request: Request, context: Context) {
  const upload = await begunOf(request, context);
  if (!upload) return notFound();
  // Refused for one that was put together after all, which its row deletes.
  await upload.parts.abort().catch(() => {});
  return new Response(null, { status: 204 });
}
