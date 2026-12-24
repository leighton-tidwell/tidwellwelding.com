"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatDay } from "./figures";
import { ScreenLink } from "./links";
import { RecordHistory } from "./record-history";
import RequestDetail from "./request-detail";
import {
  countOf,
  countShown,
  EmptyState,
  FilterChips,
  Filtered,
  LoadingState,
  Money,
  PageHeader,
  RecordGone,
  StatStrip,
  StatusMark,
} from "./shell";
import { useWork } from "./use-work";

const capitalised = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);

/** What the website's quote form sends in. The prices the shop gives back are
 * the Quotes screen (shop-quotes.tsx). */
export function RequestList({
  token,
  show: asked,
  onShow,
  onOpen,
}: {
  token: string;
  /** The filter picked, "" for none. */
  show: string;
  onShow: (show: string) => void;
  onOpen: (id: Id<"quoteRequests">) => void;
}) {
  const requests = useQuery(api.adminQuotes.list, { token });
  const { live, archived } = useMemo(
    () => ({
      live: (requests ?? []).filter((request) => !request.archived),
      archived: (requests ?? []).filter((request) => request.archived),
    }),
    [requests],
  );

  // Statuses on requests are free-form strings set by the submit path, not a
  // fixed union like invoices', so the chips are built from what is actually
  // in the inbox instead of a hard-coded list that could go stale.
  const statuses = useMemo(() => {
    const tally = new Map<string, number>();
    for (const request of live) {
      tally.set(request.status, (tally.get(request.status) ?? 0) + 1);
    }
    return [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [live]);

  // The address can ask for a status that no unarchived request has. That is no
  // filter, except for "new" and "archived": those always have a chip.
  const known =
    requests === undefined ||
    ["", "new", "archived"].includes(asked) ||
    statuses.some(([name]) => name === asked);
  const show = known ? asked : "";
  useEffect(() => {
    if (!known) onShow("");
  }, [known, onShow]);

  const shown =
    show === ""
      ? live
      : show === "archived"
        ? archived
        : live.filter((request) => request.status === show);
  const newCount = live.filter((request) => request.status === "new").length;

  return (
    <>
      <PageHeader
        title="Quote requests"
        meta={
          requests === undefined || requests.length === 0
            ? "Requests from the website's quote form."
            : show === "archived"
              ? countShown(show, live.length, archived.length, "request")
              : `${countOf(live.length, "request")} from the website`
        }
      />

      {requests !== undefined && requests.length > 0 ? (
        <StatStrip
          stats={[
            {
              label: "New",
              value: newCount,
              tone: newCount > 0 ? "accent" : undefined,
            },
            {
              label: "Quoted",
              value: live.filter((request) => request.quoteNumber !== undefined)
                .length,
            },
          ]}
        />
      ) : null}

      {requests === undefined ? (
        <LoadingState />
      ) : requests.length === 0 ? (
        <EmptyState title="No quote requests yet">
          Requests sent from the website&rsquo;s quote form land here, with
          their photos and the draft estimate.
        </EmptyState>
      ) : (
        <>
          <FilterChips
            label="Filter quote requests by status"
            value={show}
            onChange={onShow}
            options={[
              { value: "", label: "All", count: live.length },
              ...statuses.map(([name, count]) => ({
                value: name,
                label: capitalised(name),
                count,
              })),
              {
                value: "archived",
                label: "Archived",
                count: archived.length,
              },
            ]}
          />

          <Filtered
            what="quote requests"
            show={show}
            onShow={onShow}
            empty={shown.length === 0}
          >
            <div className="admin-list admin-list--requests">
              <div className="admin-list__head" aria-hidden="true">
                <span>Came in</span>
                <span>From</span>
                <span className="admin-list__num">Estimate</span>
                <span>Status</span>
              </div>
              {shown.map((request) => (
                <ScreenLink
                  key={request._id}
                  to={{ name: "request", id: request._id }}
                  className="admin-row"
                  onOpen={() => onOpen(request._id)}
                >
                  <span className="admin-row__id">
                    {formatDay(request.createdAt)}
                  </span>
                  <span className="admin-row__main">
                    <span className="admin-row__title">
                      {request.name}
                      {request.company ? ` · ${request.company}` : ""}
                    </span>
                    <span className="admin-row__meta">
                      {request.jobType} · {request.slot}
                      {request.fileCount > 0
                        ? ` · ${countOf(request.fileCount, "file")}`
                        : ""}
                      {request.quoteNumber !== undefined ? (
                        <>
                          {" · "}
                          <span className="adm-nowrap">
                            {request.quoteNumber}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className="admin-row__amount">
                    {request.dollarsLow !== undefined &&
                    request.dollarsHigh !== undefined ? (
                      <>
                        <Money cents={request.dollarsLow * 100} />–
                        <Money cents={request.dollarsHigh * 100} />
                      </>
                    ) : (
                      "No estimate"
                    )}
                  </span>
                  <StatusMark
                    status={request.archived ? "archived" : request.status}
                  />
                </ScreenLink>
              ))}
            </div>
          </Filtered>
        </>
      )}
    </>
  );
}

/** Loads one request (with its download links) and hands it to the presentational
 * detail view, which is where the layout and its tests live. The two mutations
 * are driven from here so the detail view stays free of queries. */
export function RequestInbox({
  token,
  id,
  canArchive,
  canSaveCustomer,
  canMakeQuote,
  onBack,
  onOpenCustomer,
  onOpenQuote,
}: {
  token: string;
  id: Id<"quoteRequests">;
  canArchive: boolean;
  canSaveCustomer: boolean;
  canMakeQuote: boolean;
  onBack: () => void;
  onOpenCustomer: (id: Id<"customers">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
}) {
  const request = useQuery(api.adminQuotes.get, { token, id });
  const createCustomer = useMutation(api.adminQuotes.createCustomerFromQuote);
  const createQuote = useMutation(api.adminQuotes.createQuote);

  const { busy, error, run } = useWork();
  const [nameConflict, setNameConflict] = useState<{
    customerId: string;
    customerName: string;
  } | null>(null);

  /** The mutation answers "nameTaken" without writing anything when the name
   * is already in the book; that answer becomes the question on screen. */
  const saveCustomer = (choice?: { linkTo?: string; createAnyway?: boolean }) =>
    run(async () => {
      const result = await createCustomer({
        token,
        id,
        ...(choice?.linkTo === undefined
          ? {}
          : { linkTo: choice.linkTo as Id<"customers"> }),
        ...(choice?.createAnyway === true ? { createAnyway: true } : {}),
      });
      setNameConflict(
        result.outcome === "nameTaken"
          ? {
              customerId: result.customerId,
              customerName: result.customerName,
            }
          : null,
      );
    }, "Could not save that customer. Try again.");

  const makeQuote = () =>
    run(
      async () => onOpenQuote(await createQuote({ token, id })),
      "Could not make a quote from this request.",
    );

  if (request === undefined) return <LoadingState rows={4} />;
  if (request === null)
    return (
      <RecordGone
        noun="request"
        back={{
          label: "All quote requests",
          to: { name: "requests" },
          onOpen: onBack,
        }}
      />
    );
  return (
    <>
      <RequestDetail
        token={token}
        id={id}
        canArchive={canArchive}
        request={request}
        onBack={onBack}
        actions={{
          busy,
          error,
          nameConflict,
          onCreateCustomer: canSaveCustomer
            ? () => void saveCustomer()
            : undefined,
          onLinkExistingCustomer: () =>
            void saveCustomer({ linkTo: nameConflict?.customerId }),
          onCreateSeparateCustomer: () =>
            void saveCustomer({ createAnyway: true }),
          onCreateQuote: canMakeQuote ? () => void makeQuote() : undefined,
          onOpenCustomer: (customerId) =>
            onOpenCustomer(customerId as Id<"customers">),
          onOpenQuote: (quoteId) => onOpenQuote(quoteId as Id<"shopQuotes">),
        }}
      />
      <RecordHistory token={token} record={{ kind: "request", id }} />
    </>
  );
}
