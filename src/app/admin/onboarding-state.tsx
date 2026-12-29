import { Icon, type IconName } from "@/components/ds";

type Simple =
  | "to-do"
  | "started"
  | "watched"
  | "agreed"
  /** Sent "I don't want to sign"; no refusal recorded. Still open. */
  | "said-no"
  /** A refusal is recorded. Still open. */
  | "refused"
  | "not-for-work-type"
  | "work-type-not-set"
  | "replaced"
  | "copy-not-ready"
  | "notice-not-assigned"
  | "never-any-task";

/** Why a task was closed: only for HR and the owner, and left out for one who
 * doesn't get it. The person's version can't take it. */
type NoReason = { reason?: never };
type MayHaveReason = { reason?: string };
type Closed = { by: string; on: string };

/** For display only. Names and dates are ready text. */
type State<Reason> =
  | ({ kind: Simple } & NoReason)
  /** A recorded refusal stays in view, whatever happened after it. */
  | ({ kind: "received"; refusedOn?: string } & NoReason)
  | ({ kind: "agreed-after-refusal"; refusedOn: string } & NoReason)
  | ({ kind: "w9-signed"; on: string } & NoReason)
  /** The same document, before. Stands beside the task's own state. */
  | ({ kind: "refused-earlier" | "said-no-earlier"; on: string } & NoReason)
  | ({ kind: "closed-own"; on: string; refusedOn?: string } & Reason)
  /** "notice-closed": the no-coverage notice, closed by hand. */
  | ({ kind: "closed" | "notice-closed" } & Closed & Reason)
  | ({ kind: "closed-after-refusal"; refusedOn: string } & Closed & Reason);

export type PersonState = State<NoReason>;
export type HrState = State<MayHaveReason>;

type Row = [
  icon: IconName | null,
  /** Null: the person is not told. */
  person: string | null,
  hr: string,
  color?: string,
];

const GREEN = "var(--adm-ok)";
const RED = "var(--adm-danger)";

const closedBy = ({ by, on }: Closed) => `Closed by ${by}, ${on}`;

function row(state: HrState): Row {
  switch (state.kind) {
    case "to-do":
      return ["circle-dashed", "To do", "To do"];
    case "started":
      return ["circle-dashed", "Started", "To do"];
    case "watched":
      return ["circle-check", "Done", "Done, watched here", GREEN];
    case "received":
      return ["circle-check", "Received", "Received here", GREEN];
    case "agreed":
      return ["pencil", "Agreed and signed", "Agreed and signed here", GREEN];
    case "w9-signed":
      return ["pencil", "Signed", `W-9 signed on ${state.on}`, GREEN];
    case "said-no":
      return [
        "pen-off",
        "You said you do not want to sign",
        "Said they don't want to sign",
      ];
    case "refused":
      return ["pen-off", "A refusal was recorded", "Refused to sign", RED];
    case "closed":
    case "closed-after-refusal":
      return ["circle-slash-2", closedBy(state), closedBy(state)];
    case "notice-closed":
      return [
        "circle-slash-2",
        closedBy(state),
        `No-coverage notice closed by hand. This site has no record of it.${state.reason ? " See the reason." : ""}`,
      ];
    case "closed-own":
      return [
        "circle-slash-2",
        `Closed by yourself, ${state.on}`,
        `Closed by themselves, ${state.on}`,
      ];
    case "agreed-after-refusal":
      return ["pencil", "Agreed and signed", "Agreed and signed", GREEN];
    case "refused-earlier":
      return ["history", null, `Refused earlier, ${state.on}`];
    case "said-no-earlier":
      return ["history", null, `Said no earlier, ${state.on}`];
    case "not-for-work-type":
      return [
        "triangle-alert",
        "Not meant for your work type",
        "Doesn't fit their work type",
      ];
    case "work-type-not-set":
      return [
        "triangle-alert",
        "Your work type isn't set yet",
        "Doesn't fit their work type",
      ];
    case "replaced":
      return ["history", "Replaced", "Replaced"];
    case "copy-not-ready":
      return ["triangle-alert", "Your copy is being made", "Copy not ready"];
    case "notice-not-assigned":
      return ["triangle-alert", null, "No-coverage notice not assigned"];
    case "never-any-task":
      return [null, null, "No onboarding set"];
  }
}

/** What happened with a task, as an icon and words. On someone's own page the
 * viewer is always "person", also for HR and the owner. */
export function OnboardingState({
  viewer,
  state,
}:
  | { viewer: "person"; state: PersonState }
  | { viewer: "hr"; state: HrState }) {
  const [icon, person, hr, color] = row(state);
  const forHr = viewer === "hr";
  const words = forHr ? hr : person;
  if (words === null) return null;
  return (
    <span className="admin-row__main">
      <span className="admin-row__title" style={{ color }}>
        {icon ? <Icon name={icon} size={16} /> : null} {words}
      </span>
      {"refusedOn" in state && state.refusedOn ? (
        <span className="admin-row__meta">
          {" "}
          A refusal is on record from {state.refusedOn}.
        </span>
      ) : null}
      {forHr && state.kind === "notice-closed" ? (
        <span className="admin-row__meta"> {closedBy(state)}</span>
      ) : null}
      {forHr && state.reason ? (
        <span className="admin-row__meta adm-history__reason">
          {" "}
          Reason: {state.reason}
        </span>
      ) : null}
    </span>
  );
}
