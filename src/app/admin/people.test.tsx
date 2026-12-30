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
import {
  PERMISSION_LABELS,
  ROLE_PERMISSIONS,
  type Role,
} from "../../../convex/lib/permissions";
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
  /** What it answers instead, for one call by its name. */
  says: {} as Record<string, unknown>,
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
    const name = getFunctionName(fn);
    h.sent.push({ name, args });
    await h.answer();
    if (name in h.says) return h.says[name];
    return { emailed: h.email === "sent", email: h.email };
  };
  // Only the list of people. A person's tasks keep loading.
  const useQuery = (fn: FunctionReference<"query">) =>
    getFunctionName(fn) === "people:list" ? h.people : undefined;
  return { useQuery, useMutation: send, useAction: send };
});

const account = {
  name: null,
  title: null,
  status: "active",
  supervisorId: null,
  workType: null,
  hasPassword: true,
  linkExpiresAt: null,
  offSince: null,
  overrides: [],
};
const ME = {
  id: "me",
  role: "owner",
  permissions: ROLE_PERMISSIONS.owner,
} as unknown as Me;

beforeEach(() => {
  h.sent = [];
  h.email = "sent";
  h.answer = async () => {};
  h.says = { "people:setActive": null };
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
  render(<People token="t" me={ME} />);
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

test("a role the viewer can't assign is still shown as the one they have", async () => {
  // Denied a permission that HR and the viewer's own role hold.
  const permissions = ME.permissions.filter((p) => p !== "wages.read");
  const { user, change } = await openEli({ role: "hr" }, { permissions });
  const role = screen.getByLabelText("Role");
  const offered = () =>
    within(role)
      .getAllByRole("option")
      .map((o) => o.textContent);
  expect(role).toHaveValue("hr");
  expect(offered()).toEqual(["No role", "Employee", "Manager", "HR"]);
  await user.click(screen.getByRole("button", { name: "Change role" }));
  expect(role).toHaveAccessibleDescription("Pick a different role first.");
  expect(h.sent).toEqual([]);

  change({ role: "manager" });
  expect(role).toHaveValue("manager");
  expect(offered()).toEqual(["No role", "Employee", "Manager"]);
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
  await user.type(ownPassword() as HTMLElement, "mine");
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
  render(<People token="t" me={ME} />);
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
  const me = { ...ME, role, permissions: ROLE_PERMISSIONS[role] } as Me;
  render(
    <>
      <People token="t" me={me} />
      <Questions />
    </>,
  );
  const as = (to: Role) =>
    user.selectOptions(screen.getByRole("combobox", { name: "Role" }), to);
  /** What the server gets. */
  const send = async () => {
    await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
    await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
    const own = ownPassword();
    if (own) await user.type(own, "mine");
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
    /^Sending a reset doesn't sign anybody out\. Their old password keeps working until they use the link\. To shut somebody out right away, deactivate the account\.$/;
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

test("an account that is on without a password says so, and what it needs", async () => {
  const keepsWorking = /old password keeps working/;
  await openEli({ hasPassword: false });
  expect(
    screen.getByText(
      "Account active, but they have no password. They can't sign in until somebody sends a reset and they choose one.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(keepsWorking)).toBeNull();
  cleanup();
  await openEli({
    hasPassword: false,
    linkExpiresAt: Date.UTC(2026, 11, 30, 17),
  });
  expect(
    screen.getByText(
      /^Account active, but they still have to choose a password\. The link works until Dec 30, 2026/,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(keepsWorking)).toBeNull();
});

const press = (
  user: Awaited<ReturnType<typeof openEli>>["user"],
  name: string,
) => user.click(screen.getByRole("button", { name }));
const ownPassword = () => screen.queryByLabelText(/^Your own password/);
const accountPanel = () =>
  screen.getByRole("complementary", { name: "Account actions" });

test("turning an account off asks first, and says who", async () => {
  const { user, change } = await openEli({ name: "Eli Park" });
  await press(user, "Deactivate");
  expect(h.sent).toEqual([]);
  expect(
    screen.getByRole("heading", { name: "Deactivate Eli Park?" }),
  ).toHaveFocus();
  expect(ownPassword()).toBeNull();
  await press(user, "Cancel");
  expect(screen.getByRole("button", { name: "Deactivate" })).toHaveFocus();
  expect(h.sent).toEqual([]);

  await press(user, "Deactivate");
  await press(user, "Deactivate");
  expect(h.sent).toEqual([
    {
      name: "people:setActive",
      args: { token: "t", userId: "eli", active: false, password: undefined },
    },
  ]);
  expect(
    await screen.findByText("They are signed out and can't sign in."),
  ).toHaveRole("status");
  change({ status: "deactivated" });
  // Said once, at the top.
  expect(screen.getAllByText("Account deactivated.")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Account" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Send reset" })).toBeNull();
});

test("the question to turn off says to lower the role only to who can do that", async () => {
  const lower = /change their role to a lower one too/;
  const seen: [person: object, me: object, says: boolean][] = [
    [{ role: "manager" }, {}, true],
    [{ role: "employee" }, {}, false],
    [{ role: null }, {}, false],
    [{ role: "manager" }, { permissions: ["users.manage"] }, false],
    [{ role: "developer" }, {}, false],
  ];
  for (const [person, me, says] of seen) {
    const { user } = await openEli(person, me);
    await press(user, "Deactivate");
    expect(accountPanel()).toHaveTextContent(
      "They are signed out right away and can't sign in. Links we emailed them stop working too.",
    );
    expect(lower.test(accountPanel().textContent ?? "")).toBe(says);
    cleanup();
  }
});

test("the note about resets makes way for the question to turn off", async () => {
  const keepsWorking = /old password keeps working/;
  const { user } = await openEli({ role: "owner" });
  expect(screen.getByText(keepsWorking)).toBeInTheDocument();
  await press(user, "Deactivate");
  expect(screen.queryByText(keepsWorking)).toBeNull();
  await press(user, "Cancel");
  await press(user, "Send reset");
  expect(accountPanel()).toHaveTextContent(
    "We'll email a link to eli@example.com. They use it to choose a new password.",
  );
  expect(screen.getByText(keepsWorking)).toBeInTheDocument();
});

test("turning an account on says which role comes back and since when it was off", async () => {
  h.says["accounts:turnOn"] = { on: "now", email: "sent" };
  const { user } = await openEli({
    name: "Eli Park",
    status: "deactivated",
    role: "manager",
    offSince: Date.UTC(2026, 10, 3, 17),
  });
  await press(user, "Reactivate");
  expect(
    screen.getByRole("heading", { name: "Reactivate Eli Park?" }),
  ).toBeInTheDocument();
  expect(accountPanel()).toHaveTextContent(
    "Role: Manager. Deactivated on Nov 3, 2026. They need a new password to sign in. We'll send a link for that to eli@example.com.",
  );
  await press(user, "Reactivate");
  expect(h.sent).toEqual([
    {
      name: "accounts:turnOn",
      args: { token: "t", userId: "eli", password: undefined },
    },
  ]);
  expect(
    await screen.findByText(
      "Account reactivated. We emailed them a link to choose a password.",
    ),
  ).toHaveRole("status");
});

test("turning on an account without a role says it has none", async () => {
  const { user } = await openEli({ status: "deactivated", role: null });
  await press(user, "Reactivate");
  expect(accountPanel()).toHaveTextContent("Role: No role. They need");
});

test.each([
  [
    { on: "now", email: "unsure" },
    "Account reactivated. We can't tell if the email with the link went out. Ask them to check for it before another one is sent.",
  ],
  [
    { on: "now", email: "refused" },
    "Account reactivated, but they can't sign in yet: the email with the link didn't go out. You can send it again.",
  ],
  [
    { on: "now", email: "limited", retryAt: Date.now() + 5 * 3_600_000 },
    "Account reactivated, but they can't sign in yet. No link was sent, because too many went out in the last 24 hours. You can send one in 5 hours.",
  ],
  [{ on: "already" }, "This account was already active."],
] as const)(
  "an account turned on with %o never says its link was emailed",
  async (answer, says) => {
    h.says["accounts:turnOn"] = answer;
    const { user } = await openEli({ status: "deactivated" });
    await press(user, "Reactivate");
    await press(user, "Reactivate");
    expect(await screen.findByText(says)).toHaveRole("status");
    expect(screen.queryByText(/emailed/)).toBeNull();
  },
);

test.each([
  [
    { on: "now", email: "refused" },
    "Account reactivated, but they can't sign in yet: the email with the link didn't go out. Somebody who can send password resets can send it again.",
  ],
  [
    { on: "now", email: "limited", retryAt: Date.now() + 5 * 3_600_000 },
    "Account reactivated, but they can't sign in yet. No link was sent, because too many went out in the last 24 hours. Somebody who can send password resets has to send one later.",
  ],
])(
  "turning on with %o tells somebody who can't send resets who can, and no time",
  async (answer, says) => {
    h.says["accounts:turnOn"] = answer;
    const { user } = await openEli(
      { status: "deactivated" },
      { permissions: ["users.manage"] },
    );
    await press(user, "Reactivate");
    await press(user, "Reactivate");
    expect(await screen.findByText(says)).toHaveRole("status");
  },
);

test.each([
  ["Send reset", "active", "people:sendLink"],
  ["Deactivate", "active", "people:setActive"],
  ["Reactivate", "deactivated", "accounts:turnOn"],
])(
  "%s asks for your own password for a role like yours",
  async (button, status, name) => {
    const { user } = await openEli({ status, role: "owner" });
    await press(user, button);
    await press(user, button);
    expect(h.sent).toEqual([]);
    expect(ownPassword()).toHaveFocus();
    expect(ownPassword()).toHaveAccessibleDescription("Enter your password.");

    h.says[name] = { password: "wrong" };
    await user.type(ownPassword() as HTMLElement, "not-mine{Enter}");
    expect(h.sent).toMatchObject([{ name, args: { password: "not-mine" } }]);
    expect(ownPassword()).toHaveFocus();
    expect(ownPassword()).toHaveAccessibleDescription(
      "That is not your password. Nothing was changed.",
    );

    h.says[name] = { password: "limited", retryAt: Date.now() + 600_000 };
    await press(user, button);
    expect(ownPassword()).toHaveAccessibleDescription(
      "Too many password checks. Try again in 10 minutes.",
    );
    // Typing answers the error, and so does Cancel.
    const rule = "Needed because their role is the same as yours or higher.";
    await user.type(ownPassword() as HTMLElement, "2");
    expect(ownPassword()).toHaveAccessibleDescription(rule);

    // Not about the password, so not at its box.
    h.answer = async () => {
      throw new Error("offline");
    };
    await press(user, button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We can't tell if that went through. Check this account before you try again.",
    );
    expect(ownPassword()).toHaveAccessibleDescription(rule);
    expect(screen.getByRole("button", { name: button })).toHaveFocus();
    await press(user, "Cancel");
    expect(screen.queryByRole("alert")).toBeNull();
    h.answer = async () => {};
    await press(user, button);
    await user.type(ownPassword() as HTMLElement, "mine");

    h.says[name] =
      name === "people:setActive" ? null : { on: "now", email: "sent" };
    await press(user, button);
    expect(ownPassword()).toBeNull();
    expect(screen.getByRole("heading", { name: "Account" })).toHaveFocus();
  },
);

test("an invite is sent again with your password for an owner, at once for an employee", async () => {
  const employee = await openEli({ status: "invited" });
  await press(employee.user, "Re-send invite");
  expect(h.sent).toMatchObject([{ name: "people:sendLink" }]);
  expect(h.sent[0]?.args).toHaveProperty("password", undefined);
  cleanup();
  h.sent = [];

  const { user } = await openEli(
    { status: "invited", role: "owner" },
    { role: "hr", permissions: ["users.invite"] },
  );
  await press(user, "Re-send invite");
  expect(h.sent).toEqual([]);
  await user.type(ownPassword() as HTMLElement, "mine");
  await press(user, "Re-send invite");
  expect(h.sent).toMatchObject([
    { name: "people:sendLink", args: { password: "mine" } },
  ]);
  expect(await screen.findByText("New invite emailed.")).toHaveRole("status");
  expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
});

const MANAGES = PERMISSION_LABELS["users.manage"];
const deny = {
  id: "rule",
  permission: "users.manage",
  effect: "deny",
  reason: "Example",
  expiresAt: null,
};
type User = Awaited<ReturnType<typeof openEli>>["user"];
/** Up to the box for your own password. */
const asks: Record<
  string,
  { button: string; name: string; why: string; start: () => Promise<User> }
> = {
  "an invite": {
    button: "Send invite",
    name: "people:invite",
    why: "Needed because this role is the same as yours or higher.",
    start: async () => {
      const { user, as } = openInvite("owner");
      await user.type(screen.getByLabelText(/^Name/), "Ana Ruiz");
      await user.type(screen.getByLabelText(/^Email/), "ana@example.com");
      await as("manager");
      expect(ownPassword()).toBeNull();
      await as("owner");
      return user;
    },
  },
  "a role": {
    button: "Change role",
    name: "people:setRole",
    why: "Needed because this role can manage accounts.",
    start: async () => {
      const { user } = await openEli({});
      const role = screen.getByLabelText("Role");
      await user.selectOptions(role, "manager");
      expect(ownPassword()).toBeNull();
      await user.selectOptions(role, "hr");
      return user;
    },
  },
  "a permission": {
    button: "Save override",
    name: "people:setOverride",
    why: "Needed because this permission is about other people's accounts.",
    start: async () => {
      const { user } = await openEli({});
      const permission = screen.getByLabelText(/^Permission/);
      await user.type(screen.getByLabelText(/^Reason/), "Covering");
      await user.selectOptions(permission, "wages.read");
      expect(ownPassword()).toBeNull();
      await user.selectOptions(permission, "users.manage");
      await user.selectOptions(screen.getByLabelText(/^Effect/), "deny");
      expect(ownPassword()).toBeNull();
      await user.selectOptions(screen.getByLabelText(/^Effect/), "grant");
      return user;
    },
  },
  "removing a deny": {
    button: "Remove",
    name: "people:removeOverride",
    why: "Needed because this permission is about other people's accounts.",
    start: async () => {
      const { user } = await openEli({ role: "hr", overrides: [deny] });
      await press(user, `Remove “${MANAGES}”`);
      expect(
        screen.getByRole("heading", { name: `Remove “${MANAGES}”?` }),
      ).toHaveFocus();
      return user;
    },
  },
};

test.each(Object.entries(asks))(
  "%s asks for your own password only when it is needed",
  async (_, { button, name, why, start }) => {
    const user = await start();
    expect(ownPassword()).toHaveAccessibleDescription(why);
    await press(user, button);
    expect(h.sent).toEqual([]);
    expect(ownPassword()).toHaveFocus();
    expect(ownPassword()).toHaveAccessibleDescription(/Enter your password\./);

    h.says[name] = { password: "wrong" };
    await user.type(ownPassword() as HTMLElement, "not-mine{Enter}");
    expect(h.sent).toMatchObject([{ name, args: { password: "not-mine" } }]);
    expect(ownPassword()).toHaveFocus();
    expect(ownPassword()).toHaveAccessibleDescription(
      /That is not your password\. Nothing was changed\./,
    );

    h.says[name] = { password: "limited", retryAt: Date.now() + 600_000 };
    await press(user, button);
    expect(ownPassword()).toHaveAccessibleDescription(
      /Too many password checks\. Try again in 10 minutes\./,
    );
    await user.clear(ownPassword() as HTMLElement);
    expect(ownPassword()).toHaveAccessibleDescription(/Enter your password\./);
    await user.type(ownPassword() as HTMLElement, "mine");
    expect(ownPassword()).toHaveAccessibleDescription(why);
    delete h.says[name];
    await press(user, button);
    expect(h.sent.at(-1)).toMatchObject({ name, args: { password: "mine" } });
  },
);

test("a password that was taken is not kept for the next one", async () => {
  const { as, send } = openInvite("owner");
  await as("owner");
  expect(await send()).toHaveProperty("password", "mine");
  expect(ownPassword()).toBeNull();
  await as("owner");
  expect(ownPassword()).toHaveValue("");
});

test("a password typed for one role is not sent for a lower one", async () => {
  const { user } = await openEli({});
  const role = screen.getByLabelText("Role");
  await user.selectOptions(role, "hr");
  await user.type(ownPassword() as HTMLElement, "mine");
  await user.selectOptions(role, "manager");
  await press(user, "Change role");
  expect(h.sent.at(-1)?.args).toHaveProperty("password", undefined);
});

test("with Sign out waiting, a role refused for its password was not saved", async () => {
  const user = await asks["a role"]?.start();
  if (!user) throw new Error("no role to change");
  await user.type(ownPassword() as HTMLElement, "not-mine");
  let answer = () => {};
  h.says["people:setRole"] = { password: "wrong" };
  h.answer = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await press(user, "Change role");
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  await act(async () => answer());
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Your changes were not saved. Sign out anyway?",
  );
});

test("a deny of accounts is removed after the question, another override at once", async () => {
  const wages = { ...deny, id: "wages", permission: "wages.read" };
  const { user, change } = await openEli({
    role: "hr",
    overrides: [deny, wages],
  });
  await press(user, `Remove “${PERMISSION_LABELS["wages.read"]}”`);
  expect(h.sent).toMatchObject([{ args: { overrideId: "wages" } }]);

  await press(user, `Remove “${MANAGES}”`);
  await press(user, "Cancel");
  expect(ownPassword()).toBeNull();
  expect(
    screen.getByRole("button", { name: `Remove “${MANAGES}”` }),
  ).toHaveFocus();
  expect(h.sent).toHaveLength(1);

  await press(user, `Remove “${MANAGES}”`);
  await user.type(ownPassword() as HTMLElement, "mine");
  await press(user, "Remove");
  expect(h.sent.at(-1)?.args).toEqual({
    token: "t",
    overrideId: "rule",
    password: "mine",
  });
  change({ overrides: [] });
  expect(ownPassword()).toBeNull();
});

test("each permission shows its own buttons for an owner's account", async () => {
  const invite = ["users.invite"];
  const manage = ["users.manage"];
  const both = [...invite, ...manage];
  const seen: [status: string, permissions: string[], buttons: string[]][] = [
    ["active", invite, []],
    ["active", manage, ["Deactivate"]],
    ["active", both, ["Send reset", "Deactivate"]],
    ["invited", invite, ["Re-send invite"]],
    ["invited", manage, ["Deactivate"]],
    ["invited", both, ["Re-send invite", "Deactivate"]],
    ["deactivated", invite, []],
    ["deactivated", manage, ["Reactivate"]],
    ["deactivated", both, ["Reactivate"]],
  ];
  for (const [status, permissions, buttons] of seen) {
    await openEli({ status, role: "owner" }, { role: "hr", permissions });
    expect(
      within(accountPanel())
        .queryAllByRole("button")
        .map((button) => button.textContent?.trim()),
      `${status}, ${permissions.join(" and ")}`,
    ).toEqual(buttons);
    cleanup();
  }
});

test("the question goes when somebody else has already answered it", async () => {
  const { user, change } = await openEli({ role: "owner" });
  await press(user, "Deactivate");
  await user.type(ownPassword() as HTMLElement, "mine");
  change({ status: "deactivated" });
  expect(ownPassword()).toBeNull();
  change({ status: "active" });
  expect(ownPassword()).toBeNull();
  expect(screen.getByRole("heading", { name: "Account" })).toHaveFocus();
});
