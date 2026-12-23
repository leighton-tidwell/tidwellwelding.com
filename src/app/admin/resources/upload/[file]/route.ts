import { fetchMutation, fetchQuery } from "convex/nextjs";
import { z } from "zod";
import { api } from "../../../../../../convex/_generated/api";
import { PART_BYTES } from "../../../../../../convex/lib/resources";
import { bucket, notFound, tokenOf } from "../../server";

/**
 * A file on its way into the bucket, in parts: POST begins, PUT sends one part,
 * PATCH puts them together, DELETE gives up. In parts because the server holds a whole request in
 * memory. `file` is what `resources:startUpload` gave.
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

const wrong = (status: 400 | 413) => new Response(null, { status });

export async function POST(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload) return notFound();
  const { uploadId } = await bucket().createMultipartUpload(upload.key);
  return Response.json({ uploadId });
}

const partOf = z.object({
  uploadId: z.string().min(1),
  part: z.coerce.number().int().min(1),
});

export async function PUT(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload) return notFound();
  const asked = partOf.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!asked.success) return wrong(400);
  const { uploadId, part } = asked.data;
  // Before this reads it. On Cloudflare that saves no memory, since OpenNext
  // has read all of it by now.
  const says = Number(request.headers.get("Content-Length") ?? Infinity);
  if (!(says <= PART_BYTES)) return wrong(413);
  const body = await request.arrayBuffer();
  if (body.byteLength > PART_BYTES || part > partsIn(upload.size)) {
    return wrong(413);
  }
  const sent = await bucket()
    .resumeMultipartUpload(upload.key, uploadId)
    .uploadPart(part, body);
  return Response.json({ etag: sent.etag });
}

const partsIn = (size: number) => Math.ceil(size / PART_BYTES);

const finished = z.object({
  uploadId: z.string().min(1),
  etags: z.array(z.string()).min(1),
});

export async function PATCH(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload) return notFound();
  const asked = finished.safeParse(await request.json().catch(() => null));
  if (!asked.success) return wrong(400);
  const { uploadId, etags } = asked.data;
  const stored = await bucket()
    .resumeMultipartUpload(upload.key, uploadId)
    .complete(etags.map((etag, index) => ({ partNumber: index + 1, etag })));
  if (stored.size !== upload.size) {
    await bucket().delete(upload.key);
    return wrong(400);
  }
  const { token, id } = upload;
  // Its time can run out while the last part is on its way. Then no row leads to
  // the file, so nothing would ever delete it.
  if (!(await fetchMutation(api.resources.finishUpload, { token, id }))) {
    await bucket().delete(upload.key);
    return wrong(400);
  }
  return Response.json({});
}

export async function DELETE(request: Request, context: Context) {
  const upload = await uploadOf(request, context);
  if (!upload) return notFound();
  const uploadId = new URL(request.url).searchParams.get("uploadId");
  if (!uploadId) return wrong(400);
  // Refused for one that was put together after all, which its row deletes.
  await bucket()
    .resumeMultipartUpload(upload.key, uploadId)
    .abort()
    .catch(() => {});
  return new Response(null, { status: 204 });
}
