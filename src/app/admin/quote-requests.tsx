"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Root } from "../../../convex/lib/archiveAll";
import { dayOf } from "../../../convex/lib/dates";
import { formatDay } from "./figures";
import { FilteredList, type FilterProps } from "./filter-bar";
import { ScreenLink } from "./links";
import { type Facts, phoneText, textOf } from "./list-filters";
import { RecordHistory } from "./record-history";
import RequestDetail from "./request-detail";
import {
  countOf,
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  RecordGone,
  StatStrip,
  StatusMark,
} from "./shell";
import { useWork } from "./use-work";

type RequestRow = FunctionReturnType<typeof api.adminQuotes.list>[number];

const requestFacts = (request: RequestRow): Omit<Facts, "row"> => ({
  text: textOf([
    request.name,
    request.company,
    phoneText(request.phone),
    request.email,
    request.jobType,
    request.jobDesc,
    request.requestId,
    request.quoteNumber,
  ]),
  statuses: [request.status],
  day: dayOf(request.createdAt),
  archived: request.archived,
});

/** What the website's quote form sends in. The prices the shop gives back are
 * the Quotes screen (shop-quotes.tsx). */
export function RequestList({
  token,
  onOpen,
  ...filtering
}: FilterProps & {
  token: string;
  onOpen: (id: Id<"quoteRequests">) => void;
}) {
  const requests = useQuery(api.adminQuotes.list, { token });
  const live = (requests ?? []).filter((request) => !request.archived);
  const newCount = live.filter((request) => request.status === "new").length;

  return (
    <>
      <PageHeader
        title="Quote requests"
        meta={
          requests === undefined || requests.length === 0
            ? "Requests from the website's quote form."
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
        <FilteredList
          list="requests"
          rows={requests}
          facts={requestFacts}
          {...filtering}
        >
          {(shown) => (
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
          )}
        </FilteredList>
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
  onOpenRoot,
  canSaveCustomer,
  canMakeQuote,
  onBack,
  onOpenCustomer,
  onOpenQuote,
}: {
  token: string;
  id: Id<"quoteRequests">;
  canArchive: boolean;
  onOpenRoot: (root: Root) => void;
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
        onOpenRoot={onOpenRoot}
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
