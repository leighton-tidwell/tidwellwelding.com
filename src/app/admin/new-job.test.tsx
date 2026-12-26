import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { type FunctionReference, getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Questions } from "./ask";
import { JobList } from "./jobs";
import { configOf } from "./list-filters";
import { signOutSafely, startSession } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  sent: [] as string[],
  /** Ends the job's save. */
  refuse: (_: Error) => {},
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    getFunctionName(fn) === "customers:list"
      ? [{ _id: "c1", name: "Example Mill", kind: "company", status: "active" }]
      : [],
  useMutation: (fn: FunctionReference<"mutation">) => async () => {
    const name = getFunctionName(fn);
    h.sent.push(name);
    if (name !== "jobs:create") return "new1";
    return await new Promise((_, reject) => {
      h.refuse = reject;
    });
  },
}));
beforeEach(() => {
  h.sent = [];
});
afterEach(() => {
  cleanup();
  startSession();
});

test.each([
  ["customer", "new", /^Company name/, "customers:create"],
  ["contact", "c1", /^(Contact )?name/i, "customers:addContact"],
])(
  "Sign out says that some is not saved when a new %s is but the job is refused",
  async (_, company, name, first) => {
    render(
      <>
        <Questions />
        <JobList
          token="t"
          permissions={["jobs.write", "businesses.read", "businesses.write"]}
          onOpen={() => {}}
          filters={{}}
          onFilters={() => {}}
          config={configOf("jobs", () => true)}
        />
      </>,
    );
    const type = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(/^Job title/, "Rail");
    fireEvent.change(
      screen.getByRole("combobox", { name: /^Company(?! or)/ }),
      {
        target: { value: company },
      },
    );
    type(name, "Example Name");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Start job/ }));
    });
    expect(h.sent).toEqual([first, "jobs:create"]);
    const leave = vi.fn();
    act(() => signOutSafely(leave));
    await act(async () => h.refuse(new ConvexError("Refused.")));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "Some of your changes were not saved. Sign out anyway?",
    );
    expect(leave).not.toHaveBeenCalled();
  },
);
