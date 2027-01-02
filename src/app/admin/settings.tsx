"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Button, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { MILESTONE_MAX } from "../../../convex/proposalMath";
import { SaveNews } from "./clashes";
import { FromTo } from "./contact-history";
import { useDateGate } from "./date-field";
import { HistoryList } from "./history-list";
import type { View } from "./links";
import { SetUpRows } from "./onboarding";
import { whichOnes } from "./record-history";
import { LoadingState, PageHeader } from "./shell";
import {
  formProblem,
  OWN_BOX_ID,
  shownTerms,
  TERMS_NAMES,
  TermsFields,
  type TermsForm,
  termsPatch,
  toTermsForm,
} from "./terms-fields";
import { SAVED_BEFORE, useBoxes } from "./use-boxes";
import { useClearedOnceSaved, useWork } from "./use-work";

/** What the shop sets once for all of its paperwork. */
export default function ShopSettings({
  token,
  onOpenSetUp,
}: {
  token: string;
  /** Opens a part of onboarding. Left out for who may not. */
  onOpenSetUp?: (to: View) => void;
}) {
  const defaults = useQuery(api.settings.getProposalDefaults, { token });
  const history = useQuery(api.settings.proposalDefaultsHistory, { token });
  return (
    <>
      <PageHeader title="Settings" />
      <div className="adm-stack">
        {onOpenSetUp ? (
          <section className="adm-stack">
            <h2 className="adm-section-title">Onboarding</h2>
            <SetUpRows token={token} onOpen={onOpenSetUp} withProgress />
          </section>
        ) : null}
        <section className="adm-stack">
          <h2 className="adm-section-title">Proposals</h2>
          {defaults === undefined ? (
            <LoadingState rows={5} />
          ) : (
            <div>
              <ProposalDefaults token={token} defaults={defaults} />
              {history && history.changes.length > 0 ? (
                <DefaultsHistory {...history} />
              ) : null}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** Who changed what new proposals start with, newest first. */
function DefaultsHistory({
  changes,
  more,
}: FunctionReturnType<typeof api.settings.proposalDefaultsHistory>) {
  return (
    <HistoryList
      id="defaults-history"
      title="History"
      more={more}
      items={changes.map(({ _id, at, by, terms, daysToPay }) => ({
        key: _id,
        at,
        by,
        what: (
          <>
            {terms.length > 0 ? (
              <span className="adm-history__change">
                Default terms changed{whichOnes(terms)}
              </span>
            ) : null}
            {daysToPay ? (
              <span className="adm-history__change">
                Days to pay <FromTo {...daysToPay} />
              </span>
            ) : null}
          </>
        ),
      }))}
    />
  );
}

const DAYS_ID = "default-days-to-pay";

function ProposalDefaults({
  token,
  defaults,
}: {
  token: string;
  defaults: FunctionReturnType<typeof api.settings.getProposalDefaults>;
}) {
  const save = useMutation(api.settings.setProposalDefaults);
  const stored: TermsForm & { daysToPay: string } = {
    ...toTermsForm(defaults.terms),
    daysToPay: String(defaults.daysToPay),
  };
  const {
    form: { daysToPay },
    edits,
    set,
    save: saveBoxes,
    saved,
    clashes,
    noteId,
    describedBy,
  } = useBoxes(stored);
  const terms = shownTerms(stored, edits);
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const gate = useDateGate();
  const [said, setSaid] = useState("");

  const daysProblem =
    /^\d+$/.test(daysToPay.trim()) &&
    Number(daysToPay) <= MILESTONE_MAX.daysToPay
      ? null
      : `Enter whole days, 0 to ${MILESTONE_MAX.daysToPay}.`;
  const termsProblem = formProblem(terms);
  const shown = (problem: string | null) =>
    gate.attempt > 0 ? (problem ?? undefined) : undefined;

  const change: typeof set = (box, value) => {
    set(box, value);
    // "Settings saved." is no longer true of what is in the boxes.
    setSaid("");
  };

  const submit = async () => {
    if (
      !gate.ready([
        { id: DAYS_ID, problem: daysProblem },
        { id: OWN_BOX_ID, problem: termsProblem },
      ])
    ) {
      return;
    }
    setSaid("");
    await run(async () => {
      const all = await saveBoxes(({ daysToPay: days, ...changed }) =>
        save({
          token,
          ...termsPatch(changed, terms, defaults.terms),
          ...(days === undefined
            ? {}
            : {
                daysToPay: Number(days),
                were: { daysToPay: defaults.daysToPay },
              }),
        }),
      );
      setSaid(all ? "Settings saved." : SAVED_BEFORE);
    }, "The settings were not saved. Try again.");
  };

  return (
    <form
      className="admin-card adm-stack"
      aria-labelledby="proposal-defaults"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title" id="proposal-defaults">
        New proposals
      </h2>
      <p className="admin-note">
        What each new proposal starts with. Changed terms apply to new proposals
        only. Changed days to pay apply to milestones added from now on.
      </p>
      <Input
        id={DAYS_ID}
        label="Days to pay"
        hint="Filled in on each milestone you add."
        error={shown(daysProblem)}
        inputMode="numeric"
        value={daysToPay}
        onChange={(days) => change("daysToPay", days)}
        describedBy={describedBy("daysToPay")}
      />
      <h3 className="admin-card__title">Terms</h3>
      <p className="admin-note">An empty box does not print.</p>
      <TermsFields
        form={terms}
        error={shown(termsProblem)}
        describedBy={describedBy}
        onChange={change}
      />
      <SaveNews
        error={error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={{ ...TERMS_NAMES, daysToPay: "Days to pay" }}
      />
      <div className="admin-actions admin-actions--flush">
        <Button type="submit" ariaBusy={busy}>
          {busy ? "Saving…" : "Save settings"}
        </Button>
      </div>
      <p className="admin-note" role="status">
        {said}
      </p>
    </form>
  );
}
