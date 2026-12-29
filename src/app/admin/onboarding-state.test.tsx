import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Icon, type IconName } from "@/components/ds";
import { type HrState, OnboardingState } from "./onboarding-state";

afterEach(cleanup);

const by = "Dana Example";
const on = "Mar 3, 2026";
const refusedOn = "Feb 2, 2026";
const reason = "Paper copy signed at the shop.";
const CLOSED = "Closed by Dana Example, Mar 3, 2026";
const RECORD = "A refusal is on record from Feb 2, 2026.";
const NOTICE =
  "No-coverage notice closed by hand. This site has no record of it.";

/** What it says. Checks its icon is the named one, or that there is none, and
 * that a screen reader skips it. */
function read(ui: React.ReactElement, icon?: string) {
  const { container } = render(ui);
  const svg = container.querySelector("svg");
  if (icon) {
    expect(svg).toHaveClass(`lucide-${icon}`);
    expect(svg?.parentElement).toHaveAttribute("aria-hidden", "true");
  } else expect(svg).toBeNull();
  const words = container.textContent?.replace(/\s+/g, " ").trim();
  cleanup();
  return words;
}

test.each`
  state                                                  | icon                | hr                                         | person
  ${{ kind: "to-do" }}                                   | ${"circle-dashed"}  | ${"To do"}                                 | ${"To do"}
  ${{ kind: "started" }}                                 | ${"circle-dashed"}  | ${"To do"}                                 | ${"Started"}
  ${{ kind: "watched" }}                                 | ${"circle-check"}   | ${"Done, watched here"}                    | ${"Done"}
  ${{ kind: "received" }}                                | ${"circle-check"}   | ${"Received here"}                         | ${"Received"}
  ${{ kind: "received", refusedOn }}                     | ${"circle-check"}   | ${`Received here ${RECORD}`}               | ${`Received ${RECORD}`}
  ${{ kind: "agreed" }}                                  | ${"pencil"}         | ${"Agreed and signed here"}                | ${"Agreed and signed"}
  ${{ kind: "w9-signed", on }}                           | ${"pencil"}         | ${`W-9 signed on ${on}`}                   | ${"Signed"}
  ${{ kind: "said-no" }}                                 | ${"pen-off"}        | ${"Said they don't want to sign"}          | ${"You said you do not want to sign"}
  ${{ kind: "refused" }}                                 | ${"pen-off"}        | ${"Refused to sign"}                       | ${"A refusal was recorded"}
  ${{ kind: "closed", by, on }}                          | ${"circle-slash-2"} | ${CLOSED}                                  | ${CLOSED}
  ${{ kind: "closed-after-refusal", by, on, refusedOn }} | ${"circle-slash-2"} | ${`${CLOSED} ${RECORD}`}                   | ${`${CLOSED} ${RECORD}`}
  ${{ kind: "notice-closed", by, on }}                   | ${"circle-slash-2"} | ${`${NOTICE} ${CLOSED}`}                   | ${CLOSED}
  ${{ kind: "closed-own", on }}                          | ${"circle-slash-2"} | ${`Closed by themselves, ${on}`}           | ${`Closed by yourself, ${on}`}
  ${{ kind: "closed-own", on, refusedOn }}               | ${"circle-slash-2"} | ${`Closed by themselves, ${on} ${RECORD}`} | ${`Closed by yourself, ${on} ${RECORD}`}
  ${{ kind: "agreed-after-refusal", refusedOn }}         | ${"pencil"}         | ${`Agreed and signed ${RECORD}`}           | ${`Agreed and signed ${RECORD}`}
  ${{ kind: "refused-earlier", on }}                     | ${"history"}        | ${`Refused earlier, ${on}`}                | ${""}
  ${{ kind: "said-no-earlier", on }}                     | ${"history"}        | ${`Said no earlier, ${on}`}                | ${""}
  ${{ kind: "not-for-work-type" }}                       | ${"triangle-alert"} | ${"Doesn't fit their work type"}           | ${"Not meant for your work type"}
  ${{ kind: "work-type-not-set" }}                       | ${"triangle-alert"} | ${"Doesn't fit their work type"}           | ${"Your work type isn't set yet"}
  ${{ kind: "replaced" }}                                | ${"history"}        | ${"Replaced"}                              | ${"Replaced"}
  ${{ kind: "copy-not-ready" }}                          | ${"triangle-alert"} | ${"Copy not ready"}                        | ${"Your copy is being made"}
  ${{ kind: "notice-not-assigned" }}                     | ${"triangle-alert"} | ${"No-coverage notice not assigned"}       | ${""}
  ${{ kind: "never-any-task" }}                          | ${undefined}        | ${"No onboarding set"}                     | ${""}
`("$state.kind: exact words and icon", ({ state, icon, hr, person }) => {
  const own = <OnboardingState viewer="person" state={state} />;
  expect(read(<OnboardingState viewer="hr" state={state} />, icon)).toBe(hr);
  expect(read(own, person && icon)).toBe(person);
});

test.each<[HrState & { reason: string }, string, string]>([
  [{ kind: "closed", by, on, reason }, CLOSED, CLOSED],
  [
    { kind: "closed-after-refusal", by, on, refusedOn, reason },
    `${CLOSED} ${RECORD}`,
    `${CLOSED} ${RECORD}`,
  ],
  [
    { kind: "notice-closed", by, on, reason },
    `${NOTICE} See the reason. ${CLOSED}`,
    CLOSED,
  ],
  [
    { kind: "closed-own", on, reason },
    `Closed by themselves, ${on}`,
    `Closed by yourself, ${on}`,
  ],
])("$kind: HR gets the reason, the person never does", (state, hr, person) => {
  // @ts-expect-error the types refuse a reason for the person
  const own = <OnboardingState viewer="person" state={state} />;
  const forHr = <OnboardingState viewer="hr" state={state} />;
  expect(read(forHr, "circle-slash-2")).toBe(`${hr} Reason: ${reason}`);
  expect(read(own, "circle-slash-2")).toBe(person);
});

test("a viewer it doesn't know gets no reason", () => {
  const state = { kind: "closed", by, on, reason } as const;
  const other = <OnboardingState viewer={"other" as never} state={state} />;
  expect(read(other, "circle-slash-2")).toBe(CLOSED);
});

test.each<[HrState, string]>([
  [{ kind: "agreed" }, "var(--adm-ok)"],
  [{ kind: "refused" }, "var(--adm-danger)"],
  [{ kind: "to-do" }, ""],
])("%o has its color", (state, color) => {
  const { container } = render(<OnboardingState viewer="hr" state={state} />);
  const title = container.querySelector<HTMLElement>(".admin-row__title");
  expect(title?.style.color).toBe(color);
});

test.each<IconName>([
  "circle-dashed",
  "pencil",
  "pen-off",
  "circle-slash-2",
  "history",
  "eye",
  "flag",
  "lock-open",
  "info",
])("the %s icon draws", (name) => {
  expect(read(<Icon name={name} />, name)).toBe("");
});
