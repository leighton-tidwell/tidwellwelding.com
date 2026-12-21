"use client";

import { useMutation, useQuery } from "convex/react";
import { useCallback, useMemo, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { failureText } from "./failure-text";
import RequestDetail from "./request-detail";
import {
  countOf,
  EmptyState,
  FilterChips,
  LoadingState,
  Money,
  PageHeader,
  StatStrip,
  StatusMark,
} from "./shell";

/** What the website's quote form sends in. The prices the shop gives back are
 * the Quotes screen (shop-quotes.tsx). */
export function RequestList({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: Id<"quoteRequests">) => void;
}) {
  const requests = useQuery(api.adminQuotes.list, { token });
  const [status, setStatus] = useState("");

  // Statuses on requests are free-form strings set by the submit path, not a
  // fixed union like invoices', so the chips are built from what is actually
  // in the inbox instead of a hard-coded list that could go stale.
  const statuses = useMemo(() => {
    const tally = new Map<string, number>();
    for (const request of requests ?? []) {
      tally.set(request.status, (tally.get(request.status) ?? 0) + 1);
    }
    return [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [requests]);

  const shown = useMemo(
    () =>
      status === ""
        ? (requests ?? [])
        : (requests ?? []).filter((request) => request.status === status),
    [requests, status],
  );
  const newCount = (requests ?? []).filter(
    (request) => request.status === "new",
  ).length;

  return (
    <>
      <PageHeader
        title="Quote requests"
        meta={
          requests === undefined || requests.length === 0
            ? "Requests from the website's quote form."
            : `${countOf(requests.length, "request")} from the website`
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
              value: requests.filter(
                (request) => request.quoteNumber !== undefined,
              ).length,
            },
            { label: "All requests", value: requests.length },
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
          {statuses.length > 1 ? (
            <FilterChips
              label="Filter quote requests by status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "", label: "All", count: requests.length },
                ...statuses.map(([name, count]) => ({
                  value: name,
                  label: name,
                  count,
                })),
              ]}
            />
          ) : null}

          <div className="admin-list admin-list--requests">
            <div className="admin-list__head" aria-hidden="true">
              <span>Came in</span>
              <span>From</span>
              <span className="admin-list__num">Estimate</span>
              <span>Status</span>
            </div>
            {shown.map((request) => (
              <button
                key={request._id}
                type="button"
                className="admin-row"
                onClick={() => onOpen(request._id)}
              >
                <span className="admin-row__id">
                  {new Date(request.createdAt).toLocaleDateString("en-US")}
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
                    {request.quoteNumber !== undefined
                      ? ` · ${request.quoteNumber}`
                      : ""}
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
                    "—"
                  )}
                </span>
                <StatusMark status={request.status} />
              </button>
            ))}
          </div>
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
  onBack,
  onOpenCustomer,
  onOpenQuote,
}: {
  token: string;
  id: Id<"quoteRequests">;
  onBack: () => void;
  onOpenCustomer: (id: Id<"customers">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
}) {
  const request = useQuery(api.adminQuotes.get, { token, id });
  const createCustomer = useMutation(api.adminQuotes.createCustomerFromQuote);
  const createQuote = useMutation(api.adminQuotes.createQuote);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nameConflict, setNameConflict] = useState<{
    customerId: string;
    customerName: string;
  } | null>(null);

  /** The mutation answers "nameTaken" without writing anything when the name
   * is already in the book; that answer becomes the question on screen. */
  const saveCustomer = useCallback(
    async (choice?: { linkTo?: string; createAnyway?: boolean }) => {
      if (busy) return;
      setBusy(true);
      setError("");
      try {
        const result = await createCustomer({
          token,
          id,
          ...(choice?.linkTo === undefined
            ? {}
            : { linkTo: choice.linkTo as Id<"customers"> }),
          ...(choice?.createAnyway === true ? { createAnyway: true } : {}),
        });
        if (result.outcome === "nameTaken") {
          setNameConflict({
            customerId: result.customerId,
            customerName: result.customerName,
          });
        } else {
          setNameConflict(null);
        }
      } catch (err) {
        setError(failureText(err, "Could not save that customer. Try again."));
      } finally {
        setBusy(false);
      }
    },
    [busy, createCustomer, token, id],
  );

  const makeQuote = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      onOpenQuote(await createQuote({ token, id }));
    } catch (err) {
      setError(failureText(err, "Could not make a quote from this request."));
    } finally {
      setBusy(false);
    }
  }, [busy, createQuote, token, id, onOpenQuote]);

  if (request === undefined) return <LoadingState rows={4} />;
  if (request === null)
    return (
      <EmptyState title="That request is gone">
        <button type="button" className="admin-linkish" onClick={onBack}>
          Back to quote requests
        </button>
      </EmptyState>
    );
  return (
    <RequestDetail
      request={request}
      onBack={onBack}
      actions={{
        busy,
        error,
        nameConflict,
        onCreateCustomer: () => void saveCustomer(),
        onLinkExistingCustomer: () =>
          void saveCustomer({ linkTo: nameConflict?.customerId }),
        onCreateSeparateCustomer: () =>
          void saveCustomer({ createAnyway: true }),
        onCreateQuote: () => void makeQuote(),
        onOpenCustomer: (customerId) =>
          onOpenCustomer(customerId as Id<"customers">),
        onOpenQuote: (quoteId) => onOpenQuote(quoteId as Id<"shopQuotes">),
      }}
    />
  );
}
