import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { ArchiveAll } from "./archive-all";

const h = vi.hoisted(() => ({
  preview: undefined as object | undefined,
  sent: [] as unknown[],
  failure: null as Error | null,
}));
vi.mock("convex/react", () => ({
  useQuery: () => h.preview,
  useMutation: () => async (args: unknown) => {
    if (h.failure) throw h.failure;
    h.sent.push(args);
  },
}));

const onOpen = vi.fn();
const onDone = vi.fn();
beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.sent = [];
  h.failure = null;
});

const job = {
  kind: "job",
  id: "j1",
  label: "TSWS-J-010127",
  about: "Dock rail",
  status: "in_progress",
  files: 0,
};
const invoice = {
  kind: "invoice",
  id: "i1",
  label: "TSWS-010127",
  about: null,
  status: "sent",
  files: 0,
};
const PLAN = {
  records: [
    { ...job, kind: "request", id: "r1", label: "Q-26-1001", files: 2 },
    job,
    { ...job, id: "j2", label: "TSWS-J-010227", about: "Gate" },
    invoice,
  ],
  unpaidCents: 90000,
  clockedIn: ["Eli Park", null],
  blockers: [] as object[],
  seen: "first",
};

const root = { kind: "customer" as const, id: "c1" as Id<"customers"> };
const page = (plan: object, archived = false) => {
  h.preview = { label: "Example Mill", archived, plan };
  return <ArchiveAll token="t" root={root} onOpen={onOpen} onDone={onDone} />;
};
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const pickReason = () =>
  fireEvent.change(screen.getByLabelText(/^Reason/), {
    target: { value: "duplicate" },
  });
const goes = () =>
  within(screen.getByRole("region", { name: "What goes" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

test("it lists all that goes with a customer, each with a link, and what that does", () => {
  render(page(PLAN));
  expect(
    screen.getByRole("heading", { name: "Archive customer Example Mill" }),
  ).toBeVisible();
  const jobs = screen.getByRole("region", { name: "Jobs (2)" });
  fireEvent.click(within(jobs).getByRole("link", { name: /010227/ }));
  expect(onOpen).toHaveBeenCalledWith({ name: "job", id: "j2" });
  expect(screen.getByRole("region", { name: "Invoices (1)" })).toBeVisible();
  // None of these on it.
  expect(screen.queryByRole("region", { name: /^Packing slips/ })).toBeNull();
  expect(goes()).toEqual([
    "The customer, with 1 quote request, 2 jobs, 1 invoice, and 2 files.",
    expect.stringMatching(/^\$900\.00 unpaid leaves the totals/),
    expect.stringMatching(/^Eli Park and Someone are clocked in now/),
    expect.stringMatching(/^Hours already worked stay/),
  ]);
});

test("it archives what was on the list, with the reason", async () => {
  render(page(PLAN));
  await press("Archive all");
  expect(h.sent).toEqual([]);
  pickReason();
  await press("Archive all");
  expect(h.sent).toEqual([
    {
      token: "t",
      root,
      archived: true,
      seen: "first",
      reason: { kind: "duplicate", note: "" },
    },
  ]);
  expect(onDone).toHaveBeenCalledWith("Example Mill", true);
});

test("a list that changes is shown only when asked for, and the reason stays", async () => {
  const { rerender } = render(page(PLAN));
  pickReason();
  rerender(page({ ...PLAN, records: [invoice], seen: "second" }));
  expect(screen.getByRole("region", { name: "Jobs (2)" })).toBeVisible();
  expect(screen.getByText(/changed since you opened/)).toBeVisible();

  await press("Show the new list");
  expect(screen.queryByRole("region", { name: /^Jobs/ })).toBeNull();
  expect(screen.getByRole("heading", { name: "What goes" })).toHaveFocus();
  expect(screen.queryByText(/changed since you opened/)).toBeNull();
  await press("Archive all");
  expect(h.sent).toEqual([
    expect.objectContaining({
      seen: "second",
      reason: { kind: "duplicate", note: "" },
    }),
  ]);
});

test("a reason typed for archiving is not kept for restoring", async () => {
  const { rerender } = render(page(PLAN, true));
  fireEvent.change(screen.getByLabelText(/^Reason/), {
    target: { value: "They called again" },
  });
  rerender(page({ ...PLAN, seen: "second" }));
  await press("Show the new list");
  rerender(page({ ...PLAN, seen: "third" }, true));
  await press("Show the new list");
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("");
});

test("a refusal stays on the page with the reason", async () => {
  h.failure = new Error("offline");
  render(page(PLAN));
  pickReason();
  await press("Archive all");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Nothing was archived. Try again.",
  );
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("duplicate");
  expect(onDone).not.toHaveBeenCalled();
});

test("money received blocks it: the invoice is linked and there is nothing to confirm", () => {
  const why = "has a payment on it.";
  render(
    page({
      ...PLAN,
      blockers: [{ kind: "invoice", id: "i1", label: "TSWS-010127", why }],
    }),
  );
  const blocked = screen.getByRole("region", { name: "Can't be archived yet" });
  expect(blocked).toHaveTextContent(`TSWS-010127 ${why}`);
  fireEvent.click(within(blocked).getByRole("link"));
  expect(onOpen).toHaveBeenCalledWith({ name: "invoice", id: "i1" });
  expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull();
  expect(screen.queryByLabelText(/^Reason/)).toBeNull();
});

test("a person who may not do all of it reads only that", () => {
  render(page({ refused: "Ask the owner to archive this." }));
  expect(screen.getByText("Ask the owner to archive this.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull();
});

test("restoring lists what comes back and asks for a reason in words", async () => {
  render(page({ ...PLAN, clockedIn: [] }, true));
  const back = screen.getByRole("region", { name: "What comes back" });
  expect(back).toHaveTextContent("$900.00 unpaid goes back into the totals.");
  expect(back).not.toHaveTextContent(/Hours/);
  fireEvent.change(screen.getByLabelText(/^Reason/), {
    target: { value: "They called again" },
  });
  await press("Restore all");
  expect(h.sent).toEqual([
    expect.objectContaining({ archived: false, reason: "They called again" }),
  ]);
  expect(onDone).toHaveBeenCalledWith("Example Mill", false);
});
