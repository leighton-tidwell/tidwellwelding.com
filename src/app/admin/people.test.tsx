import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Role } from "../../../convex/lib/permissions";
import { Questions } from "./ask";
import { configOf } from "./list-filters";
import PeopleScreen, { type Me } from "./people";
import {
  hasUnsaved,
  leaveSafely,
  signOutSafely,
  startSession,
} from "./unsaved-changes";

const h = vi.hoisted(() => ({
  people: [] as object[],
  sent: [] as { name: string; args: unknown }[],
  /** What the server says became of an email. */
  email: "sent" as "sent" | "unsure" | "refused",
  /** How long the server takes over a change. */
  answer: async (): Promise<void> => {},
}));
/** The screen, with whose page is open kept the way the console keeps it. */
function People({ token, me }: { token: string; me: Me }) {
  const [open, setOpen] = useState<Id<"adminUsers">>();
  return (
    <PeopleScreen
      token={token}
      me={me}
      openId={open}
      onOpen={(id) => leaveSafely(() => setOpen(id))}
      back={{
        label: "All people",
        to: { name: "people" },
        onOpen: () => leaveSafely(() => setOpen(undefined)),
      }}
      filters={{}}
      onFilters={() => {}}
      config={configOf("people")}
      onGone={() => setOpen(undefined)}
    />
  );
}
const openMe = async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /me@example.com/ }));
  return { user, box: screen.getByLabelText(/^Full name/) };
};

vi.mock("convex/react", () => {
  const send = (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    h.sent.push({ name: getFunctionName(fn), args });
    await h.answer();
    return { emailed: h.email === "sent", email: h.email };
  };
  return { useQuery: () => h.people, useMutation: send, useAction: send };
});

const account = {
  name: null,
  title: null,
  status: "active",
  supervisorId: null,
  workType: null,
  linkExpiresAt: null,
  overrides: [],
};
const ME = {
  id: "me",
  role: "owner",
  permissions: [
    "overrides.manage",
    "roles.assign",
    "time.edit.all",
    "users.invite",
    "users.manage",
  ],
} as unknown as Me;

beforeEach(() => {
  h.sent = [];
  h.email = "sent";
  h.answer = async () => {};
  h.people = [
    { ...account, id: "me", email: "me@example.com", role: "owner" },
    { ...account, id: "eli", email: "eli@example.com", role: "employee" },
  ];
});
afterEach(() => {
  cleanup();
  startSession();
});

test("you can fill in the name missing on your own account", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /me@example.com/ }));
  await user.type(screen.getByLabelText(/^Full name/), "Sam Doe{Enter}");
  expect(h.sent).toEqual([
    {
      name: "people:setName",
      args: { token: "t", userId: "me", name: "Sam Doe" },
    },
  ]);
  expect(await screen.findByText("Name saved.")).toHaveRole("status");
});

test("without a name, the box says what others see, and an empty one is not sent", async () => {
  const { user, box } = await openMe();
  expect(box).toHaveAccessibleDescription(/Others see “Unnamed owner”/);
  await user.click(screen.getByRole("button", { name: "Save name" }));
  expect(h.sent).toEqual([]);
  expect(box).toHaveFocus();
  expect(box).toHaveAccessibleDescription("Enter a name.");
});

test("a typed name is shown as saved, and leaving before that asks", async () => {
  const { user, box } = await openMe();
  render(<Questions />);
  await user.type(box, " Sam Doe ");
  const back = screen.getByRole("link", { name: /All people/ });
  await user.click(back);
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(box).toHaveValue(" Sam Doe ");

  await user.click(screen.getByRole("button", { name: "Save name" }));
  expect(box).toHaveValue("Sam Doe");
  expect(screen.getByText("Name saved.")).toBeInTheDocument();
  await user.type(box, "s");
  expect(screen.queryByText("Name saved.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await user.click(back);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByLabelText(/^Full name/)).toBeNull();
});

test("a permission a worker may never be granted can still be denied", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const permission = screen.getByLabelText(/^Permission/);
  const offered = () =>
    within(permission).queryByRole("option", { name: "Edit everyone's time" });
  expect(offered()).toBeNull();

  await user.selectOptions(screen.getByLabelText(/^Effect/), "deny");
  expect(offered()).not.toBeNull();
  await user.selectOptions(permission, "time.edit.all");
  // Back to a grant, the choice is cleared rather than kept out of sight.
  await user.selectOptions(screen.getByLabelText(/^Effect/), "grant");
  expect(permission).toHaveValue("");
  expect(
    screen.getByText(/“Edit everyone's time” can only be denied/),
  ).toHaveRole("status");
});

test("the owner is not offered tax forms as something to grant", async () => {
  const user = userEvent.setup();
  h.people = [
    { ...account, id: "pat", email: "pat@example.com", role: "hr" },
    { ...account, id: "new", email: "new@example.com", role: null },
  ];
  const me = { ...ME, permissions: [...ME.permissions, "taxforms.read"] } as Me;
  render(<People token="t" me={me} />);
  for (const email of [/pat@example.com/, /new@example.com/]) {
    await user.click(screen.getByRole("link", { name: email }));
    const offered = () =>
      within(screen.getByLabelText(/^Permission/)).queryByRole("option", {
        name: "See tax forms",
      });
    expect(offered()).toBeNull();
    await user.selectOptions(screen.getByLabelText(/^Effect/), "deny");
    expect(offered()).not.toBeNull();
    // Nothing is left unsaved, so the page can be left.
    await user.selectOptions(screen.getByLabelText(/^Effect/), "grant");
    await user.click(screen.getByRole("link", { name: "All people" }));
  }
});

test("stepping through the roles changes nothing until the button is pressed", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const role = screen.getByLabelText("Role");
  const change = screen.getByRole("button", { name: "Change role" });
  await user.click(change);
  expect(role).toHaveAccessibleDescription("Pick a different role first.");

  await user.selectOptions(role, "manager");
  expect(h.sent).toEqual([]);
  expect(role).toHaveAccessibleDescription(/Not changed yet/);

  await user.click(change);
  expect(h.sent).toEqual([
    {
      name: "people:setRole",
      args: { token: "t", userId: "eli", role: "manager" },
    },
  ]);
  expect(await screen.findByText(/^Role changed/)).toHaveRole("status");
});

test("an invite with nothing filled in says what each box needs and is not sent", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  const name = screen.getByLabelText(/^Name/);
  const email = screen.getByLabelText(/^Email/);
  await user.type(email, "ana@");
  await user.click(screen.getByRole("button", { name: "Send invite" }));
  expect(name).toHaveFocus();
  expect(name).toHaveAccessibleDescription("Enter their name.");
  expect(email).toHaveAccessibleDescription("Enter a valid email address.");
  expect(h.sent).toEqual([]);
});

test("a role picked and not saved is asked about before leaving", async () => {
  const user = userEvent.setup();
  render(
    <>
      <People token="t" me={ME} />
      <Questions />
    </>,
  );
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const role = screen.getByLabelText("Role");
  await user.selectOptions(role, "manager");
  await user.click(screen.getByRole("link", { name: "All people" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));

  // Back at what is stored, there is nothing to lose.
  await user.selectOptions(role, "employee");
  await user.click(screen.getByRole("link", { name: "All people" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("link", { name: /eli@example.com/ })).toBeTruthy();
});

test("an override with nothing filled in says what each box needs and is not sent", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  await user.click(screen.getByRole("button", { name: "Save override" }));
  const permission = screen.getByLabelText(/^Permission/);
  expect(permission).toHaveFocus();
  expect(permission).toHaveAccessibleDescription("Pick a permission.");
  expect(screen.getByLabelText(/^Reason/)).toHaveAccessibleDescription(
    /Say why this override is needed/,
  );
  expect(h.sent).toEqual([]);
});

// Enter reaches the form while the digit is still held, before the box has told
// it of a half-typed date.
test("the first Enter on a half-typed expiry says to finish the date", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  await user.selectOptions(
    screen.getByLabelText(/^Permission/),
    "users.manage",
  );
  await user.type(screen.getByLabelText(/^Reason/), "Covering for the lead");
  const expires = screen.getByLabelText(/^Expires/);
  // jsdom has no date editor, so it never reports a half-typed date itself.
  Object.defineProperty(expires, "validity", { value: { badInput: true } });
  await user.type(expires, "{Enter}");
  expect(expires).toHaveAccessibleDescription(
    "Enter a full date, like 03/14/2027.",
  );
  fireEvent.keyUp(expires);
  expect(expires).toHaveAccessibleDescription(
    "Enter a full date, like 03/14/2027.",
  );
  expect(h.sent).toEqual([]);
});

test("two quick presses on Send invite send one", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
  await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
  const send = screen.getByRole("button", { name: "Send invite" });
  // Both before the screen is drawn again.
  await act(async () => {
    send.click();
    send.click();
  });
  expect(h.sent).toHaveLength(1);
});

test.each([
  [
    "whose answer is lost makes no claim about it",
    new Error("Connection lost while action was in flight"),
    "We can't tell if everything was saved.",
  ],
  [
    "that is refused was not saved",
    new ConvexError("They already have an account."),
    "Your changes were not saved.",
  ],
])("with Sign out waiting, an invite %s", async (_, err, says) => {
  const user = userEvent.setup();
  render(
    <>
      <Questions />
      <People token="t" me={ME} />
    </>,
  );
  await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
  await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
  let fail = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      fail = () => reject(err);
    });
  await user.click(screen.getByRole("button", { name: "Send invite" }));
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Your changes are still being sent/,
  );
  await act(async () => fail());
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    `${says} Sign out anyway?`,
  );
  expect(leave).not.toHaveBeenCalled();
  // One yes is enough, though the form still holds what was typed.
  await user.click(screen.getByRole("button", { name: "Sign out anyway" }));
  expect(leave).toHaveBeenCalledTimes(1);
});

test("Sign out waits for Deactivate too, pressed while a name is saved", async () => {
  const user = userEvent.setup();
  render(
    <>
      <Questions />
      <People token="t" me={ME} />
    </>,
  );
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const ends: ((err?: Error) => void)[] = [];
  h.answer = () =>
    new Promise((resolve, reject) => {
      ends.push((err) => (err ? reject(err) : resolve()));
    });
  await user.type(screen.getByLabelText(/^Full name/), "Eli Park");
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await user.click(screen.getByRole("button", { name: "Deactivate" }));
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  await act(async () => ends[0]?.());
  expect(leave).not.toHaveBeenCalled();
  await act(async () => ends[1]?.(new ConvexError("They run a job.")));
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Some of your changes were not saved. Sign out anyway?",
  );
});

test("giving someone your own role says so where it can still be read", async () => {
  const manager = { ...ME, role: "manager" } as Me;
  const page = () => (
    <div className="adm">
      <People token="t" me={manager} />
    </div>
  );
  const user = userEvent.setup();
  const { rerender } = render(page());
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  await user.selectOptions(screen.getByLabelText("Role"), "manager");
  h.people = h.people.map((p) => ({ ...p, role: "manager" }));
  await user.click(screen.getByRole("button", { name: "Change role" }));
  rerender(page());
  expect(await screen.findByText(/^Role changed/)).toHaveRole("status");
  expect(screen.queryByLabelText("Role")).toBeNull();
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

test("two people with the same name can be told apart as supervisors", async () => {
  const twin = { ...account, name: "Jo Reyes", role: "manager" };
  h.people = [
    ...h.people,
    { ...twin, id: "jo1", email: "jo1@example.com" },
    { ...twin, id: "jo2", email: "jo2@example.com" },
  ];
  const user = userEvent.setup();
  const me = {
    ...ME,
    permissions: [...ME.permissions, "supervision.manage"],
  } as Me;
  render(<People token="t" me={me} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const offered = within(
    screen.getAllByLabelText(/^Supervisor/).at(-1) as HTMLElement,
  );
  expect(offered.getByRole("option", { name: /jo1@/ })).toBeTruthy();
  expect(offered.getByRole("option", { name: /jo2@/ })).toBeTruthy();
});

test("going back to the old role while the new one is saved is kept as a choice", async () => {
  let saved = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      saved = resolve;
    });
  const user = userEvent.setup();
  const { rerender } = render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const role = screen.getByLabelText("Role");
  await user.selectOptions(role, "manager");
  await user.click(screen.getByRole("button", { name: "Change role" }));
  await user.selectOptions(role, "employee");
  h.people = [
    h.people[0] as object,
    { ...account, id: "eli", email: "eli@example.com", role: "manager" },
  ];
  await act(async () => saved());
  rerender(<People token="t" me={ME} />);
  expect(role).toHaveValue("employee");
  expect(role).toHaveAccessibleDescription(/Not changed yet/);
});

test("going back to the old role while a save fails leaves nothing unsaved", async () => {
  let refuse = (_: Error) => {};
  h.answer = () =>
    new Promise((_, reject) => {
      refuse = reject;
    });
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const role = screen.getByLabelText("Role");
  await user.selectOptions(role, "manager");
  await user.click(screen.getByRole("button", { name: "Change role" }));
  await user.selectOptions(role, "employee");
  expect(hasUnsaved()).toBe(true);
  await act(async () => refuse(new Error("offline")));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The role was not changed. Try again.",
  );
  expect(role).toHaveValue("employee");
  expect(role).toBeValid();
  expect(hasUnsaved()).toBe(false);
});

const SAVE = "Save work type";
/** Eli's page. `change` is somebody else's, made while it is open. */
const openEli = async (person: object, me: object = {}) => {
  const page = () => (
    <>
      <People token="t" me={{ ...ME, ...me } as Me} />
      <Questions />
    </>
  );
  const store = (to: object) => {
    h.people = h.people.map((p, i) => (i === 1 ? { ...p, ...to } : p));
  };
  store(person);
  const user = userEvent.setup();
  const { rerender } = render(page());
  await user.click(screen.getByRole("link", { name: /eli@example.com/ }));
  const save = () => user.click(screen.getByRole("button", { name: SAVE }));
  const change = (to: object) => {
    store(to);
    rerender(page());
  };
  return { user, save, change };
};
const shown = () =>
  screen.getByText("Work type", { selector: "dt" }).nextElementSibling;
const choice = (name: RegExp) => screen.getByRole("radio", { name });

test.each([
  ["employee", "On payroll"],
  ["contractor", "Contractor"],
  [null, "Not set"],
])(
  "a work type of %s reads as %s, also without the right to set it",
  async (workType, words) => {
    await openEli({ workType }, { role: "hr", permissions: ["users.read"] });
    expect(shown()).toHaveTextContent(words);
    expect(screen.queryByRole("button", { name: SAVE })).toBeNull();
  },
);

test.each(["owner", "developer"])(
  "a page of role %s with no work type only says Not set",
  async (role) => {
    await openEli({ role }, { role: "developer" });
    expect(shown()).toHaveTextContent(/^Not set$/);
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    expect(h.sent).toEqual([]);
  },
);

test("the work type card is only there for people below you", async () => {
  const { change } = await openEli({ status: "deactivated" });
  expect(screen.getByRole("button", { name: SAVE })).toBeInTheDocument();
  change({ role: "owner" });
  expect(screen.queryByRole("button", { name: SAVE })).toBeNull();
  cleanup();
  await openMe();
  expect(shown()).toHaveTextContent("Not set");
  expect(screen.queryByRole("button", { name: SAVE })).toBeNull();
});

test("a work type is chosen, then saved, and never guessed", async () => {
  const { user, save } = await openEli({});
  const group = screen.getByRole("group", { name: "Work type" });
  expect(group).toHaveAccessibleDescription(/It isn't set yet\.$/);
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  await save();
  expect(group).toHaveFocus();
  expect(group).toHaveAccessibleDescription(/^Choose Contractor or On payroll/);
  expect(h.sent).toEqual([]);

  await user.click(choice(/Contractor/));
  await save();
  expect(h.sent).toEqual([
    {
      name: "people:setWorkType",
      args: { token: "t", userId: "eli", workType: "contractor" },
    },
  ]);
  expect(screen.getByText("Work type saved.")).toHaveRole("status");
});

test("a work type not saved yet outlasts a refusal, leaving and somebody else's change", async () => {
  h.answer = () => Promise.reject(new ConvexError("Not below you."));
  const { user, save, change } = await openEli({});
  await user.click(choice(/Contractor/));
  await save();
  expect(screen.getByRole("alert")).toHaveTextContent("Not below you.");
  await user.click(screen.getByRole("link", { name: "All people" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  change({ workType: "employee" });
  expect(shown()).toHaveTextContent("On payroll");
  expect(choice(/Contractor/)).toBeChecked();
  expect(hasUnsaved()).toBe(true);
});

test("a work type put back or saved leaves nothing unsaved, and follows somebody else's change", async () => {
  const { user, save, change } = await openEli({ workType: "employee" });
  await user.click(choice(/Contractor/));
  await user.click(choice(/On payroll/));
  expect(hasUnsaved()).toBe(false);
  change({ workType: "contractor" });
  expect(choice(/Contractor/)).toBeChecked();
  expect(hasUnsaved()).toBe(false);

  await user.click(choice(/On payroll/));
  await save();
  change({ workType: "employee" });
  change({ workType: "contractor" });
  expect(choice(/Contractor/)).toBeChecked();
  expect(hasUnsaved()).toBe(false);
});

test.each([
  ["goes through is kept as a choice", true],
  ["is refused leaves nothing unsaved", false],
])("the old work type picked back while a save %s", async (_, saves) => {
  let answer = () => {};
  h.answer = () =>
    new Promise((resolve, reject) => {
      answer = saves
        ? resolve
        : () => reject(new ConvexError("Not below you."));
    });
  const { user, save, change } = await openEli({ workType: "employee" });
  await user.click(choice(/Contractor/));
  await save();
  await user.click(choice(/On payroll/));
  await act(async () => answer());
  expect(choice(/On payroll/)).toBeChecked();

  // Now stored: by this save, or by somebody else after the refusal.
  change({ workType: "contractor" });
  expect(choice(saves ? /On payroll/ : /Contractor/)).toBeChecked();
  expect(hasUnsaved()).toBe(saves);
});

test("a refused invite brings the server's words into view and keeps the choice", async () => {
  h.answer = () => Promise.reject(new ConvexError("Already has an account."));
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
  await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
  await user.click(choice(/Contractor/));
  scrolled.mockClear();
  await user.click(screen.getByRole("button", { name: "Send invite" }));
  const said = screen.getByRole("alert");
  expect(said).toHaveTextContent("Already has an account.");
  expect(scrolled.mock.contexts.at(-1)).toContainElement(said);
  expect(choice(/Contractor/)).toBeChecked();
});

/** Which is chosen in the invite: Contractor, On payroll. */
const radios = () =>
  screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).checked);
const CONTRACTOR = [true, false];
const PAYROLL = [false, true];
const NEITHER = [false, false];
const openInvite = (role: Role) => {
  const user = userEvent.setup();
  render(
    <>
      <People token="t" me={{ ...ME, role } as Me} />
      <Questions />
    </>,
  );
  const as = (to: Role) =>
    user.selectOptions(screen.getByRole("combobox", { name: "Role" }), to);
  /** What the server gets. */
  const send = async () => {
    await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
    await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
    await user.click(screen.getByRole("button", { name: "Send invite" }));
    return h.sent.at(-1)?.args;
  };
  return { user, as, send };
};
const clearChoice = () =>
  screen.queryByRole("button", { name: "Clear choice" });

test("an invite sends Contractor unless On payroll is picked", async () => {
  const { user, send } = openInvite("owner");
  expect(screen.getAllByRole("radio")[0]).toBe(choice(/Contractor/));
  expect(radios()).toEqual(CONTRACTOR);
  expect(hasUnsaved()).toBe(false);
  expect(await send()).toHaveProperty("workType", "contractor");

  await user.click(choice(/On payroll/));
  expect(hasUnsaved()).toBe(true);
  expect(clearChoice()).toBeNull();
  expect(await send()).toHaveProperty("workType", "employee");
  expect(radios()).toEqual(CONTRACTOR);
  expect(hasUnsaved()).toBe(false);
});

test.each(["owner", "developer"] as const)(
  "the work type in an invite for the role %s may stay empty",
  async (role) => {
    const { user, as, send } = openInvite("developer");
    await as(role);
    expect(radios()).toEqual(NEITHER);
    expect(await send()).not.toHaveProperty("workType");
    expect(radios()).toEqual(CONTRACTOR);

    await as(role);
    await user.click(choice(/Contractor/));
    expect(await send()).toHaveProperty("workType", "contractor");

    await as(role);
    await user.click(choice(/On payroll/));
    await user.click(clearChoice() as HTMLElement);
    expect(screen.getByRole("group", { name: "Work type" })).toHaveFocus();
    expect(await send()).not.toHaveProperty("workType");
  },
);

test("the work type in an invite follows the role", async () => {
  const { user, as } = openInvite("developer");
  await user.click(choice(/On payroll/));
  await as("manager");
  expect(radios()).toEqual(PAYROLL);
  await as("owner");
  expect(radios()).toEqual(NEITHER);
  await user.click(choice(/On payroll/));
  await as("developer");
  expect(radios()).toEqual(PAYROLL);
  await as("hr");
  expect(radios()).toEqual(CONTRACTOR);
});

test("a reset whose email may have gone out says so", async () => {
  h.email = "unsure";
  const { user } = await openEli({ linkExpiresAt: null });
  await user.click(screen.getByRole("button", { name: "Send reset" }));
  expect(
    await screen.findByText(
      /^We can't tell if the email went out\. Ask them to check for it before you send another\.$/,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([
  ["active", "Send reset", /^Reset link not sent: the email didn't go out/],
  [
    "invited",
    "Re-send invite",
    /^New invite not sent: the email didn't go out/,
  ],
])(
  "an email to an %s account that didn't go out is an error",
  async (status, button, says) => {
    h.email = "refused";
    const { user } = await openEli({ status, linkExpiresAt: null });
    await user.click(screen.getByRole("button", { name: button }));
    expect(await screen.findByRole("alert")).toHaveTextContent(says);
    expect(screen.queryByText("Sending…")).toBeNull();
  },
);

test("an invited person without a working link needs a new one", async () => {
  await openEli({ status: "invited", linkExpiresAt: null });
  expect(
    screen.getByText("No invite link works right now. Send a new one."),
  ).toBeInTheDocument();
});

test("an open reset shows, and what works until it is used", async () => {
  const linkExpiresAt = Date.UTC(2026, 11, 30, 17);
  const keepsWorking =
    /^Sending a reset doesn't sign anybody out\. Their old password keeps working until they use the link\./;
  await openEli({ linkExpiresAt, hasPassword: true });
  expect(
    screen.getByText(
      /^Account active\. The reset link works until Dec 30, 2026/,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(keepsWorking)).toBeInTheDocument();
  cleanup();
  // Without a password there is nothing that keeps working.
  await openEli({ linkExpiresAt, hasPassword: false });
  expect(screen.queryByText(keepsWorking)).toBeNull();
});
