"use client";

import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { recheckQuestions, useAskHere } from "./ask";
import { failureText } from "./failure-text";
import { Note } from "./note";
import { noticesOf, type Paper, PUBLISHED } from "./paper";
import type { Did } from "./paper-common";
import { fileRow, isFinal, type Look } from "./paper-files";
import { type Answered, passwordProblem } from "./password-form";
import { type Back, ScreenBoundary } from "./shell";

type Draft = FunctionReturnType<typeof api.paperLook.loaded>[number];
type Said = FunctionReturnType<typeof api.paperPublishing.publish>;
type Answer = Said["result"];
type Now = FunctionReturnType<typeof api.paperPublishing.canPublish>;

export type PublishProps = {
  token: string;
  draft: Draft;
  look: Look;
  back: Back;
  /** Yes once the password is on its way: from now on the document may be
   * published. No once an answer says that this didn't publish it. */
  onSent: (sent: boolean) => void;
  onUnanswered: () => void;
  onPublished: (taskId: Paper["taskId"]) => void;
};

/** For as long as nobody has it. Who can't give it reads who can. */
export const justPublished = (taskId: Paper["taskId"]): Did => ({
  taskId,
  says: (paper) => {
    if (paper.holders.length > 0 || !paper.active || paper.withdrawnAt)
      return null;
    if (paper.runsSigning !== "no") {
      const note = noticesOf(paper).find(({ title }) => title === PUBLISHED);
      return note ?? { icon: "circle-check", title: PUBLISHED };
    }
    return {
      icon: "circle-check",
      title: PUBLISHED,
      children: (
        <p>Only the accounts that run signing can give it to someone.</p>
      ),
    };
  },
});

const LOOK_AGAIN: Partial<Record<Answer, string>> = {
  changed:
    "Something changed after you looked. Read the statement, open both files again, then tick both boxes again.",
  lookAgain:
    "You opened the files more than 30 minutes ago. Open both again, then tick both boxes again.",
};

const NOT_PUBLISHED = "Not published.";

const TICKS = { statement: "ob-tick-statement", sample: "ob-tick-sample" };

/** The card to publish a document from, or why that can't be done now. */
export function PublishIt(props: PublishProps) {
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <section className="admin-card">
          <h2 className="admin-card__title">Publish it</h2>
          <div className="admin-gate__error" role="alert">
            Nothing can be published until this page knows.
          </div>
          <div className="admin-actions admin-actions--flush">
            <Button variant="secondary" onClick={retry}>
              Look again
            </Button>
          </div>
        </section>
      )}
    >
      <Publishing {...props} />
    </ScreenBoundary>
  );
}

function Publishing(props: PublishProps) {
  const { token, look, back } = props;
  const now = useQuery(api.paperPublishing.canPublish, { token });
  /** What the server said last, until it says something else by itself. */
  const [said, setSaid] = useState<{ state: string; at?: Now } | null>(null);
  /** Publishing changes `now` too, often before the answer is here. */
  const [sending, setSending] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const latest = useRef(now);
  latest.current = now;
  const state = sending
    ? "open"
    : said && (said.state === "unanswered" || said.at === now)
      ? said.state
      : now?.state;

  const open = useRef(false);
  useEffect(() => {
    open.current = state === "open";
    // A question that can't be answered with yes any more goes away.
    recheckQuestions();
  }, [state]);
  useEffect(() => {
    // The button that was pressed is gone, so this is read instead.
    if (said) card.current?.focus();
  }, [said]);

  if (!now || !state) {
    return (
      <div className="admin-live" role="status">
        <p className="admin-note">Checking if this can be published…</p>
      </div>
    );
  }
  if (state === "open") {
    return look.files ? (
      <PublishForm
        {...props}
        isOpen={() => open.current}
        onSending={setSending}
        onRefused={(refused) => setSaid({ state: refused, at: latest.current })}
      />
    ) : null;
  }
  return (
    <div ref={card} tabIndex={-1}>
      {state === "unanswered" ? (
        <section className="admin-card">
          <h2 className="admin-card__title">Publish it</h2>
          <div className="admin-gate__error" role="alert">
            <strong>We didn't get an answer.</strong>
            <p>
              We can't tell if it was published. Look at the list before you try
              again.
            </p>
          </div>
          <div className="admin-actions admin-actions--flush">
            <Button onClick={back.onOpen}>Look at the list</Button>
          </div>
        </section>
      ) : state === "already" ? (
        <Note icon="info" title="Another document is published already">
          <p>
            Only one document can be published for now. You can still look at
            this one.
          </p>
        </Note>
      ) : (
        <Note icon="info" title="Nothing can be published yet">
          <p>
            The words about signing online are still a draft. Tell whoever looks
            after the site. You can still look at both files.
          </p>
        </Note>
      )}
    </div>
  );
}

function PublishForm({
  token,
  draft: { sha256, words },
  look,
  isOpen,
  onSent,
  onUnanswered,
  onSending,
  onPublished,
  onRefused,
}: PublishProps & {
  isOpen: () => boolean;
  onSending: (sending: boolean) => void;
  onRefused: (state: Answer | "unanswered") => void;
}) {
  const publish = useAction(api.paperPublishing.publish);
  const askHere = useAskHere();
  const [ticks, setTicks] = useState({ statement: false, sample: false });
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const agree =
    words.act === "agreed"
      ? "The statement says that they agree to it."
      : "The statement says that they received it.";
  const missing = [
    !look.seen.document && {
      at: fileRow("document"),
      text: "Open the document.",
    },
    !look.seen.sample && {
      at: fileRow("sample"),
      text: "Open the sample of the signed copy.",
    },
    !ticks.statement && {
      at: TICKS.statement,
      text: "Tick that the statement and the document have been checked.",
    },
    !ticks.sample && {
      at: TICKS.sample,
      text: "Tick that you looked at every page of the sample.",
    },
  ].filter((item) => item !== false);

  const send = async (password: string): Promise<string | Answered> => {
    const { files } = look;
    if (!files) return { show: () => {} };
    const { sampleSha256, wordsSha256 } = files;
    look.setAgain(null);
    onSent(true);
    onSending(true);
    try {
      const said = await publish({
        ...{ token, sha256, sampleSha256, wordsSha256, password },
        statementChecked: ticks.statement,
        sampleChecked: ticks.sample,
      });
      const wrong = passwordProblem(said);
      if (wrong) {
        onSending(false);
        onSent(false);
        return wrong;
      }
      return {
        show: () => finish(said),
        failure: said.result === "published" ? undefined : NOT_PUBLISHED,
      };
    } catch (err) {
      const failure = failureText(err, "We didn't get an answer.");
      return {
        show: () => {
          if (!here.current) return;
          onSending(false);
          if (!(err instanceof ConvexError)) {
            onUnanswered();
            return onRefused("unanswered");
          }
          onSent(false);
          if (isFinal(failure)) look.giveUp(failure);
          else setProblem(failure);
        },
        failure,
      };
    }
  };
  const finish = (said: Said) => {
    // They may have gone Back, or their session ended, while it was on its way.
    if (!here.current) return;
    if (said.result === "published") return onPublished(said.taskId);
    onSending(false);
    onSent(false);
    const why = LOOK_AGAIN[said.result];
    if (why) look.lookAgain(why);
    else if (said.result === "already" || said.result === "draftWording") {
      onRefused(said.result);
    } else setProblem(NOT_PUBLISHED);
  };

  const press = () => {
    setProblem("");
    setTried(true);
    const [first] = missing;
    if (first) return focusIn(first.at);
    askHere({
      text: `Publish “${words.title}”?`,
      more: "You can't change it or take it back from this page afterwards. You can only stop it from being given to anyone new. Nobody gets it until it's given to someone.",
      yes: "Publish",
      no: "Go back",
      password: { saving: "Publishing…", send },
      holds: isOpen,
    });
  };

  return (
    <section className="admin-card">
      <h2 className="admin-card__title">Publish it</h2>
      {tried && missing.length > 0 ? (
        <div className="admin-gate__error ob-missing" role="alert">
          <strong>Not published yet</strong>
          <ul>
            {missing.map(({ at, text }) => (
              <li key={at}>
                <a
                  href={`#${at}`}
                  onClick={(event) => {
                    event.preventDefault();
                    focusIn(at);
                  }}
                >
                  {text}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <fieldset className="adm-plain-group ob-confirm">
        <legend className="admin-sr-only">Confirm both</legend>
        <div id={TICKS.statement}>
          <Checkbox
            label={`This exact statement and this document have been checked and may be used. ${agree}`}
            checked={ticks.statement}
            onChange={(statement) => setTicks((now) => ({ ...now, statement }))}
          />
        </div>
        <div id={TICKS.sample}>
          <Checkbox
            label="I looked at every page of the sample, and it is right."
            checked={ticks.sample}
            onChange={(sample) => setTicks((now) => ({ ...now, sample }))}
          />
        </div>
      </fieldset>
      <p className="admin-note">
        After you publish it, you can't change it or take it back from this
        page. You can only stop it from being given to anyone new.
      </p>
      {problem ? (
        <div className="admin-gate__error" role="alert">
          {problem}
        </div>
      ) : null}
      <div className="admin-actions admin-actions--flush">
        <Button onClick={press}>Publish</Button>
      </div>
    </section>
  );
}

/** Goes to the button or the tick that something is still asked of. */
function focusIn(id: string) {
  document
    .getElementById(id)
    ?.querySelector<HTMLElement>("button, input")
    ?.focus();
}
