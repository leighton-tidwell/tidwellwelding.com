"use client";

import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { recheckQuestions, useAskHere } from "./ask";
import { failureText } from "./failure-text";
import { daysAgo, formatAgo, formatDay } from "./figures";
import { ScreenLink } from "./links";
import { Note } from "./note";
import { needsAnotherGiver, type Paper } from "./paper";
import {
  Again,
  type Did,
  NO_OWNER,
  nameId,
  type PaperProps,
  Refused,
  Unanswered,
} from "./paper-common";
import { type Answered, passwordProblem } from "./password-form";
import { Email, ScreenBoundary } from "./shell";

type Person = FunctionReturnType<typeof api.paperGiving.person>;
type UserId = Id<"adminUsers">;
type Holder = Paper["holders"][number];

/** Why it wasn't given, or that nobody can tell. After `details` they can try again. */
type Failure = {
  kind: "person" | "details" | "refused" | "unanswered";
  text: string;
};

/** Until then an account is new, and may not be who they think. */
const NEW_FOR_DAYS = 14;

const PERSON = "ob-give-person";

const LOST =
  "This person can't get it now. Their account or work type has changed. Pick again.";

/** The last press on a button that gives. An older one is asked about no more: its
 * question could take the place of the newer one, for somebody of the same name. */
let newest: symbol | undefined;

/** They gave it a moment ago, for as long as that person has this same task open. */
function given(taskId: Paper["taskId"], userId: UserId): Did {
  let task: Holder["assignmentId"] | undefined;
  return {
    taskId,
    says: ({ holders, withdrawnAt }) => {
      const holder = holders.find((each) => each.userId === userId);
      if (holder?.state !== "toDo" || withdrawnAt) return null;
      task ??= holder.assignmentId;
      if (holder.assignmentId !== task) return null;
      return {
        icon: "circle-check",
        title: `${holder.name} has it now.`,
        children: <p>It shows under their tasks.</p>,
      };
    },
  };
}

/** The files of the document and, under them, giving it to somebody, also while others
 * have it. */
export function GiveIt(props: PaperProps & { files: ReactNode }) {
  const { files, paper } = props;
  const { active, withdrawnAt, runsSigning } = paper;
  if (!active || withdrawnAt || needsAnotherGiver(paper)) return files;
  if (paper.mayGiveAnyone) {
    return (
      <ScreenBoundary
        fallback={(retry) => (
          <>
            {files}
            <Card>
              <p className="admin-gate__error" role="alert">
                We couldn't get the list of people.
              </p>
              <Again onClick={retry} />
            </Card>
          </>
        )}
      >
        <Giving {...props} />
      </ScreenBoundary>
    );
  }
  return (
    <>
      {files}
      <Card>
        {runsSigning === "nobody" && !paper.hasGivePermission ? (
          <Note icon="triangle-alert" title="Nobody can give this right now">
            <p>{NO_OWNER}</p>
          </Note>
        ) : (
          <NotNow title="It can't be given right now" />
        )}
      </Card>
    </>
  );
}

function Giving({
  files,
  onOpenPeople,
  ...props
}: PaperProps & { files: ReactNode }) {
  const { token, paper } = props;
  const { taskId, title, holders } = paper;
  const people = useQuery(api.paperGiving.people, { token, taskId });
  const [pick, setPick] = useState("");
  const [tried, setTried] = useState(false);
  const inList = people?.find(({ userId }) => userId === pick);
  const picked = inList?.had === "hasIt" ? undefined : inList;
  const latest = useRef(people);
  latest.current = people;
  const onDid = (did: Did) => {
    setPick("");
    props.onDid(did);
  };
  const { failure, setFailure, looking, ask } = useGiving(
    { ...props, onDid },
    people,
  );

  if (failure?.kind === "unanswered") {
    return (
      <Card>
        <Unanswered unknown="they got it" onAgain={() => setFailure(null)} />
      </Card>
    );
  }
  const lost = failure?.kind === "person" || Boolean(people && pick && !inList);
  const canGetIt = people?.some(({ had }) => had !== "hasIt");
  const wrong = people && (lost && canGetIt ? LOST : failure?.text);
  const press = () => {
    setTried(!picked);
    if (!picked || lost) {
      document.getElementById(PERSON)?.focus();
      return;
    }
    const { userId, had } = picked;
    void ask(userId, {
      ...(had === "closed"
        ? againWords(title)
        : { text: (name) => `Give it to ${name}?`, yes: "Give it" }),
      // The list can be on its way again, such as right after Back and Forward.
      holds: (paper) =>
        paper.mayGiveAnyone &&
        (!latest.current ||
          latest.current.some(
            (person) => person.userId === userId && person.had === had,
          )),
    });
  };
  return (
    <>
      {files}
      <Card>
        {failure?.kind === "refused" && !lost ? (
          <Refused>{failure.text}</Refused>
        ) : (
          <>
            {canGetIt && holders.some(({ state }) => state !== "closed") ? (
              <p>You can give it to someone else too.</p>
            ) : null}
            {wrong && canGetIt ? (
              <p className="admin-gate__error" role="alert">
                {wrong}
              </p>
            ) : wrong ? (
              <Refused>{wrong}</Refused>
            ) : null}
            {people === undefined ? (
              <div className="admin-live" role="status">
                <p className="admin-note">Getting the list of people…</p>
              </div>
            ) : people.length === 0 ? (
              <Note icon="info" title="Nobody can get it yet">
                <WhoCan onOpenPeople={onOpenPeople} />
              </Note>
            ) : !canGetIt ? (
              <WhoCan onOpenPeople={onOpenPeople} />
            ) : (
              <>
                <Select
                  id={PERSON}
                  label="Person"
                  placeholder="Pick a person"
                  hint="The list has active people saved as contractors."
                  options={people.map(({ userId, name, email, had, you }) => ({
                    value: userId,
                    label: `${name}${you ? " (you)" : ""} (${email})${had === "hasIt" ? " · Has it already" : ""}`,
                    disabled: had === "hasIt",
                  }))}
                  value={picked && !lost ? pick : ""}
                  error={
                    tried && !picked && !lost ? "Pick a person." : undefined
                  }
                  disabled={looking}
                  onChange={(userId) => {
                    setPick(userId);
                    setFailure(null);
                  }}
                />
                <p className="admin-note">
                  Tell them first. Their page says to ask the office if they
                  prefer paper, and lets them say that they don't want to sign.
                </p>
                <div className="admin-actions admin-actions--flush">
                  <Button ariaBusy={looking} onClick={press}>
                    Give to someone
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </Card>
    </>
  );
}

/** Who can get it, in the place of a list with nobody to pick. */
const WhoCan = ({ onOpenPeople }: Pick<PaperProps, "onOpenPeople">) => (
  <p>
    It can only go to an active account that's marked as a contractor. You set
    the work type in{" "}
    <ScreenLink to={{ name: "people" }} onOpen={onOpenPeople}>
      People
    </ScreenLink>
    .
  </p>
);

const againWords = (title: string) => ({
  text: (name: string) => `Give it to ${name} again?`,
  more: `They get a new task for “${title}” and can sign it. The closed one stays on record.`,
  yes: "Give again",
});

/** Under somebody whose task was closed: giving it to them again. */
export function GiveAgain(props: PaperProps & { holder: Holder }) {
  const { holder } = props;
  const { active, change, withdrawnAt, runsSigning } = props.paper;
  const { userId } = holder;
  if (holder.state !== "closed" || !userId || holder.otherDecides) return null;
  if (withdrawnAt || runsSigning !== "yes") return null;
  if (change === "bringBack") {
    return (
      <p>
        This document is no longer in use. Bring it back first to give it again.
      </p>
    );
  }
  if (!active) return null;
  return <GivingAgain {...props} userId={userId} />;
}

function GivingAgain({
  holder: { assignmentId, name, problem, mayGive },
  userId,
  ...props
}: PaperProps & { holder: Holder; userId: UserId }) {
  const { title } = props.paper;
  const { failure, setFailure, looking, ask } = useGiving(props);
  if (failure?.kind === "unanswered") {
    return (
      <Unanswered unknown="they got it" onAgain={() => setFailure(null)} />
    );
  }
  if (problem) {
    return (
      <Note icon="info" title="It can't be given again now">
        <p>{name} needs an active account and the work type Contractor.</p>
      </Note>
    );
  }
  if (!mayGive) return <NotNow title="It can't be given again now" />;
  if (failure && failure.kind !== "details") {
    return <Refused>{failure.text}</Refused>;
  }
  return (
    <>
      <p>You can give it to {name} again.</p>
      {failure ? (
        <p className="admin-gate__error" role="alert">
          {failure.text}
        </p>
      ) : null}
      <div className="admin-actions admin-actions--flush">
        <Button
          variant="secondary"
          ariaBusy={looking}
          ariaDescribedBy={nameId(assignmentId)}
          onClick={() =>
            void ask(userId, {
              ...againWords(title),
              holds: ({ holders }) =>
                holders.some((each) => each.userId === userId && each.mayGive),
            })
          }
        >
          Give again
        </Button>
      </div>
    </>
  );
}

/** Asks about one person, with what is known of their account, and gives it to
 * them with a yes and the password. `seen` is what else a refusal goes by. */
function useGiving({ token, paper, onDid }: PaperProps, seen: unknown = null) {
  const convex = useConvex();
  const give = useMutation(api.paperGiving.give);
  const askHere = useAskHere();
  const [looking, setLooking] = useState(false);
  const [failed, setFailed] = useState<
    (Failure & { paper: Paper; seen: unknown }) | null
  >(null);
  const latest = useRef({ paper, seen });
  latest.current = { paper, seen };
  // A question that can't be answered with yes any more goes away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the question is checked against, through `latest`
  useEffect(() => recheckQuestions(), [paper, seen]);

  const setFailure = (failure: Failure | null) =>
    setFailed(failure && { ...failure, ...latest.current });
  const ask = async (
    userId: UserId,
    words: {
      text: (name: string) => string;
      more?: string;
      yes: string;
      /** Whether the answer can still be yes. */
      holds: (paper: Paper) => boolean;
    },
  ) => {
    const press = Symbol();
    newest = press;
    const { taskId } = paper;
    setFailure(null);
    setLooking(true);
    let person: Person;
    try {
      person = await convex.query(api.paperGiving.person, { token, userId });
    } catch (err) {
      return setFailure({
        kind: err instanceof ConvexError ? "person" : "details",
        text: failureText(
          err,
          "We couldn't get the details of their account. Try again.",
        ),
      });
    } finally {
      setLooking(false);
    }
    if (newest !== press) return;
    const send = async (password: string): Promise<string | Answered> => {
      const before = latest.current;
      try {
        const said = await give({ token, userId, taskId, password });
        return (
          passwordProblem(said) ?? {
            show: () => onDid(given(taskId, userId)),
          }
        );
      } catch (err) {
        const text = failureText(err);
        const { paper, seen } = latest.current;
        const same = paper === before.paper && seen === before.seen;
        const refused = same ? "refused" : "details";
        const kind = err instanceof ConvexError ? refused : "unanswered";
        return { show: () => setFailure({ kind, text }), failure: text };
      }
    };
    askHere({
      text: words.text(person.name),
      about: <WhoItIs person={person} />,
      more: words.more,
      yes: words.yes,
      no: "Go back",
      password: { saving: "Giving…", send },
      holds: () => words.holds(latest.current.paper),
    });
    // They may have gone Back, or it changed, while the details were on their way.
    recheckQuestions();
  };

  // What the server said no to can be fine once something changed.
  const mayPass = failed?.kind === "refused" || failed?.kind === "person";
  const over = mayPass && (failed.paper !== paper || failed.seen !== seen);
  return { failure: over ? null : failed, setFailure, looking, ask };
}

/** Two people can have the same name, so this says more than that. */
function WhoItIs({
  person: { name, email, createdAt, invitedBy },
}: {
  person: Person;
}) {
  return (
    <div className="ob-person">
      <p className="ob-person__who">
        <strong>{name}</strong>
        <Email address={email} />
      </p>
      <p>
        Account made: {formatDay(createdAt)}, {formatAgo(createdAt)}
      </p>
      <p>
        Invited by:{" "}
        {typeof invitedBy === "string" ? "Not known" : invitedBy.name}
      </p>
      {daysAgo(createdAt) < NEW_FOR_DAYS ? (
        <Note icon="triangle-alert" title="This account is new">
          <p>
            It was made less than 14 days ago. Make sure it belongs to the right
            person.
          </p>
        </Note>
      ) : null}
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <section className="admin-card">
      <h2 className="admin-card__title">Give to someone</h2>
      <div className="adm-stack">{children}</div>
    </section>
  );
}

const NotNow = ({ title }: { title: string }) => (
  <Note icon="info" title={title}>
    <p>Ask whoever looks after the site.</p>
  </Note>
);
