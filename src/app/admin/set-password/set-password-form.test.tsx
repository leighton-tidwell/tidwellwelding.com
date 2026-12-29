import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { afterEach, expect, test, vi } from "vitest";
import SetPasswordForm from "./set-password-form";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  answer: async (): Promise<void> => {},
}));
vi.mock("convex/react", () => {
  const send = () => async (args: unknown) => {
    h.sent.push(args);
    await h.answer();
  };
  return { useMutation: send, useAction: send };
});
afterEach(() => {
  cleanup();
  h.sent = [];
  h.answer = async () => {};
});

test("each password box says what is wrong with it, and the first one takes the focus", async () => {
  const user = userEvent.setup();
  render(<SetPasswordForm token="link" />);
  const password = screen.getByLabelText(/^New password/);
  const confirm = screen.getByLabelText(/^Confirm password/);
  const save = screen.getByRole("button", { name: "Save password" });

  await user.click(save);
  expect(password).toHaveFocus();
  expect(password).toHaveAccessibleDescription(/^Use at least/);
  expect(confirm).toHaveAccessibleDescription("Enter the same password again.");

  await user.type(password, "a long enough password");
  await user.type(confirm, "another password");
  await user.click(save);
  expect(confirm).toHaveFocus();
  expect(confirm).toHaveAccessibleDescription(
    "Those two passwords do not match.",
  );
  expect(h.sent).toEqual([]);

  await user.clear(confirm);
  await user.type(confirm, "a long enough password");
  await user.click(save);
  expect(
    await screen.findByRole("heading", { name: "You are set" }),
  ).toHaveFocus();
  expect(h.sent).toHaveLength(1);
});

test.each([
  {
    failure: "the server's refusal",
    error: new ConvexError("That link is invalid or has expired."),
    says: "This link can't be used anymore. Nothing was saved. Ask for a new one.",
  },
  {
    failure: "a lost connection",
    error: new Error("Connection lost while action was in flight"),
    says: "We can't tell if it was saved. Try signing in with the new password.",
  },
])("$failure says whether the password was saved", async ({ error, says }) => {
  h.answer = async () => {
    throw error;
  };
  const user = userEvent.setup();
  render(<SetPasswordForm token="link" />);
  expect(document.body).toHaveTextContent(
    "This link works once. The password you save here replaces any you had before and signs you out on every device.",
  );
  for (const box of [/^New password/, /^Confirm password/]) {
    await user.type(screen.getByLabelText(box), "a long enough password");
  }
  await user.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByText(says)).toBeInTheDocument();
});
