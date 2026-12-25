import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type FunctionReturnType, getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import Overview from "./overview";

type Figures = {
  money: FunctionReturnType<typeof api.overview.money>;
  hours: FunctionReturnType<typeof api.overview.hours>;
};
/** What each query answers: undefined while it loads, an Error to throw. */
type Answers = { [K in keyof Figures]?: Figures[K] | Error };

const h = vi.hoisted(() => ({ data: {} as Answers, day: "" }));
vi.mock("convex/react", () => ({
  useQuery: (
    query: typeof api.overview.money | typeof api.overview.hours,
    { day }: { day?: string },
  ) => {
    if (day) h.day = day;
    const part =
      getFunctionName(query) === "overview:money" ? "money" : "hours";
    const answer = h.data[part];
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));
// Noon in the shop.
beforeEach(() => vi.setSystemTime("2026-12-15T18:00:00Z"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const none = { count: 0, cents: 0 };
const MONEY: NonNullable<Figures["money"]> = {
  everBilled: true,
  billed: {
    months: [
      { month: "2026-07", ...none },
      { month: "2026-08", ...none },
      { month: "2026-09", ...none },
      { month: "2026-10", ...none },
      { month: "2026-11", count: 3, cents: 1_234_567 },
      { month: "2026-12", count: 1, cents: 89_010 },
    ],
    yearCents: 1_323_577,
  },
  owed: {
    ages: [
      { age: "not_due", count: 1, cents: 50_050 },
      { age: "1-30", ...none },
      { age: "31-60", count: 2, cents: 100_000 },
      { age: "61-", ...none },
    ],
    cents: 150_050,
    lateCents: 100_000,
  },
  quotes: {
    accepted: { count: 2, cents: 900_000 },
    waiting: { count: 4, cents: 450_000 },
    lost: none,
  },
  proposals: {
    accepted: none,
    waiting: { count: 1, cents: 1_800_000 },
    lost: { count: 1, cents: 700_000 },
  },
};
const HOURS: NonNullable<Figures["hours"]> = {
  jobCount: 6,
  totalMinutes: 750,
  most: [
    {
      _id: "j1" as Id<"jobs">,
      number: "TSWS-J-121526",
      title: "Dock rail",
      customerName: "Example Mill",
      minutes: 630,
    },
  ],
};

function open(figures: Answers, readsJobs = true) {
  h.data = { money: null, hours: null, ...figures };
  const onOpen = vi.fn();
  render(<Overview token="t" readsJobs={readsJobs} onOpen={onOpen} />);
  return onOpen;
}
const card = (name: string) => within(screen.getByRole("region", { name }));

test("each part names itself and its figure, and opens its own list", async () => {
  const onOpen = open({ money: MONEY, hours: HOURS });
  const billed = card("Billed by month");
  expect(
    screen.getByRole("region", { name: "Billed by month" }),
  ).toHaveTextContent("$890.10");
  expect(
    billed.getByText("billed in December so far. $13,235.77 this year."),
  ).toBeVisible();
  const user = userEvent.setup();
  await user.click(billed.getByRole("link", { name: "Nov 2026 $12,346" }));
  expect(onOpen).toHaveBeenLastCalledWith({
    name: "invoices",
    status: ["sent", "overdue", "paid"],
    from: "2026-11-01",
    to: "2026-11-30",
  });

  await user.click(
    card("What is owed").getByRole("link", {
      name: "31 to 60 days late 2 invoices $1,000",
    }),
  );
  expect(onOpen).toHaveBeenLastCalledWith({
    name: "invoices",
    status: ["overdue"],
    late: "31-60",
  });

  const quotes = card("Quotes and proposals");
  expect(
    quotes.getByText(/^accepted this year\.\s*2 of 3 closed were accepted\.$/),
  ).toBeVisible();
  await user.click(
    quotes.getByRole("link", { name: "Waiting on them 1 $18,000" }),
  );
  expect(onOpen).toHaveBeenLastCalledWith({
    name: "proposals",
    status: ["sent"],
    from: "2026-01-01",
    to: "2026-12-31",
  });
  await user.click(
    quotes.getByRole("link", { name: "Waiting on them 4 $4,500" }),
  );
  expect(onOpen).toHaveBeenLastCalledWith({
    name: "quotes",
    status: ["sent"],
    from: "2026-01-01",
    to: "2026-12-31",
  });

  await user.click(card("Hours by job").getByRole("link", { name: /Dock/ }));
  expect(onOpen).toHaveBeenLastCalledWith({ name: "job", id: "j1" });
});

test("a part with nothing in it is still named, and is no link", () => {
  open({ money: MONEY });
  expect(card("What is owed").getAllByRole("link")).toHaveLength(2);
  expect(card("What is owed").getByText("61 or more days late")).toBeVisible();
  expect(card("Billed by month").getAllByRole("link")).toHaveLength(2);
});

test("an invoice with nothing left on it is not called owed or late", () => {
  open({
    money: {
      ...MONEY,
      owed: {
        ages: [{ age: "1-30", count: 1, cents: 0 }],
        cents: 0,
        lateCents: 0,
      },
    },
  });
  expect(
    card("What is owed").getByText("Nobody owes the shop anything right now."),
  ).toBeVisible();
});

test("a kind that was not sent this year says so under its own heading", () => {
  open({
    money: {
      ...MONEY,
      proposals: { accepted: none, waiting: none, lost: none },
    },
  });
  const quotes = card("Quotes and proposals");
  expect(quotes.getByText("No proposals sent this year.")).toBeVisible();
  expect(quotes.getByRole("link", { name: "Proposals" })).toBeVisible();
  expect(
    quotes.getByText(/^accepted this year\.\s*2 of 2 closed were accepted\.$/),
  ).toBeVisible();
});

test("someone sees only the cards the server sent them", () => {
  open({ hours: HOURS }, false);
  expect(screen.getAllByRole("region")).toHaveLength(1);
  // Jobs they may not open are not links.
  expect(card("Hours by job").queryAllByRole("link")).toEqual([]);
  expect(card("Hours by job").getByText("10h 30m")).toBeVisible();
});

test.each([
  ["money", "Hours by job", { hours: HOURS }],
  ["hours", "What is owed", { money: MONEY }],
] as const)(
  "the %s loading or failing leaves the other on screen",
  async (part, other, rest) => {
    open({ ...rest, [part]: undefined });
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.getByRole("region", { name: other })).toBeVisible();
    cleanup();

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    open({ ...rest, [part]: new Error("too much to read") });
    expect(screen.getByRole("alert")).toHaveTextContent(
      `The ${part} didn't load`,
    );
    expect(screen.getByRole("region", { name: other })).toBeVisible();
    logged.mockRestore();

    h.data = { money: MONEY, hours: HOURS };
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("region")).toHaveLength(4);
  },
);

test("only one tip shows, whichever query its bar came from", async () => {
  open({ money: MONEY, hours: HOURS });
  await userEvent.hover(screen.getByRole("link", { name: /^Dock rail/ }));
  expect(screen.getByText("TSWS-J-121526: 10h 30m")).toBeVisible();
  await userEvent.hover(screen.getByRole("link", { name: /^Not due yet/ }));
  expect(screen.getByText("Not due yet: $500.50 on 1 invoice")).toBeVisible();
  expect(screen.queryByText("TSWS-J-121526: 10h 30m")).toBeNull();
});

test("a page left open past the shop's midnight asks about the new day", () => {
  vi.useFakeTimers();
  vi.setSystemTime("2026-12-16T05:59:30Z");
  open({ hours: HOURS });
  expect(h.day).toBe("2026-12-15");
  act(() => vi.advanceTimersByTime(60_000));
  expect(h.day).toBe("2026-12-16");
  expect(screen.getByText("Wednesday, Dec 16, 2026")).toBeVisible();
});

test("an open tip follows its bar's figure, and goes when the bar does", async () => {
  const page = (figures: Partial<Figures>) => {
    h.data = { money: null, hours: null, ...figures };
    return <Overview token="t" readsJobs onOpen={vi.fn()} />;
  };
  const owing = (count: number, cents: number): Partial<Figures> => ({
    money: {
      ...MONEY,
      owed: { ...MONEY.owed, ages: [{ age: "not_due", count, cents }] },
    },
  });
  const { rerender } = render(page(owing(1, 50_050)));
  await userEvent.hover(screen.getByRole("link", { name: /^Not due yet/ }));
  expect(screen.getByText("Not due yet: $500.50 on 1 invoice")).toBeVisible();

  rerender(page(owing(2, 70_050)));
  expect(screen.getByText("Not due yet: $700.50 on 2 invoices")).toBeVisible();
  expect(screen.queryByText("Not due yet: $500.50 on 1 invoice")).toBeNull();

  // Paid off, it is no link any more.
  rerender(page(owing(0, 0)));
  expect(screen.queryByText(/^Not due yet: /)).toBeNull();
});

test("with nothing owed, that card is not stretched beside the chart", () => {
  const wide = () =>
    ["Billed by month", "What is owed"].map((name) =>
      screen
        .getByRole("region", { name })
        .classList.contains("adm-chart--wide"),
    );
  open({ money: MONEY });
  expect(wide()).toEqual([false, false]);
  cleanup();
  open({ money: { ...MONEY, owed: { ages: [], cents: 0, lateCents: 0 } } });
  expect(wide()).toEqual([true, true]);
});

test("a new shop is told what will show here", () => {
  open({
    money: {
      everBilled: false,
      billed: {
        months: MONEY.billed.months.map(({ month }) => ({ month, ...none })),
        yearCents: 0,
      },
      owed: {
        ages: [],
        cents: 0,
        lateCents: 0,
      },
      quotes: { accepted: none, waiting: none, lost: none },
      proposals: { accepted: none, waiting: none, lost: none },
    },
    hours: { jobCount: 0, totalMinutes: 0, most: [] },
  });
  for (const words of [
    "No invoices sent yet. The first one you send shows here.",
    "Nobody owes the shop anything right now.",
    "No quotes or proposals sent this year yet.",
    "No hours on a job under way yet.",
  ]) {
    expect(screen.getByText(words)).toBeVisible();
  }
  expect(screen.queryAllByRole("link")).toEqual([]);
});

test("the exact figure shows to the keyboard as well as the pointer, and Escape puts it away", async () => {
  open({ money: MONEY });
  const user = userEvent.setup();
  const tip = "November: $12,345.67 on 3 invoices";
  await user.tab();
  expect(screen.getByText(tip)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByText(tip)).toBeNull();
  await user.hover(
    card("What is owed").getByRole("link", { name: /^Not due yet/ }),
  );
  expect(screen.getByText("Not due yet: $500.50 on 1 invoice")).toBeVisible();
});

test("the exact figure stays while it is pointed at, and while its bar is scrolled to", () => {
  open({ money: MONEY });
  const bar = screen.getByRole("link", { name: "Nov 2026 $12,346" });
  const tip = () => document.querySelector(".adm-tip");

  fireEvent.pointerOver(bar);
  expect(tip()).toHaveTextContent("$12,345.67");
  fireEvent.pointerOver(tip()!);
  expect(tip()).toBeInTheDocument();
  fireEvent.pointerOver(document.body);
  expect(tip()).toBeNull();

  fireEvent.pointerOver(bar);
  fireEvent.scroll(document);
  expect(tip()).toBeNull();

  act(() => bar.focus());
  fireEvent.pointerOver(bar);
  fireEvent.scroll(document);
  expect(tip()).toBeInTheDocument();
});

test("a click on the figure opens what is under it, as it can lie over the words of its link", () => {
  const onOpen = open({ money: MONEY });
  fireEvent.pointerOver(
    card("What is owed").getByRole("link", { name: /^Not due yet/ }),
  );
  fireEvent.click(screen.getByText("Not due yet: $500.50 on 1 invoice"));
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onOpen.mock.lastCall![0]).toMatchObject({ name: "invoices" });
});

test("a figure put away with Escape stays away until something else is pointed at", () => {
  open({ money: MONEY });
  const bar = screen.getByRole("link", { name: "Nov 2026 $12,346" });
  const tip = () => document.querySelector(".adm-tip");
  fireEvent.pointerOver(bar);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(tip()).toBeNull();
  // With the figure gone, the pointer is over the bar beneath it.
  fireEvent.pointerOver(bar);
  expect(tip()).toBeNull();
  fireEvent.pointerOver(document.body);
  fireEvent.pointerOver(bar);
  expect(tip()).toHaveTextContent("$12,345.67");
});
