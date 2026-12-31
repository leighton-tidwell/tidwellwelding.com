import { ConvexError, type Infer, type ObjectType, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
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
import { countOpen, isFileStarted } from "./lib/onboardingAssign";
import {
  requireNotStarter,
  saveActive,
  saveResourceTask,
  taskOfResource,
} from "./lib/onboardingCatalog";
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
import { type MutationCtx, mutation, type QueryCtx, query } from "./lib/server";

/**
 * Resources: how-to videos, PDFs and links. Whoever holds `resources.manage`
 * sees and changes every one. Anybody else sees one only when their role is
 * ticked on it or they are, and is never told that another exists.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const topicValidator = v.union(...RESOURCE_TOPICS.map((t) => v.literal(t)));

/** What the form holds. A file is one that `startUpload` made room for. `null`
 * takes a file off, and one left out stays as it is. */
const boxes = {
  name: v.string(),
  description: v.string(),
  topic: topicValidator,
  credit: v.string(),
  roles: v.array(roleValidator),
  people: v.array(v.id("adminUsers")),
  url: v.optional(v.string()),
  file: v.optional(v.id("looseFiles")),
  seconds: v.optional(v.number()),
  captions: v.optional(v.union(v.id("looseFiles"), v.null())),
  cover: v.optional(v.union(v.id("looseFiles"), v.null())),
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

const shown = (resource: Doc<"resources">) => ({
  id: resource._id,
  kind: resource.kind,
  name: resource.name,
  description: resource.description ?? "",
  topic: resource.topic,
  url: resource.url ?? null,
  seconds: resource.seconds ?? null,
  hasCover: resource.cover !== undefined,
  // Changes when a file is replaced, so the page asks for the new one. Only the
  // ends: where a file is kept is not for the page to know.
  files: [resource.file, resource.captions, resource.cover]
    .map((key) => key?.slice(-8))
    .join(),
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
          ...shown(resource),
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
      ...shown(resource),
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

/* They are in a private Cloudflare R2 bucket, which only the site's server can
 * open, and this has no key to it. The server asks here what each person may do
 * (src/app/admin/resources), so nobody is ever given an address in the bucket. */

const fileValidator = v.union(
  v.literal("file"),
  v.literal("captions"),
  v.literal("cover"),
);

const fileArgs = { token: v.string(), id: v.string(), part: fileValidator };

/** Where a file is kept, or null for someone who may not see it now: the same
 * answer as for one that is not there. */
async function whereFile(
  ctx: QueryCtx,
  { token, id, part }: ObjectType<typeof fileArgs>,
) {
  const access = await requireSession(ctx, token).catch(() => null);
  if (!access) return null;
  const resourceId = ctx.db.normalizeId("resources", id);
  const resource = resourceId && (await ctx.db.get(resourceId));
  if (!resource || !canSee(access, resource)) return null;
  const what = part === "file" ? fileOf(resource.kind) : part;
  const key = resource[part];
  if (!what || !key) return null;
  return { key, type: RESOURCE_FILES[what].type, name: resource.name };
}

/** What the server asks for each request. It changes nothing, and has to stay a
 * mutation. */
export const openFile = mutation({ args: fileArgs, handler: whereFile });

/** The same as a query, for a server from before `openFile`. */
export const fileFor = query({ args: fileArgs, handler: whereFile });

/** Makes room for a file. It is deleted in a day unless a resource takes it. */
export const startUpload = mutation({
  args: {
    token: v.string(),
    what: v.union(
      v.literal("video"),
      v.literal("pdf"),
      v.literal("captions"),
      v.literal("cover"),
    ),
    size: v.number(),
  },
  returns: v.id("looseFiles"),
  handler: async (ctx, { token, what, size }) => {
    await requireAccess(ctx, token, "resources.manage");
    const refusal = fileRefusal(what, {
      size,
      type: RESOURCE_FILES[what].type,
    });
    if (refusal) throw new ConvexError(`Not uploaded. ${refusal}`);
    return await ctx.db.insert("looseFiles", {
      key: crypto.randomUUID(),
      upload: { what, size },
      deleteAt: Date.now() + DAY_MS,
    });
  },
});

const uploadArgs = { token: v.string(), id: v.string() };

/** Where to put an upload and how big it has to be, or null when this person
 * may not send it. For the server: no page is told `uploadId`. */
async function whereUpload(
  ctx: QueryCtx,
  { token, id }: ObjectType<typeof uploadArgs>,
) {
  await requireAccess(ctx, token, "resources.manage");
  const looseId = ctx.db.normalizeId("looseFiles", id);
  const loose = looseId && (await ctx.db.get(looseId));
  if (!loose?.upload || loose.deleteAt <= Date.now()) return null;
  const { _id, key, uploadId, upload } = loose;
  return { id: _id, key, uploadId, size: upload.size };
}

/** What the server asks for each request, as with `openFile`. */
export const openUpload = mutation({ args: uploadArgs, handler: whereUpload });

/** The same as a query, for a server from before `openUpload`. */
export const uploadFor = query({ args: uploadArgs, handler: whereUpload });

/** Keeps the id of the upload that the server began in the bucket, once. False
 * when the file has one already or is no longer waited for, or when the id is
 * longer than 4096 characters. */
export const beginUpload = mutation({
  args: { token: v.string(), id: v.id("looseFiles"), uploadId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { token, id, uploadId }) => {
    await requireAccess(ctx, token, "resources.manage");
    const loose = await ctx.db.get(id);
    if (
      uploadId.length > 4096 ||
      !loose?.upload ||
      loose.uploadId ||
      loose.deleteAt <= Date.now()
    ) {
      return false;
    }
    await ctx.db.patch(id, { uploadId });
    return true;
  },
});

/** The server has the whole file in the bucket. Until then no resource can take
 * it, so a save can't swap a good file for one that never arrived. False when
 * the upload is no longer waited for.
 *
 * Someone who may manage resources can also call this, `beginUpload` and
 * `looseFiles` themselves, not through the server, and so say that an upload
 * began, or that a file arrived or was deleted, when it was not. A made-up
 * upload can hold up the clean-up until a week after its time is up, and a file
 * they say was deleted can stay in the bucket. That is accepted: it deletes no
 * file that is still needed, and it opens no file to anyone. */
export const finishUpload = mutation({
  args: { token: v.string(), id: v.id("looseFiles") },
  returns: v.boolean(),
  handler: async (ctx, { token, id }) => {
    await requireAccess(ctx, token, "resources.manage");
    const loose = await ctx.db.get(id);
    if (!loose?.upload) return false;
    await ctx.db.patch(id, { upload: { ...loose.upload, arrived: true } });
    return true;
  },
});

/** Whether a resource has the file now, or somebody started a task with it. */
async function isNeeded(ctx: MutationCtx, key: string): Promise<boolean> {
  const resources = await Promise.all([
    ctx.db
      .query("resources")
      .withIndex("by_file", (q) => q.eq("file", key))
      .first(),
    ctx.db
      .query("resources")
      .withIndex("by_captions", (q) => q.eq("captions", key))
      .first(),
    ctx.db
      .query("resources")
      .withIndex("by_cover", (q) => q.eq("cover", key))
      .first(),
  ]);
  return resources.some(Boolean) || (await isFileStarted(ctx, key));
}

/** Forgets the files that are gone from the bucket and gives the next ones to
 * delete there, each with its upload if that may not be over yet. One that is
 * needed after all is forgotten too, and stays in the bucket. Nothing for
 * someone who doesn't look after resources. */
export const looseFiles = mutation({
  args: { token: v.string(), gone: v.array(v.id("looseFiles")) },
  handler: async (ctx, { token, gone }) => {
    const { permissions } = await requireSession(ctx, token);
    if (!permissions.has("resources.manage")) return [];
    const now = Date.now();
    for (const id of gone) {
      const loose = await ctx.db.get(id);
      if (loose && loose.deleteAt <= now) await ctx.db.delete(id);
    }
    const next = await ctx.db
      .query("looseFiles")
      .withIndex("by_deleteAt", (q) => q.lte("deleteAt", now))
      .take(100);
    const due: typeof next = [];
    for (const loose of next) {
      if (await isNeeded(ctx, loose.key)) await ctx.db.delete(loose._id);
      else due.push(loose);
    }
    // The bucket's own rule ends an unfinished upload 7 days after it began, so
    // a week after `deleteAt` it should have ended every one of these.
    const over = now - 7 * DAY_MS;
    return due.map(({ _id, key, uploadId, deleteAt }) => ({
      id: _id,
      key,
      uploadId: deleteAt <= over ? undefined : uploadId,
    }));
  },
});

/** Which file a kind is made of. */
const fileOf = (kind: Doc<"resources">["kind"]) =>
  kind === "link" ? null : kind;

/** Gives an upload to a resource, once, and where it is kept. */
async function takeUpload(
  ctx: MutationCtx,
  what: ResourceFile,
  id: Id<"looseFiles">,
) {
  const loose = await ctx.db.get(id);
  if (
    loose?.upload?.what !== what ||
    !loose.upload.arrived ||
    loose.deleteAt <= Date.now()
  ) {
    throw new ConvexError("Not saved. Choose the file again.");
  }
  await ctx.db.delete(id);
  return loose.key;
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

  const file = form.file ? await takeUpload(ctx, kind, form.file) : old?.file;
  if (!file) {
    throw new ConvexError(`Not saved. ${RESOURCE_FILES[kind].wrong}`);
  }
  if (kind === "pdf") return { ...fields, file };

  const keyOf = async (part: "captions" | "cover") => {
    const picked = form[part];
    if (picked === undefined) return old?.[part];
    return picked === null ? undefined : takeUpload(ctx, part, picked);
  };
  const length = form.file ? form.seconds : old?.seconds;
  return {
    ...fields,
    file,
    // Read from the video by the browser, only to show.
    seconds:
      length && Number.isFinite(length) && length > 0
        ? Math.round(length)
        : undefined,
    captions: await keyOf("captions"),
    cover: await keyOf("cover"),
  };
}

const filesOf = (resource: Partial<Doc<"resources">>) =>
  [resource.file, resource.captions, resource.cover].filter(
    (key) => key !== undefined,
  );

/** Lets go of the files a resource had, except those still needed, so call it
 * once the resource is changed or deleted. The next Resources screen that
 * someone who looks after them opens, which is where a change or a delete ends,
 * deletes them. */
async function deleteFiles(ctx: MutationCtx, keys: string[]) {
  for (const key of keys) {
    if (await isNeeded(ctx, key)) continue;
    await ctx.db.insert("looseFiles", { key, deleteAt: Date.now() });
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
    await saveResourceTask(ctx, user._id, id);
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
    await deleteFiles(ctx, filesOf(old));
    await writeAudit(ctx, {
      actorId: user._id,
      action: "resource.updated",
      recordId: id,
      before: forAudit(old),
      after: forAudit(fields),
    });
    await saveResourceTask(ctx, user._id, id);
    return null;
  },
});

/** Deletes the resource and its files for good, and retires its task. Only the
 * files of a version that somebody started stay. Refused for a starter task, and
 * while anybody has the task open. Its name has to be typed, and that is checked
 * here too. The change history keeps who deleted what. */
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
    const task = await taskOfResource(ctx, id);
    if (task) await requireNotStarter(ctx, task._id);
    const open = task ? await countOpen(ctx, task._id) : 0;
    if (open > 0) {
      throw new ConvexError(
        `Not deleted. ${open === 1 ? "1 person still has" : `${open} people still have`} this video open in their tasks.`,
      );
    }
    await ctx.db.delete(id);
    await deleteFiles(ctx, filesOf(resource));
    await writeAudit(ctx, {
      actorId: user._id,
      action: "resource.deleted",
      recordId: id,
      before: { kind: resource.kind, ...forAudit(resource) },
    });
    if (task?.active) await saveActive(ctx, user._id, task._id, false);
    return null;
  },
});
