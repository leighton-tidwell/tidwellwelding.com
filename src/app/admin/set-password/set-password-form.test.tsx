import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import SetPasswordForm from "./set-password-form";

const h = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.mock("convex/react", () => ({
  useMutation: () => async (args: unknown) => void h.sent.push(args),
  useAction: () => async (args: unknown) => void h.sent.push(args),
}));
afterEach(cleanup);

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
