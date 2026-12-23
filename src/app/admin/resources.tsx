"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Fragment, useEffect, useRef, useState } from "react";
import { Button, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  isTypedName,
  RESOURCE_KIND_LABELS,
  RESOURCE_TOPICS,
} from "../../../convex/lib/resources";
import { ScreenLink } from "./links";
import { useResourceFiles } from "./resource-files";
import { ResourceForm } from "./resource-form";
import {
  countOf,
  Dotted,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  RecordGone,
} from "./shell";
import { useWork } from "./use-work";

type Row = FunctionReturnType<typeof api.resources.list>["rows"][number];
type Resource = NonNullable<FunctionReturnType<typeof api.resources.get>>;
type Files = ReturnType<typeof useResourceFiles>;

/** Fewer than this are found faster by looking. */
const SEARCH_FROM = 6;

const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

const lengthOf = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const seenBy = ({ roles, people }: NonNullable<Row["sharedWith"]>) =>
  [...roles, ...people].join(", ") || "Only people who can manage resources";

/* ----------------------------------------------------------------- list --- */

export function ResourceList({
  token,
  onOpen,
  onAdd,
}: {
  token: string;
  onOpen: (id: Id<"resources">) => void;
  onAdd: () => void;
}) {
  const page = useQuery(api.resources.list, { token });
  const files = useResourceFiles(token);
  const [search, setSearch] = useState("");
  const rows = page?.rows ?? [];
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter((row) => {
    const text = `${row.name} ${row.description} ${row.topic}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const topics = RESOURCE_TOPICS.flatMap((topic) => {
    const inTopic = found.filter((row) => row.topic === topic);
    return inTopic.length > 0 ? [{ topic, rows: inTopic }] : [];
  });

  return (
    <>
      <PageHeader
        title="Resources"
        meta="How do I do X, Y or Z? Start here."
        aside={
          page?.canManage ? (
            <Button onClick={onAdd} harmless>
              <Icon name="plus" /> Add resource
            </Button>
          ) : null
        }
      />
      {page === undefined ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        page.canManage ? (
          <EmptyState title="No resources yet">
            Add a video, a PDF or a link, and choose who can see it.
          </EmptyState>
        ) : (
          <EmptyState title="Nothing here right now" />
        )
      ) : (
        <div className="adm-stack">
          {rows.length >= SEARCH_FROM ? (
            <Input
              id="resource-search"
              label="What do you need to do?"
              adornment={<Icon name="search" size={16} />}
              value={search}
              onChange={setSearch}
            />
          ) : null}
          <span className="admin-sr-only" role="status">
            {words.length > 0
              ? `${countOf(found.length, "resource")} found`
              : ""}
          </span>
          {found.length === 0 ? (
            <EmptyState title={`Nothing matches “${search.trim()}”`}>
              <p>Try another word.</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearch("");
                  document.getElementById("resource-search")?.focus();
                }}
              >
                Clear search
              </Button>
            </EmptyState>
          ) : null}
          {topics.map(({ topic, rows: inTopic }) => (
            <section className="adm-stack adm-resource-topic" key={topic}>
              {rows.length > 1 ? (
                <h2 className="adm-subhead">{topic}</h2>
              ) : null}
              <div className="admin-list">
                {inTopic.map((row) => (
                  <ScreenLink
                    key={row.id}
                    to={{ name: "resource", id: row.id }}
                    className="admin-row adm-resource"
                    onOpen={() => onOpen(row.id)}
                  >
                    <Cover row={row} files={files} />
                    <span className="admin-row__main">
                      <span className="admin-row__title">{row.name}</span>
                      {row.description ? (
                        <span className="admin-row__meta adm-resource__about">
                          {row.description}
                        </span>
                      ) : null}
                      <span className="admin-row__meta">
                        <Dotted
                          parts={[
                            RESOURCE_KIND_LABELS[row.kind],
                            row.seconds ? lengthOf(row.seconds) : null,
                            row.url ? siteOf(row.url) : null,
                          ]}
                        />
                      </span>
                      {row.sharedWith ? (
                        <span className="admin-row__meta">
                          Seen by: {seenBy(row.sharedWith)}
                        </span>
                      ) : null}
                    </span>
                    <Icon name="chevron-right" className="admin-row__chev" />
                  </ScreenLink>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

const KIND_ICONS = {
  video: "play",
  pdf: "file-text",
  link: "external-link",
} as const;

function Cover({ row, files }: { row: Row; files: Files }) {
  // Which address failed: a new pass gives a new one, and that may load.
  const [broken, setBroken] = useState<string>();
  const address = files.addressOf(row.id, "cover");
  const isBroken = address !== undefined && address === broken;
  if (!row.hasCover || isBroken || files.failed) {
    return (
      <span className="adm-resource__icon" aria-hidden="true">
        <Icon name={KIND_ICONS[row.kind]} />
      </span>
    );
  }
  return (
    <span className="adm-resource__cover">
      {address ? (
        <img
          src={address}
          alt=""
          width={160}
          height={90}
          onError={() => setBroken(address)}
        />
      ) : null}
    </span>
  );
}

/* ----------------------------------------------------------------- page --- */

type Leave = { onBack: () => void };

const backTo = (onBack: () => void) => ({
  label: "Resources",
  to: { name: "resources" as const },
  onOpen: onBack,
});

export function ResourcePage({
  token,
  id,
  onBack,
  onEdit,
  onDeleted,
}: Leave & {
  token: string;
  id: string;
  onEdit: (id: Id<"resources">) => void;
  onDeleted: (name: string) => void;
}) {
  const resource = useQuery(api.resources.get, { token, id });
  const files = useResourceFiles(token);
  const [asking, setAsking] = useState(false);
  // The page can hear that it is gone before its own delete has ended.
  const last = useRef<Resource>(null);
  if (resource) last.current = resource;
  const page = resource ?? (asking ? last.current : null);

  if (resource === undefined) return <LoadingState rows={4} />;
  if (!page) return <RecordGone noun="resource" back={backTo(onBack)} />;

  return (
    <>
      <PageHeader
        title={page.name}
        back={backTo(onBack)}
        aside={
          page.manage ? (
            <Button
              variant="secondary"
              harmless
              onClick={() => onEdit(page.id)}
            >
              Edit
            </Button>
          ) : null
        }
      />
      <div className="adm-stack adm-resource-page">
        {page.kind === "video" ? (
          <Video key={page.files} resource={page} files={files} />
        ) : null}
        {page.description ? (
          <p className="adm-resource-page__about">{page.description}</p>
        ) : null}
        {page.kind === "pdf" ? (
          files.failed ? (
            <ErrorState
              title="This PDF didn't load"
              onRetry={() => void files.renew()}
            >
              Check the connection, then try again.
            </ErrorState>
          ) : (
            <OpenButton href={files.addressOf(page.id, "file")}>
              Open PDF
            </OpenButton>
          )
        ) : null}
        {page.url ? (
          <OpenButton href={page.url}>Open {siteOf(page.url)}</OpenButton>
        ) : null}
        {page.credit ? (
          <p className="admin-note">
            <Linked text={page.credit} />
          </p>
        ) : null}
        {page.manage ? (
          <section className="admin-card">
            <h2 className="admin-card__title">Who can see it</h2>
            <p className="adm-resource-page__who">
              {seenBy(page.manage.sharedWith)}
            </p>
            <p className="admin-note">
              Anyone who can manage resources can always see every resource.
            </p>
            <div className="admin-actions">
              <Button variant="quiet" harmless onClick={() => setAsking(true)}>
                Delete
              </Button>
            </div>
          </section>
        ) : null}
      </div>
      {asking ? (
        <DeleteDialog
          token={token}
          id={page.id}
          name={page.name}
          onKeep={() => setAsking(false)}
          onDeleted={() => onDeleted(page.name)}
        />
      ) : null}
    </>
  );
}

function OpenButton({
  href,
  children,
}: {
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <Button
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        ariaDisabled={href === undefined}
        iconRight={<Icon name="external-link" size={16} />}
      >
        {children}
        <span className="admin-sr-only"> (opens a new tab)</span>
      </Button>
    </div>
  );
}

function Video({ resource, files }: { resource: Resource; files: Files }) {
  const [broken, setBroken] = useState(false);
  const source = files.addressOf(resource.id, "file");
  if (broken || (files.failed && !source)) {
    return (
      <ErrorState
        title="This video didn't load"
        onRetry={() => {
          void files.renew().then(() => setBroken(false));
        }}
      >
        Check the connection, then try again.
      </ErrorState>
    );
  }
  return (
    <div className="adm-video">
      {source ? (
        // biome-ignore lint/a11y/useMediaCaption: captions are optional, and shown when the video has them
        <video
          controls
          playsInline
          preload="metadata"
          // The captions come from another address, and load only with this.
          crossOrigin="anonymous"
          aria-label={resource.name}
          src={source}
          poster={
            resource.hasCover
              ? files.addressOf(resource.id, "cover")
              : undefined
          }
          onError={() => setBroken(true)}
        >
          {resource.hasCaptions ? (
            <track
              kind="captions"
              srcLang="en"
              label="English"
              src={files.addressOf(resource.id, "captions")}
            />
          ) : null}
        </video>
      ) : null}
    </div>
  );
}

/** Text with each web address in it as a link. */
function Linked({ text }: { text: string }) {
  return text.split(/(https:\/\/[^\s),]+)/).map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in their order
    <Fragment key={i}>
      {i % 2 === 1 && URL.canParse(part) ? (
        <a href={part} target="_blank" rel="noopener noreferrer">
          {siteOf(part)}
        </a>
      ) : (
        part
      )}
    </Fragment>
  ));
}

/** Asks for the name before it deletes for good. */
function DeleteDialog({
  token,
  id,
  name,
  onKeep,
  onDeleted,
}: {
  token: string;
  id: Id<"resources">;
  name: string;
  onKeep: () => void;
  onDeleted: () => void;
}) {
  const remove = useMutation(api.resources.remove);
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const { busy, error, run } = useWork();
  const matches = isTypedName(typed, name);
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);

  const submit = async () => {
    if (!matches) return;
    const done = await run(
      () => remove({ token, id, typedName: typed }),
      "Not deleted. Try again.",
    );
    if (done) onDeleted();
  };

  return (
    <dialog
      ref={dialog}
      className="adm adm-ask"
      aria-labelledby="delete-resource"
      aria-describedby="delete-resource-what"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onKeep}
    >
      <form
        className="adm-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 className="admin-card__title" id="delete-resource">
          Delete “{name}”?
        </h2>
        <p id="delete-resource-what">
          This deletes the resource and its files for everyone. It can't be
          undone. The name to type:
        </p>
        <p className="adm-copyable">{name}</p>
        <Input
          label="Type the resource's name to delete it"
          value={typed}
          onChange={setTyped}
          autoComplete="off"
        />
        {error ? (
          <p className="admin-gate__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="admin-actions">
          <Button
            ariaDisabled={busy}
            onClick={() => {
              if (!busy) dialog.current?.close();
            }}
          >
            Keep it
          </Button>
          <Button
            type="submit"
            variant="secondary"
            ariaBusy={busy}
            ariaDisabled={!matches}
          >
            {busy ? "Deleting…" : "Delete permanently"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/* ------------------------------------------------------- adding, editing --- */

export function NewResource({
  token,
  onBack,
  onSaved,
}: Leave & { token: string; onSaved: (id: Id<"resources">) => void }) {
  const people = useQuery(api.resources.people, { token });
  return (
    <>
      <PageHeader title="Add resource" back={backTo(onBack)} />
      {people ? (
        <ResourceForm
          token={token}
          resource={null}
          people={people}
          onSaved={onSaved}
        />
      ) : (
        <LoadingState rows={4} />
      )}
    </>
  );
}

export function EditResource({
  token,
  id,
  onBack,
  onOpen,
}: Leave & {
  token: string;
  id: string;
  onOpen: (id: Id<"resources">) => void;
}) {
  const resource = useQuery(api.resources.get, { token, id });
  const people = useQuery(api.resources.people, { token });
  if (resource === undefined || people === undefined) {
    return <LoadingState rows={4} />;
  }
  if (!resource?.manage) {
    return <RecordGone noun="resource" back={backTo(onBack)} />;
  }
  return (
    <>
      <PageHeader
        title="Edit resource"
        back={{
          label: resource.name,
          to: { name: "resource", id: resource.id },
          onOpen: () => onOpen(resource.id),
        }}
      />
      <ResourceForm
        token={token}
        resource={resource}
        people={people}
        onSaved={onOpen}
      />
    </>
  );
}
