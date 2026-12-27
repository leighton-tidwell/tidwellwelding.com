import { fetchMutation, fetchQuery } from "convex/nextjs";
import { ConvexError } from "convex/values";
import { after, NextResponse } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { bucket, cookieName, notFound, tabOf, tokenOf } from "../server";

const cookie = (token: string, value: string, maxAge: number) => ({
  name: cookieName(tabOf(token)),
  value,
  maxAge,
  path: "/admin/resources",
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
});

/** Lets this browser open files as whoever is signed in, for 15 minutes: closing
 * the tab can't be noticed here. An open page asks again before that. Whether
 * they may see a file is checked each time it is asked for. */
export async function POST(request: Request) {
  const token = tokenOf(request);
  if (!token) return notFound();
  // The database refuses a sign-in that has ended, which then gets no cookie.
  const signedIn = await fetchQuery(api.people.signedIn, { token }).then(
    () => true,
    () => false,
  );
  if (!signedIn) return notFound();
  after(() => deleteLooseFiles(token));
  const answer = NextResponse.json({ tab: tabOf(token) });
  answer.cookies.set(cookie(token, token, 15 * 60));
  return answer;
}

/** Signing out. */
export function DELETE(request: Request) {
  const token = tokenOf(request);
  if (!token) return notFound();
  const answer = new NextResponse(null, { status: 204 });
  answer.cookies.set(cookie(token, "", 0));
  return answer;
}

/** Files to delete: none if the database refuses, or if asking it fails. */
const looseFiles = (token: string, gone: Id<"looseFiles">[]) =>
  fetchMutation(api.resources.looseFiles, { token, gone }).catch((error) => {
    if (!(error instanceof ConvexError)) {
      // Not the error itself: it may hold what was sent.
      console.error("[resources] asking which files to delete failed");
    }
    return [];
  });

type Loose = Awaited<ReturnType<typeof looseFiles>>[number];

/** Deletes files that no resource has. Here, because the database can't reach
 * the bucket. It gets none to delete for someone who only watches. */
async function deleteLooseFiles(token: string) {
  const tried = new Set<string>();
  for (let due = await looseFiles(token, []); due.length > 0; ) {
    for (const { id } of due) tried.add(id);
    const stopped = await Promise.all(due.map(stopUpload));
    const gone = due.filter((_, index) => stopped[index]);
    if (gone.length === 0) return;
    await bucket().delete(gone.map(({ key }) => key));
    const next = await looseFiles(
      token,
      gone.map(({ id }) => id),
    );
    // The others are given again each time. Once is enough for now.
    due = next.filter(({ id }) => !tried.has(id));
  }
}

/** Ends the upload of a file. False when the bucket can't say that it is over:
 * then the file and its row wait for the next time. */
async function stopUpload({ id, key, uploadId }: Loose) {
  if (!uploadId) return true;
  try {
    await bucket().resumeMultipartUpload(key, uploadId).abort();
    return true;
  } catch (error) {
    // R2 has no other place for its code.
    const code = /\((\d+)\)$/.exec((error as Error)?.message)?.[1];
    // NoSuchUpload: finished or given up.
    if (code === "10024") return true;
    // Only the code: the message may name the file.
    console.error(
      `[resources] stopping an upload failed: code ${code ?? "unknown"}, row ${id}`,
    );
    return false;
  }
}
