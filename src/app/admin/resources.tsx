"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Button, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  isTypedName,
  RESOURCE_KIND_LABELS,
  RESOURCE_TOPICS,
  searchable,
} from "../../../convex/lib/resources";
import { cannotFocus } from "./focus";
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

/** Who can see it, short enough for a row of the list. */
function sharedShort({ roles, people }: NonNullable<Row["sharedWith"]>) {
  const more = people.length - 2;
  const who = [...roles, ...people.slice(0, 2)].join(", ");
  return who
    ? `Shared with: ${who}${more > 0 ? ` and ${more} more` : ""}`
    : "Not shared yet";
}

/* ----------------------------------------------------------------- list --- */

export function ResourceList({
  token,
  search,
  onSearch,
  onOpen,
  onAdd,
}: {
  token: string;
  search: string;
  onSearch: (search: string) => void;
  onOpen: (id: Id<"resources">) => void;
  onAdd: () => void;
}) {
  const page = useQuery(api.resources.list, { token });
  const files = useResourceFiles(token);
  // A search in the address needs its box, however few there are.
  const [cameSearching] = useState(search !== "");
  const rows = page?.rows ?? [];
  const words = searchable(search).split(" ").filter(Boolean);
  const found = rows.filter((row) => {
    const text = searchable(`${row.name} ${row.description} ${row.topic}`);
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
          {rows.length >= SEARCH_FROM || cameSearching ? (
            <Input
              id="resource-search"
              label="What do you need to do?"
              adornment={<Icon name="search" size={16} />}
              value={search}
              onChange={onSearch}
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
                  onSearch("");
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
              <ul className="admin-list adm-resource-list">
                {inTopic.map((row) => (
                  <li key={row.id}>
                    <ScreenLink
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
                            {sharedShort(row.sharedWith)}
                          </span>
                        ) : null}
                      </span>
                      <Icon name="chevron-right" className="admin-row__chev" />
                    </ScreenLink>
                  </li>
                ))}
              </ul>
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
  // What failed, and when: another picture may load, and so may this one after
  // the next renewal.
  const [broken, setBroken] = useState<string>();
  const address = files.addressOf(row.id, "cover", row.files);
  const now = `${files.renewals} ${address}`;
  if (!row.hasCover || broken === now || (files.failed && !address)) {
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
          onError={() => setBroken(now)}
        />
      ) : null}
    </span>
  );
}

/* ----------------------------------------------------------------- page --- */

/** The way back to the list, as they had searched it. */
type Leave = { search: string; onBack: () => void };

const backTo = ({ search, onBack }: Leave) => ({
  label: "Resources",
  to: { name: "resources" as const, q: search || undefined },
  onOpen: onBack,
});

export function ResourcePage({
  token,
  id,
  search,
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
  if (!page)
    return <RecordGone noun="resource" back={backTo({ search, onBack })} />;

  return (
    <>
      <PageHeader
        title={page.name}
        back={backTo({ search, onBack })}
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
        {page.kind === "pdf" ? <Pdf resource={page} files={files} /> : null}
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
              {[
                ...page.manage.sharedWith.roles,
                ...page.manage.sharedWith.people,
              ].join(", ") || "Only people who can manage resources"}
            </p>
            {page.manage.sharedWith.roles.length +
              page.manage.sharedWith.people.length >
            0 ? (
              <p className="admin-note">
                Anyone who can manage resources can always see every resource.
              </p>
            ) : null}
          </section>
        ) : null}
        {page.manage ? (
          <div>
            <Button variant="quiet" harmless onClick={() => setAsking(true)}>
              Delete resource
            </Button>
          </div>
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

/** "Try again" for files that did not load. Its button goes when they do, so
 * the focus moves to what is in `box` by then. `problem` is what is wrong. */
function useRetry(files: Files, problem: string) {
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const [trying, setTrying] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another problem, or none, is what swaps the box's content
  useEffect(() => {
    if (pressed.current && cannotFocus(document.activeElement)) {
      box.current?.querySelector<HTMLElement>("video, a, button")?.focus();
    }
  }, [problem]);
  const retry = async (then?: () => void) => {
    pressed.current = true;
    setTrying(true);
    await files.renew();
    setTrying(false);
    then?.();
  };
  return {
    box,
    retry,
    advice: trying ? "Trying again…" : "Check the connection, then try again.",
  };
}

function Pdf({ resource, files }: { resource: Resource; files: Files }) {
  const address = files.addressOf(resource.id, "file", resource.files);
  // One failed renewal doesn't stop an address that still works.
  const failed = files.failed && !address;
  const { box, retry, advice } = useRetry(files, String(failed));
  return (
    <div ref={box}>
      {failed ? (
        <ErrorState title="This PDF didn't load" onRetry={() => void retry()}>
          {advice}
        </ErrorState>
      ) : (
        <OpenButton href={address}>Open PDF</OpenButton>
      )}
    </div>
  );
}

function Video({ resource, files }: { resource: Resource; files: Files }) {
  const [broken, setBroken] = useState(false);
  const [noCaptions, setNoCaptions] = useState(false);
  const [captionTries, setCaptionTries] = useState(0);
  // Where it stopped, so that "Try again" goes on from there.
  const stoppedAt = useRef(0);
  const address = (part: "file" | "captions" | "cover") =>
    files.addressOf(resource.id, part, resource.files);
  const source = address("file");
  const failed = broken || (files.failed && !source);
  const { box, retry, advice } = useRetry(files, `${failed} ${noCaptions}`);

  // React does not pass on what a track says, so it is listened to here.
  const captions = useCallback(
    (track: HTMLTrackElement) => {
      const onError = () => setNoCaptions(true);
      const onLoad = () => setNoCaptions(false);
      track.addEventListener("error", onError);
      track.addEventListener("load", onLoad);
      // A browser turns on, and so loads, only the track a video began with.
      if (captionTries > 0 && track.track) track.track.mode = "showing";
      return () => {
        track.removeEventListener("error", onError);
        track.removeEventListener("load", onLoad);
      };
    },
    [captionTries],
  );

  if (failed) {
    return (
      <div ref={box}>
        <ErrorState
          title="This video didn't load"
          onRetry={() => void retry(() => setBroken(false))}
        >
          {advice}
        </ErrorState>
      </div>
    );
  }
  return (
    <div className="adm-stack" ref={box}>
      <div className="adm-video">
        {source ? (
          // biome-ignore lint/a11y/useMediaCaption: captions are optional, and shown when the video has them
          <video
            controls
            // Not every browser lets a script focus its player without this.
            tabIndex={0}
            playsInline
            preload="metadata"
            aria-label={resource.name}
            src={source}
            poster={resource.hasCover ? address("cover") : undefined}
            onLoadedMetadata={({ currentTarget }) => {
              if (stoppedAt.current) {
                currentTarget.currentTime = stoppedAt.current;
              }
            }}
            onError={({ currentTarget }) => {
              // Zero when this try failed before it began.
              stoppedAt.current =
                currentTarget.currentTime || stoppedAt.current;
              setBroken(true);
            }}
          >
            {resource.hasCaptions ? (
              <track
                key={captionTries}
                ref={captions}
                default
                kind="captions"
                srcLang="en"
                label="English"
                src={address("captions")}
              />
            ) : null}
          </video>
        ) : null}
      </div>
      {noCaptions ? (
        <ErrorState
          title="Captions didn't load"
          onRetry={() => void retry(() => setCaptionTries((now) => now + 1))}
        >
          {advice}
        </ErrorState>
      ) : null}
      {resource.manage && !resource.hasCaptions ? (
        <p className="admin-note">
          No captions. If anyone speaks in this video, add them with Edit.
        </p>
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
          <span className="admin-sr-only"> (opens a new tab)</span>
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
  const [wrong, setWrong] = useState(false);
  const { busy, error, run } = useWork();
  const matches = isTypedName(typed, name);
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);

  const submit = async () => {
    if (!matches) {
      setWrong(true);
      document.getElementById("delete-resource-typed")?.focus();
      return;
    }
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
      aria-describedby="delete-resource-what delete-resource-name"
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
          Delete this resource?
        </h2>
        <p id="delete-resource-what">
          This deletes the resource and its files for everyone. It can't be
          undone.
        </p>
        <p className="adm-copyable" id="delete-resource-name">
          {name}
        </p>
        <Input
          id="delete-resource-typed"
          label="Type the resource's name to delete it"
          value={typed}
          onChange={(value) => {
            setTyped(value);
            setWrong(false);
          }}
          error={wrong ? "That doesn't match the name." : null}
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
  search,
  onBack,
  onSaved,
}: Leave & { token: string; onSaved: (id: Id<"resources">) => void }) {
  const people = useQuery(api.resources.people, { token });
  return (
    <>
      <PageHeader title="Add resource" back={backTo({ search, onBack })} />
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
  search,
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
    return <RecordGone noun="resource" back={backTo({ search, onBack })} />;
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
