import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalQuery,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { randomHex } from "./auth";
import {
  type Access,
  permissionsFor,
  requireAccess,
  requireSession,
  roleOf,
  statusOf,
} from "./lib/access";
import { writeAudit } from "./lib/audit";
import { shownName } from "./lib/names";
import { ROLE_LABELS, roleValidator } from "./lib/permissions";
import {
  fileRefusal,
  isTypedName,
  RESOURCE_FILES,
  RESOURCE_MAX,
  RESOURCE_TOPICS,
  type ResourceFile,
  SHAREABLE_ROLES,
  webAddress,
} from "./lib/resources";
import { filesInUse } from "./uploads";

/**
 * Resources: how-to videos, PDFs and links. Whoever holds `resources.manage`
 * sees and changes every one. Anybody else sees one only when their role is
 * ticked on it or they are, and is never told that another exists.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PASS_MS = 60 * 60 * 1000;

const topicValidator = v.union(...RESOURCE_TOPICS.map((t) => v.literal(t)));

/** What the form holds. `null` for a file takes it off, and a file left out
 * stays as it is. */
const boxes = {
  name: v.string(),
  description: v.string(),
  topic: topicValidator,
  credit: v.string(),
  roles: v.array(roleValidator),
  people: v.array(v.id("adminUsers")),
  url: v.optional(v.string()),
  file: v.optional(v.id("_storage")),
  seconds: v.optional(v.number()),
  captions: v.optional(v.union(v.id("_storage"), v.null())),
  cover: v.optional(v.union(v.id("_storage"), v.null())),
};
const boxesValidator = v.object(boxes);
type Boxes = Infer<typeof boxesValidator>;

function canSee(access: Access, resource: Doc<"resources">): boolean {
  return (
    access.permissions.has("resources.manage") ||
    resource.roles.includes(access.role) ||
    resource.people.includes(access.user._id)
  );
}

/** The resources this person can see. There are few, so all are read. */
async function visibleTo(ctx: QueryCtx, access: Access) {
  const all = await ctx.db.query("resources").collect();
  return all.filter((resource) => canSee(access, resource));
}

/** Whether the Resources screen has anything for this person. */
export async function hasResources(ctx: QueryCtx, access: Access) {
  return (
    access.permissions.has("resources.manage") ||
    (await visibleTo(ctx, access)).length > 0
  );
}

const shown = async (ctx: QueryCtx, resource: Doc<"resources">) => ({
  id: resource._id,
  kind: resource.kind,
  name: resource.name,
  description: resource.description ?? "",
  topic: resource.topic,
  url: resource.url ?? null,
  seconds: resource.seconds ?? null,
  hasCover: resource.cover !== undefined,
  // Changes when a file is replaced, so the page asks for the new one. Not the
  // ids: whoever has the id of a file can name it to other functions.
  files: await uploadTimes(ctx, resource),
});

/** A person's name for whoever shares resources. Two people without a name read
 * the same, so theirs comes with the email they sign in with, for someone who
 * may see that on the People screen too. */
const nameFor = (access: Access, user: Doc<"adminUsers">) =>
  user.name || !access.permissions.has("users.read")
    ? shownName(user)
    : `${shownName(user)} (${user.email})`;

/** Who it is shared with, as words: for people who may change that. It says who
 * can't sign in, so nobody counts on them having seen it. */
async function sharedWith(
  ctx: QueryCtx,
  access: Access,
  resource: Doc<"resources">,
) {
  const people = await Promise.all(resource.people.map((id) => ctx.db.get(id)));
  return {
    roles: resource.roles.map((role) => `${ROLE_LABELS[role]}s`),
    people: people.flatMap((person) => {
      if (!person) return [];
      const why =
        statusOf(person) === "deactivated"
          ? " (deactivated)"
          : roleOf(person) === null
            ? " (no role)"
            : "";
      return [`${nameFor(access, person)}${why}`];
    }),
  };
}

/** Everybody it is shared with by name, also those `people` no longer offers,
 * so the form can show them and take them off. */
async function listedPeople(
  ctx: QueryCtx,
  access: Access,
  resource: Doc<"resources">,
) {
  const users = await Promise.all(resource.people.map((id) => ctx.db.get(id)));
  return users.flatMap((user) =>
    user
      ? [
          {
            id: user._id,
            name: nameFor(access, user),
            role: roleOf(user),
            deactivated: statusOf(user) === "deactivated",
          },
        ]
      : [],
  );
}

async function uploadTimes(ctx: QueryCtx, resource: Doc<"resources">) {
  const files = await Promise.all(
    [resource.file, resource.captions, resource.cover].map((id) =>
      id ? ctx.db.system.get(id) : null,
    ),
  );
  return files.map((file) => file?._creationTime).join();
}

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireSession(ctx, token);
    const canManage = access.permissions.has("resources.manage");
    const rows = await visibleTo(ctx, access);
    rows.sort((a, b) => a.name.localeCompare(b.name, "en-US"));
    return {
      canManage,
      rows: await Promise.all(
        rows.map(async (resource) => ({
          ...(await shown(ctx, resource)),
          sharedWith: canManage
            ? await sharedWith(ctx, access, resource)
            : null,
        })),
      ),
    };
  },
});

/** One resource, or null: the same for one that is hidden from this person,
 * deleted, or never there. */
export const get = query({
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, { token, id }) => {
    const access = await requireSession(ctx, token);
    const resourceId = ctx.db.normalizeId("resources", id);
    const resource = resourceId && (await ctx.db.get(resourceId));
    if (!resource || !canSee(access, resource)) return null;
    const canManage = access.permissions.has("resources.manage");
    return {
      ...(await shown(ctx, resource)),
      credit: resource.credit ?? "",
      hasCaptions: resource.captions !== undefined,
      manage: canManage
        ? {
            sharedWith: await sharedWith(ctx, access, resource),
            roles: resource.roles,
            people: await listedPeople(ctx, access, resource),
            updatedAt: resource.updatedAt,
          }
        : null,
    };
  },
});

/** The people a resource can be shared with by name: those with a role who are
 * not deactivated and can't manage resources. */
export const people = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "resources.manage");
    const users = await ctx.db.query("adminUsers").collect();
    const rows = await Promise.all(
      users.map(async (user) => {
        const role = roleOf(user);
        if (role === null || statusOf(user) === "deactivated") return [];
        const permissions = await permissionsFor(ctx, user, role);
        if (permissions.has("resources.manage")) return [];
        return [{ id: user._id, name: nameFor(access, user), role }];
      }),
    );
    return rows.flat().sort((a, b) => a.name.localeCompare(b.name, "en-US"));
  },
});

// ---- files -----------------------------------------------------------------

/** Where this person's browser gets files from, and the pass it shows there.
 * A video player can't send a sign-in, so the pass goes in the address. It
 * stands for this sign-in: it opens only what this person can see at that
 * moment (http.ts), and ends with the sign-in. It lasts an hour, and an open
 * page keeps making the same one last longer, so that a playing video keeps its
 * address. That is up to 12 hours, when the sign-in ends. */
export const openFiles = mutation({
  args: { token: v.string() },
  returns: v.object({ site: v.string(), pass: v.string() }),
  handler: async (ctx, { token }) => {
    await requireSession(ctx, token);
    const session = await ctx.db
      .query("adminSessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!session) throw new ConvexError("Not signed in.");
    const now = Date.now();
    const live =
      session.filePass && session.filePass.expiresAt > now
        ? session.filePass.pass
        : null;
    const pass = live ?? randomHex(32);
    // Still good for half an hour: nothing to write.
    if (!live || (session.filePass?.expiresAt ?? 0) < now + PASS_MS / 2) {
      await ctx.db.patch(session._id, {
        filePass: { pass, expiresAt: now + PASS_MS },
      });
    }
    return { site: process.env.CONVEX_SITE_URL ?? "", pass };
  },
});

const fileValidator = v.union(
  v.literal("file"),
  v.literal("captions"),
  v.literal("cover"),
);

/** The stored file behind an address, if whoever holds the pass may see it. */
export const fileFor = internalQuery({
  args: { pass: v.string(), id: v.string(), part: fileValidator },
  handler: async (ctx, { pass, id, part }) => {
    const session = await ctx.db
      .query("adminSessions")
      .withIndex("by_file_pass", (q) => q.eq("filePass.pass", pass))
      .unique();
    if (!session?.filePass || session.filePass.expiresAt <= Date.now()) {
      return null;
    }
    const access = await requireSession(ctx, session.token).catch(() => null);
    const resourceId = ctx.db.normalizeId("resources", id);
    const resource = resourceId && (await ctx.db.get(resourceId));
    if (!access || !resource || !canSee(access, resource)) return null;
    const storageId = resource[part];
    if (!storageId) return null;
    const what = part === "file" ? fileOf(resource.kind) : part;
    if (!what) return null;
    const stored = await ctx.db.system.get(storageId);
    if (!stored) return null;
    return {
      size: stored.size,
      url: await ctx.storage.getUrl(storageId),
      type: RESOURCE_FILES[what].type,
      name: resource.name,
    };
  },
});

export const uploadUrl = mutation({
  args: { token: v.string() },
  returns: v.string(),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "resources.manage");
    return await ctx.storage.generateUploadUrl();
  },
});

/** Which file a kind is made of. */
const fileOf = (kind: Doc<"resources">["kind"]) =>
  kind === "link" ? null : kind;

/** Takes only a file that was just uploaded and that no other record has: its
 * id comes from the browser, and this record deletes the file one day. */
async function assertUpload(
  ctx: MutationCtx,
  what: ResourceFile,
  id: Id<"_storage">,
) {
  const file = await ctx.db.system.get(id);
  const fresh = file && file._creationTime > Date.now() - DAY_MS;
  if (!fresh || (await filesInUse(ctx, [file])).has(id)) {
    throw new ConvexError("Not saved. Choose the file again.");
  }
  const refusal = fileRefusal(what, {
    size: file.size,
    type: file.contentType ?? "",
  });
  if (refusal) throw new ConvexError(`Not saved. ${refusal}`);
}

// ---- adding, changing and deleting -----------------------------------------

function textOf(
  value: string,
  box: keyof typeof RESOURCE_MAX,
): string | undefined {
  const text = value.trim();
  if (text.length > RESOURCE_MAX[box]) {
    throw new ConvexError(
      `Not saved. Keep the ${box} to ${RESOURCE_MAX[box]} characters.`,
    );
  }
  return text || undefined;
}

/** Checks the form and turns it into what is stored. `old` is the resource it
 * changes. */
async function checked(
  ctx: MutationCtx,
  kind: Doc<"resources">["kind"],
  form: Boxes,
  old?: Doc<"resources">,
) {
  const name = textOf(form.name, "name");
  if (!name) throw new ConvexError("Not saved. Give the resource a name.");
  const roles = SHAREABLE_ROLES.filter((role) => form.roles.includes(role));
  const fields = {
    name,
    description: textOf(form.description, "description"),
    topic: form.topic,
    credit: textOf(form.credit, "credit"),
    roles,
    people: [...new Set(form.people)],
    updatedAt: Date.now(),
  };

  if (kind === "link") {
    const url = webAddress(textOf(form.url ?? "", "url") ?? "");
    if (!url) {
      throw new ConvexError(
        "Not saved. Enter a web address, such as https://example.com.",
      );
    }
    return { ...fields, url };
  }

  const file = form.file ?? old?.file;
  if (!file) {
    throw new ConvexError(`Not saved. ${RESOURCE_FILES[kind].wrong}`);
  }
  if (form.file) await assertUpload(ctx, kind, form.file);
  if (kind === "pdf") return { ...fields, file };

  if (form.captions) await assertUpload(ctx, "captions", form.captions);
  if (form.cover) await assertUpload(ctx, "cover", form.cover);
  const length = form.file ? form.seconds : old?.seconds;
  return {
    ...fields,
    file,
    // Read from the video by the browser, only to show.
    seconds:
      length && Number.isFinite(length) && length > 0
        ? Math.round(length)
        : undefined,
    captions:
      form.captions === undefined
        ? old?.captions
        : (form.captions ?? undefined),
    cover: form.cover === undefined ? old?.cover : (form.cover ?? undefined),
  };
}

const filesOf = (resource: Partial<Doc<"resources">>) =>
  [resource.file, resource.captions, resource.cover].filter(
    (id) => id !== undefined,
  );

/** Deletes stored files. One that is already gone must not stop the resource
 * from being changed or deleted. */
async function deleteFiles(ctx: MutationCtx, ids: Id<"_storage">[]) {
  for (const id of ids) {
    if (await ctx.db.system.get(id)) await ctx.storage.delete(id);
  }
}

/** What the change history keeps: everything a person can change. */
const forAudit = (
  resource: Pick<Doc<"resources">, "name" | "topic" | "roles" | "people"> &
    Partial<Doc<"resources">>,
) => ({
  name: resource.name,
  description: resource.description,
  topic: resource.topic,
  credit: resource.credit,
  url: resource.url,
  file: resource.file,
  captions: resource.captions,
  cover: resource.cover,
  roles: resource.roles,
  people: resource.people,
});

export const create = mutation({
  args: {
    token: v.string(),
    kind: v.union(v.literal("video"), v.literal("pdf"), v.literal("link")),
    ...boxes,
  },
  returns: v.id("resources"),
  handler: async (ctx, { token, kind, ...form }) => {
    const { user } = await requireAccess(ctx, token, "resources.manage");
    const fields = await checked(ctx, kind, form);
    const id = await ctx.db.insert("resources", {
      ...fields,
      kind,
      createdBy: user._id,
    });
    await writeAudit(ctx, {
      actorId: user._id,
      action: "resource.created",
      recordId: id,
      after: { kind, ...forAudit(fields) },
    });
    return id;
  },
});

const GONE = "Someone else has deleted this resource.";

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("resources"),
    /** `updatedAt` of what the page showed. */
    seen: v.number(),
    ...boxes,
  },
  returns: v.null(),
  handler: async (ctx, { token, id, seen, ...form }) => {
    const { user } = await requireAccess(ctx, token, "resources.manage");
    const old = await ctx.db.get(id);
    if (!old) throw new ConvexError(GONE);
    if (old.updatedAt !== seen) {
      throw new ConvexError(
        "Not saved. Someone else has just changed this resource. Check the boxes, then save again.",
      );
    }
    const fields = await checked(ctx, old.kind, form, old);
    await ctx.db.patch(id, fields);
    const kept = new Set(filesOf(fields));
    await deleteFiles(
      ctx,
      filesOf(old).filter((file) => !kept.has(file)),
    );
    await writeAudit(ctx, {
      actorId: user._id,
      action: "resource.updated",
      recordId: id,
      before: forAudit(old),
      after: forAudit(fields),
    });
    return null;
  },
});

/** Deletes the resource and its files for good. Its name has to be typed, and
 * that is checked here too. The change history keeps who deleted what. */
export const remove = mutation({
  args: { token: v.string(), id: v.id("resources"), typedName: v.string() },
  returns: v.null(),
  handler: async (ctx, { token, id, typedName }) => {
    const { user } = await requireAccess(ctx, token, "resources.manage");
    const resource = await ctx.db.get(id);
    // Pressed twice, or two people at once: it is gone, as asked.
    if (!resource) return null;
    if (!isTypedName(typedName, resource.name)) {
      throw new ConvexError(
        `Not deleted. Its name is now “${resource.name}”. Type that to delete it.`,
      );
    }
    await deleteFiles(ctx, filesOf(resource));
    await ctx.db.delete(id);
    await writeAudit(ctx, {
      actorId: user._id,
      action: "resource.deleted",
      recordId: id,
      before: { kind: resource.kind, ...forAudit(resource) },
    });
    return null;
  },
});
