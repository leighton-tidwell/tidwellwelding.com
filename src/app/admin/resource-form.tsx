"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ROLE_LABELS, type Role } from "../../../convex/lib/permissions";
import {
  RESOURCE_FILES,
  RESOURCE_KIND_LABELS,
  RESOURCE_KINDS,
  RESOURCE_MAX,
  RESOURCE_TOPICS,
  type ResourceFile,
  type ResourceKind,
  type ResourceTopic,
  SHAREABLE_ROLES,
  webAddress,
} from "../../../convex/lib/resources";
import { listed, SaveNews } from "./clashes";
import { useDateGate } from "./date-field";
import { readPick, secondsOf, sendFile } from "./resource-files";
import { useBoxes } from "./use-boxes";
import { useWork } from "./use-work";

type Resource = NonNullable<FunctionReturnType<typeof api.resources.get>>;
type People = FunctionReturnType<typeof api.resources.people>;
type Listed = NonNullable<Resource["manage"]>["people"][number];
type Part = "file" | "captions" | "cover";

const roleBox = (role: Role) => `role:${role}`;
const personBox = (id: string) => `person:${id}`;
const everyone = (role: Role) => `${ROLE_LABELS[role]}s`;

/** Why somebody it is shared with is not offered any more. */
const whyListed = ({ role, deactivated }: Listed) =>
  deactivated
    ? "Deactivated"
    : role
      ? "Already sees every resource"
      : "Has no role";

/** What is stored, as the form's boxes. The three for files hold which file
 * was picked, so nothing is stored in them. */
function boxesOf(
  resource: Resource | null,
  people: { id: Id<"adminUsers"> }[],
) {
  const manage = resource?.manage;
  return {
    kind: resource?.kind ?? "video",
    name: resource?.name ?? "",
    description: resource?.description ?? "",
    topic: resource?.topic ?? "",
    credit: resource?.credit ?? "",
    url: resource?.url ?? "",
    file: "",
    captions: "",
    cover: "",
    noCaptions: false,
    noCover: false,
    ...Object.fromEntries([
      ...SHAREABLE_ROLES.map((role) => [
        roleBox(role),
        manage?.roles.includes(role) ?? false,
      ]),
      ...people.map(({ id }) => [
        personBox(id),
        manage?.people.some((person) => person.id === id) ?? false,
      ]),
    ]),
  } as Record<string, string | boolean>;
}

/** Who will see it, in a sentence. */
function audience(roles: Role[], names: string[]) {
  if (roles.length + names.length === 0) {
    return "Only people who can manage resources can see this.";
  }
  const who = listed.format([
    ...roles.map((role) => `all ${everyone(role).toLowerCase()}`),
    ...names,
  ]);
  const later =
    roles.length > 0 ? " Anyone given this role later will see it too." : "";
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} can see this, plus anyone who can manage resources.${later}`;
}

/** Adds a resource, or changes `resource`. Its type can't change once saved. */
export function ResourceForm({
  token,
  resource,
  people,
  onSaved,
}: {
  token: string;
  resource: Resource | null;
  people: People;
  onSaved: (id: Id<"resources">) => void;
}) {
  const uploadUrl = useMutation(api.resources.uploadUrl);
  const create = useMutation(api.resources.create);
  const update = useMutation(api.resources.update);
  const noLongerOffered = (resource?.manage?.people ?? []).filter(
    (person) => !people.some(({ id }) => id === person.id),
  );
  const everybody = [...people, ...noLongerOffered];
  const stored = boxesOf(resource, everybody);
  const { form, set, save, clashes, noteId, describedBy } = useBoxes(stored);
  const { busy, error, run } = useWork();
  const gate = useDateGate();

  const [picks, setPicks] = useState<Partial<Record<Part, Blob>>>({});
  const [refusals, setRefusals] = useState<Partial<Record<Part, string>>>({});
  /** The file last picked for each part. Reading one takes a moment, and what
   * comes of an earlier one is not used. */
  const latest = useRef<Partial<Record<Part, File>>>({});
  const [reading, setReading] = useState(0);
  /** Whether the form was sent while a picked file was still being read. */
  const [asked, setAsked] = useState(false);
  const waiting = asked && reading > 0;
  /** What is typed now would not be in what is being saved. */
  const locked = busy || waiting;
  /** The share sent so far, or null when no file is on its way. */
  const [sent, setSent] = useState<number | null>(null);
  const upload = useRef<AbortController>(null);
  // A save that failed after its files were sent does not send them again.
  const uploaded = useRef(new Map<Blob, string>());
  useEffect(() => () => upload.current?.abort(), []);

  const text = (box: string) => String(form[box]);
  const kind = text("kind") as ResourceKind;
  const roles = SHAREABLE_ROLES.filter((role) => form[roleBox(role)]);
  const named = [
    ...people.filter(
      ({ id, role }) => form[personBox(id)] && !roles.includes(role),
    ),
    ...noLongerOffered.filter(({ id }) => form[personBox(id)]),
  ];

  const box = (name: string) => ({
    id: `resource-${name}`,
    value: text(name),
    disabled: locked,
    onChange: (value: string) => set(name, value),
    describedBy: describedBy(name),
  });

  const nameProblem = text("name").trim() ? null : "Give the resource a name.";
  const topicProblem = text("topic") ? null : "Pick a topic.";
  const urlProblem =
    kind === "link" && !webAddress(text("url"))
      ? "Enter a web address that starts with https://."
      : null;
  const fileProblem =
    kind === "link" || picks.file || (resource && !refusals.file)
      ? null
      : (refusals.file ?? RESOURCE_FILES[kind].wrong);
  const shownIfTried = (problem: string | null) =>
    gate.attempt > 0 ? problem : null;

  const pick = async (
    part: Part,
    what: ResourceFile,
    picked: File | undefined,
  ) => {
    latest.current[part] = picked;
    setReading((now) => now + 1);
    const read = picked ? await readPick(what, picked) : null;
    setReading((now) => now - 1);
    if (latest.current[part] !== picked) return;
    const file = read && "file" in read ? read.file : undefined;
    const refusal =
      read && "refusal" in read ? `Not uploaded. ${read.refusal}` : undefined;
    setPicks((now) => ({ ...now, [part]: file }));
    setRefusals((now) => ({ ...now, [part]: refusal }));
    set(
      part,
      file && picked
        ? `${picked.name} ${picked.size} ${picked.lastModified}`
        : "",
    );
  };

  /** Sends the picked files and gives back their ids. */
  const sendPicks = async () => {
    const parts: [Part, ResourceFile][] =
      kind === "video"
        ? [
            ["file", "video"],
            ["captions", "captions"],
            ["cover", "cover"],
          ]
        : kind === "pdf"
          ? [["file", "pdf"]]
          : [];
    const waiting = parts.flatMap(([part, what]) => {
      const file = picks[part];
      return file ? [{ part, what, file }] : [];
    });
    const toSend = waiting.filter(({ file }) => !uploaded.current.has(file));
    const total = toSend.reduce((sum, { file }) => sum + file.size, 0);
    upload.current = new AbortController();
    const { signal } = upload.current;
    let before = 0;
    try {
      for (const { what, file } of toSend) {
        setSent(before / total);
        const id = await sendFile(await uploadUrl({ token }), file, what, {
          signal,
          onSent: (bytes) => setSent(Math.min(1, (before + bytes) / total)),
        });
        uploaded.current.set(file, id);
        before += file.size;
      }
    } finally {
      setSent(null);
    }
    return Object.fromEntries(
      waiting.map(({ part, file }) => [part, uploaded.current.get(file)]),
    ) as Partial<Record<Part, Id<"_storage">>>;
  };

  /** The one that sends the form, which stays when boxes and Cancel go. */
  const focusSubmit = () =>
    document
      .querySelector<HTMLElement>(".adm-resource-form [type=submit]")
      ?.focus();

  const submit = async () => {
    if (busy) return;
    if (reading > 0) {
      setAsked(true);
      focusSubmit();
      return;
    }
    if (
      !gate.ready([
        { id: "resource-name", problem: nameProblem },
        { id: "resource-topic", problem: topicProblem },
        { id: "resource-url", problem: urlProblem },
        { id: "resource-file", problem: fileProblem },
        { id: "resource-captions", problem: refusals.captions ?? null },
        { id: "resource-cover", problem: refusals.cover ?? null },
      ])
    )
      return;
    // A box that locks would drop the focus.
    focusSubmit();
    let id = resource?.id;
    const done = await run(
      () =>
        save(async () => {
          const files = await sendPicks();
          const args = {
            token,
            name: text("name"),
            description: text("description"),
            topic: text("topic") as ResourceTopic,
            credit: text("credit"),
            roles,
            people: everybody
              .filter((person) => form[personBox(person.id)])
              .map((person) => person.id),
            url: kind === "link" ? text("url") : undefined,
            file: files.file,
            seconds:
              kind === "video" && picks.file
                ? await secondsOf(picks.file)
                : undefined,
            captions: files.captions ?? (form.noCaptions ? null : undefined),
            cover: files.cover ?? (form.noCover ? null : undefined),
          };
          if (resource?.manage) {
            await update({
              ...args,
              id: resource.id,
              seen: resource.manage.updatedAt,
            });
          } else id = await create({ ...args, kind });
        }),
      "The resource was not saved. Try again.",
    );
    if (done && id) onSaved(id);
  };
  useEffect(() => {
    if (!asked || reading > 0) return;
    setAsked(false);
    void submit();
  });

  const fileBox = (
    part: Part,
    what: ResourceFile,
    label: string,
    hint: string,
    required = false,
  ) => (
    <FilePicker
      key={what}
      id={`resource-${part}`}
      label={label}
      hint={hint}
      required={required}
      accept={
        what === "cover"
          ? "image/jpeg,image/png,image/webp"
          : RESOURCE_FILES[what].accept
      }
      error={
        refusals[part] ?? (part === "file" ? shownIfTried(fileProblem) : null)
      }
      disabled={locked}
      onPick={(file) => void pick(part, what, file)}
    />
  );

  const limit = (what: ResourceFile) =>
    `up to ${RESOURCE_FILES[what].max / 1_000_000} MB`;
  const stays = resource ? " The one there now stays until you save." : "";
  const names: Record<string, string> = {
    name: "Name",
    description: "Description",
    topic: "Topic",
    credit: "Credit",
    url: "Web address",
    ...Object.fromEntries([
      ...SHAREABLE_ROLES.map((role) => [roleBox(role), everyone(role)]),
      ...everybody.map(({ id, name }) => [personBox(id), name]),
    ]),
  };

  return (
    <form
      className="admin-card adm-resource-form"
      aria-label={resource ? "Edit resource" : "Add resource"}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="admin-fields">
        {resource ? null : (
          <Select
            label="Type"
            options={RESOURCE_KINDS.map((value) => ({
              value,
              label: RESOURCE_KIND_LABELS[value],
            }))}
            {...box("kind")}
            onChange={(value) => {
              latest.current = {};
              setPicks({});
              setRefusals({});
              for (const part of ["file", "captions", "cover"]) set(part, "");
              set("kind", value);
            }}
          />
        )}
        <Input
          label="Name"
          hint="Write it as a question, such as “How do I clock in and out?”"
          required
          maxLength={RESOURCE_MAX.name}
          error={shownIfTried(nameProblem)}
          {...box("name")}
        />
        <Input
          label="Description"
          hint="Optional. One or two lines on what it covers."
          multiline
          rows={3}
          maxLength={RESOURCE_MAX.description}
          {...box("description")}
        />
        <Select
          label="Topic"
          required
          placeholder="Pick a topic"
          options={[...RESOURCE_TOPICS]}
          error={shownIfTried(topicProblem)}
          {...box("topic")}
        />
        {kind === "link" ? (
          <Input
            label="Web address"
            hint="It has to start with https://."
            type="url"
            inputMode="url"
            required
            maxLength={RESOURCE_MAX.url}
            error={shownIfTried(urlProblem)}
            {...box("url")}
          />
        ) : null}
        {kind === "pdf"
          ? fileBox(
              "file",
              "pdf",
              resource ? "Replace the PDF" : "PDF file",
              `A PDF, ${limit("pdf")}.${stays}`,
              !resource,
            )
          : null}
        {kind === "video" ? (
          <>
            {fileBox(
              "file",
              "video",
              resource ? "Replace the video" : "Video file",
              `An MP4 video, ${limit("video")}. It has to upload within two minutes, so a big one needs a fast connection or a smaller file.${stays}`,
              !resource,
            )}
            {fileBox(
              "captions",
              "captions",
              resource?.hasCaptions ? "Replace the captions" : "Captions file",
              "Optional. The words that are said, in a file that ends in .vtt.",
            )}
            {resource?.hasCaptions && !picks.captions ? (
              <Checkbox
                label="Remove the captions"
                checked={Boolean(form.noCaptions)}
                disabled={locked}
                onChange={(on) => set("noCaptions", on)}
              />
            ) : null}
            {fileBox(
              "cover",
              "cover",
              resource?.hasCover
                ? "Replace the cover picture"
                : "Cover picture",
              "Optional. A JPG or PNG that shows in the list.",
            )}
            {resource?.hasCover && !picks.cover ? (
              <Checkbox
                label="Remove the cover picture"
                checked={Boolean(form.noCover)}
                disabled={locked}
                onChange={(on) => set("noCover", on)}
              />
            ) : null}
          </>
        ) : null}
        <Input
          label="Credit"
          hint="Optional. Shows in small print, such as who made the music."
          maxLength={RESOURCE_MAX.credit}
          {...box("credit")}
        />
      </div>

      <fieldset className="adm-plain-group adm-audience">
        <legend className="adm-section-title">Who can see it</legend>
        <p className="admin-note">
          Anyone who can manage resources can always see every resource.
        </p>
        <h3 className="adm-subhead">Roles</h3>
        {SHAREABLE_ROLES.map((role) => (
          <Checkbox
            key={role}
            label={everyone(role)}
            describedBy={describedBy(roleBox(role))}
            checked={Boolean(form[roleBox(role)])}
            disabled={locked}
            onChange={(on) => set(roleBox(role), on)}
          />
        ))}
        {everybody.length > 0 ? <h3 className="adm-subhead">People</h3> : null}
        {people.map(({ id, name, role }) => {
          const covered = roles.includes(role);
          return (
            <Checkbox
              key={id}
              label={
                <>
                  {name}{" "}
                  <span className="admin-note">
                    {covered
                      ? `Already included: ${everyone(role)}`
                      : ROLE_LABELS[role]}
                  </span>
                </>
              }
              describedBy={describedBy(personBox(id))}
              checked={covered || Boolean(form[personBox(id)])}
              disabled={covered || locked}
              onChange={(on) => set(personBox(id), on)}
            />
          );
        })}
        {noLongerOffered.map((person) => (
          <Checkbox
            key={person.id}
            label={
              <>
                {person.name}{" "}
                <span className="admin-note">{whyListed(person)}</span>
              </>
            }
            describedBy={describedBy(personBox(person.id))}
            checked={Boolean(form[personBox(person.id)])}
            disabled={locked}
            onChange={(on) => set(personBox(person.id), on)}
          />
        ))}
        <p className="adm-audience__sum" role="status">
          {audience(
            roles,
            named.map(({ name }) => name),
          )}
        </p>
      </fieldset>

      <SaveNews
        error={error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={names}
      />
      {sent !== null ? (
        <Progress
          sent={sent}
          onCancel={() => {
            upload.current?.abort();
            // Its button goes, so the one that starts it again takes the focus.
            focusSubmit();
          }}
        />
      ) : null}
      <div className="admin-actions">
        <Button type="submit" ariaBusy={locked}>
          {locked
            ? sent === null
              ? "Saving…"
              : "Uploading…"
            : error.startsWith("Not uploaded")
              ? "Try again"
              : resource
                ? "Save changes"
                : "Add resource"}
        </Button>
      </div>
    </form>
  );
}

function Progress({ sent, onCancel }: { sent: number; onCancel: () => void }) {
  const percent = Math.floor(sent * 100);
  // Every quarter is enough to hear.
  const quarter = Math.floor(percent / 25) * 25;
  return (
    <div className="adm-upload">
      <label htmlFor="resource-upload">Uploading… {percent}%</label>
      <progress id="resource-upload" max={100} value={percent} />
      <p className="admin-note">Keep this page open.</p>
      <Button variant="secondary" size="sm" onClick={onCancel}>
        Cancel upload
      </Button>
      <span className="admin-sr-only" role="status">
        {quarter > 0 ? `${quarter}% uploaded` : "Uploading"}
      </span>
    </div>
  );
}

function FilePicker({
  id,
  label,
  hint,
  error,
  required,
  accept,
  disabled,
  onPick,
}: {
  id: string;
  label: string;
  hint: ReactNode;
  error?: string | null;
  required: boolean;
  accept: string;
  disabled: boolean;
  onPick: (file: File | undefined) => void;
}) {
  return (
    <div className="tsws-field">
      <label className="tsws-field__label" htmlFor={id}>
        {label}
        {required ? (
          <span className="tsws-field__req" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      <input
        className="adm-file"
        id={id}
        type="file"
        accept={accept}
        required={required}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : `${id}-hint`}
        onChange={(event) => onPick(event.target.files?.[0])}
      />
      {error ? (
        <div className="tsws-field__error" id={`${id}-error`} role="alert">
          {error}
        </div>
      ) : (
        <div className="tsws-field__hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
    </div>
  );
}
