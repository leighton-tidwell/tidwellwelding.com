import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import PeopleScreen, { type Me } from "./people";
import { leaveSafely } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  people: [] as object[],
  sent: [] as { name: string; args: unknown }[],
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
    />
  );
}
const openMe = async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("button", { name: /me@example.com/ }));
  return { user, box: screen.getByLabelText(/^Full name/) };
};

vi.mock("convex/react", () => {
  const send = (fn: FunctionReference<"mutation">) => async (args: unknown) =>
    void h.sent.push({ name: getFunctionName(fn), args });
  return { useQuery: () => h.people, useMutation: send, useAction: send };
});

const account = {
  name: null,
  title: null,
  status: "active",
  supervisorId: null,
  linkExpiresAt: null,
  overrides: [],
};
const ME = {
  id: "me",
  role: "owner",
  permissions: ["overrides.manage", "time.edit.all", "users.manage"],
} as unknown as Me;

beforeEach(() => {
  h.sent = [];
  h.people = [
    { ...account, id: "me", email: "me@example.com", role: "owner" },
    { ...account, id: "eli", email: "eli@example.com", role: "employee" },
  ];
});
afterEach(cleanup);

test("you can fill in the name missing on your own account", async () => {
  const user = userEvent.setup();
  render(<People token="t" me={ME} />);
  await user.click(screen.getByRole("button", { name: /me@example.com/ }));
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
  const back = screen.getByRole("button", { name: /All people/ });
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
  await user.click(screen.getByRole("button", { name: /eli@example.com/ }));
  const permission = screen.getByLabelText(/^Permission/);
  const offered = () =>
    within(permission).queryByRole("option", { name: "time.edit.all" });
  expect(offered()).toBeNull();

  await user.selectOptions(screen.getByLabelText(/^Effect/), "deny");
  expect(offered()).not.toBeNull();
  await user.selectOptions(permission, "time.edit.all");
  // Back to a grant, the choice is cleared rather than kept out of sight.
  await user.selectOptions(screen.getByLabelText(/^Effect/), "grant");
  expect(permission).toHaveValue("");
  expect(screen.getByText(/time.edit.all can only be denied/)).toHaveRole(
    "status",
  );
});
