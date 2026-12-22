import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { CustomerList } from "./customers";

const h = vi.hoisted(() => ({ sent: [] as string[] }));

vi.mock("convex/react", () => ({
  useQuery: () => [],
  useMutation: (fn: FunctionReference<"mutation">) => async () => {
    h.sent.push(getFunctionName(fn));
    return "c1";
  },
}));

afterEach(cleanup);

test("a new company without its names is not sent, and each box says what it needs", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  render(
    <CustomerList token="t" canAdd show="" onShow={() => {}} onOpen={onOpen} />,
  );
  const save = screen.getByRole("button", { name: "Save customer" });
  const company = screen.getByLabelText(/^Company name/);
  await user.type(screen.getByLabelText(/^Phone/), "8175550140");
  await user.click(save);
  const contact = screen.getByLabelText(/^Contact name/);
  expect(h.sent).toEqual([]);
  expect(company).toHaveFocus();
  expect(company).toHaveAccessibleDescription("Add the company name.");
  expect(contact.getAttribute("aria-invalid")).toBe("true");

  await user.type(company, "Example Mill");
  await user.type(contact, "Dana Whitfield");
  await user.click(save);
  expect(h.sent).toEqual(["customers:create"]);
  expect(onOpen).toHaveBeenCalledWith("c1");
});
