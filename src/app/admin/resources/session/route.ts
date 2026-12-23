import { fetchMutation } from "convex/nextjs";
import { after, NextResponse } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { bucket, FILES_COOKIE, FILES_PATH, notFound, tokenOf } from "../server";

const cookie = (value: string, maxAge: number) => ({
  name: FILES_COOKIE,
  value,
  maxAge,
  path: FILES_PATH,
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
});

/** Lets this browser open files as whoever is signed in, for an hour. An open
 * page asks again before that. Whether they may see a file is checked each time
 * it is asked for. */
export function POST(request: Request) {
  const token = tokenOf(request);
  if (!token) return notFound();
  after(() => deleteLooseFiles(token));
  const answer = new NextResponse(null, { status: 204 });
  answer.cookies.set(cookie(token, 60 * 60));
  return answer;
}

/** Signing out. */
export function DELETE() {
  const answer = new NextResponse(null, { status: 204 });
  answer.cookies.set(cookie("", 0));
  return answer;
}

/** Deletes files that no resource has. Here, because the database can't reach
 * the bucket. It gets none to delete for someone who only watches. */
async function deleteLooseFiles(token: string) {
  let gone: Id<"looseFiles">[] = [];
  do {
    const due = await fetchMutation(api.resources.looseFiles, { token, gone });
    if (due.length > 0) await bucket().delete(due.map(({ key }) => key));
    gone = due.map(({ id }) => id);
  } while (gone.length > 0);
}
