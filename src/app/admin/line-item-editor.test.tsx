import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

// This project runs vitest with globals disabled, so RTL's automatic cleanup
// never registers. Without this, renders stack up across tests in one document
// and every getAllBy* query sees the previous test's rows too.
afterEach(cleanup);

import LineItemEditor, {
  type EditorLine,
  lineProblem,
} from "./line-item-editor";

const LINE = (over: Partial<EditorLine> = {}): EditorLine => ({
  id: "k1",
  qty: "1",
  unit: "ea",
  description: "Ranch gate",
  rate: "1000",
  taxable: true,
  ...over,
});

function setup(
  lines: EditorLine[],
  props: Partial<React.ComponentProps<typeof LineItemEditor>> = {},
) {
  const onChange = vi.fn();
  const view = render(
    <LineItemEditor
      lines={lines}
      stored={lines}
      edited={undefined}
      onChange={onChange}
      laborRate={175}
      {...props}
    />,
  );
  const lastChange = () =>
    onChange.mock.calls.at(-1)![0](lines) as EditorLine[];
  return { onChange, lastChange, view, user: userEvent.setup() };
}

/** The editor in a form that keeps its lines. */
function Form() {
  const [lines, setLines] = useState(
    ["First", "Second", "Third"].map((description) =>
      LINE({ id: description, description }),
    ),
  );
  const [first] = useState(lines);
  return (
    <>
      <LineItemEditor
        lines={lines}
        stored={first}
        edited={undefined}
        onChange={setLines}
        laborRate={175}
      />
      <button type="button" onClick={() => setLines(first)}>
        Drop edits
      </button>
    </>
  );
}

/** Query inside one line's group so a multi-row form is never ambiguous. */
function row(index: number) {
  return within(screen.getAllByRole("group", { name: /line item/i })[index]!);
}

describe("lineProblem", () => {
  test.each([
    [{ qty: "-1" }, "line-k1-qty"],
    [{ qty: "two" }, "line-k1-qty"],
    [{ qty: "" }, "line-k1-qty"],
    [{ qty: "1e999" }, "line-k1-qty"],
    [{ qty: "7", description: "", rate: "" }, "line-k1-desc"],
    [{ description: " " }, "line-k1-desc"],
    [{ rate: "95.00.1" }, "line-k1-rate"],
  ])("%o points at the box to fix", (over, id) => {
    expect(lineProblem(LINE(over))?.id).toBe(id);
  });

  test("a line nobody filled in, and one with no price yet, can be saved", () => {
    expect(lineProblem(LINE({ description: "", rate: "" }))).toBeNull();
    expect(lineProblem(LINE({ rate: "" }))).toBeNull();
  });

  test("the problem shows in the box itself once a save was tried", () => {
    setup([LINE({ qty: "2 ea" })], { reveal: 1 });
    expect(row(0).getByLabelText("Qty")).toHaveAccessibleDescription(
      "Enter 0, or a number from 0.0001 to 1,000,000 without commas or units.",
    );
  });
});

describe("LineItemEditor — adding and removing work", () => {
  test("adding a line appends an empty row rather than duplicating the last", async () => {
    const { lastChange, user } = setup([LINE()]);

    await user.click(screen.getByRole("button", { name: /add line/i }));

    expect(lastChange()).toHaveLength(2);
    expect(lastChange()[1]!.description).toBe("");
    expect(lastChange()[1]!.rate).toBe("");
  });

  test("removing a line drops the one that was clicked, not the last one", async () => {
    const lines = [
      LINE({ id: "a", description: "First" }),
      LINE({ id: "b", description: "Second" }),
      LINE({ id: "c", description: "Third" }),
    ];
    const { lastChange, user } = setup(lines);

    await user.click(row(1).getByRole("button", { name: /remove/i }));

    expect(lastChange().map((l) => l.description)).toEqual(["First", "Third"]);
  });

  test("removing a line says which one went", async () => {
    render(<Form />);
    await userEvent.click(row(1).getByRole("button", { name: /remove/i }));
    expect(screen.getByText("Removed line 2: Second.")).toHaveRole("status");
  });

  test("a line that came back when the edits were dropped can't be put back twice", async () => {
    render(<Form />);
    const user = userEvent.setup();
    const removeSecond = () =>
      user.click(row(1).getByRole("button", { name: /remove/i }));
    await removeSecond();
    await user.click(screen.getByRole("button", { name: "Drop edits" }));
    expect(screen.queryByRole("button", { name: "Undo remove" })).toBeNull();

    await removeSecond();
    expect(screen.getByText("Removed line 2: Second.")).toHaveRole("status");
    await user.click(screen.getByRole("button", { name: "Undo remove" }));
    expect(screen.getAllByRole("group", { name: /line item/i })).toHaveLength(
      3,
    );
  });

  test("Undo puts removed lines back where they were, the last one first", async () => {
    render(<Form />);
    const user = userEvent.setup();
    const shown = () =>
      screen
        .getAllByLabelText(/^Description/)
        .map((box) => (box as HTMLTextAreaElement).value);
    const undo = () => screen.getByRole("button", { name: "Undo remove" });

    await user.click(row(1).getByRole("button", { name: /remove/i }));
    await user.click(row(1).getByRole("button", { name: /remove/i }));
    expect(shown()).toEqual(["First"]);
    expect(
      screen.getByText("Removed line 2: Third. 2 removed so far."),
    ).toHaveRole("status");
    await user.click(undo());
    expect(shown()).toEqual(["First", "Third"]);
    expect(screen.getByText("Line 2 is back. 1 left to undo.")).toHaveRole(
      "status",
    );
    await user.click(undo());
    expect(shown()).toEqual(["First", "Second", "Third"]);
    expect(screen.queryByRole("button", { name: "Undo remove" })).toBeNull();
    expect(screen.getAllByRole("group")[1]).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  test("the only line can be removed, unless nobody has filled it in", () => {
    const { view } = setup([LINE()]);
    expect(row(0).getByRole("button", { name: /remove/i })).toBeVisible();
    view.unmount();
    setup([LINE({ description: "", rate: "" })]);
    expect(row(0).queryByRole("button", { name: /remove/i })).toBeNull();
  });
});

describe("LineItemEditor — the hourly rate prefill", () => {
  test("choosing hours fills in the configured shop rate", async () => {
    const { lastChange, user } = setup([LINE({ unit: "ea", rate: "" })]);

    await user.selectOptions(row(0).getByLabelText(/unit/i), "hr");

    expect(lastChange()[0]!.unit).toBe("hr");
    expect(lastChange()[0]!.rate).toBe("175");
  });

  test("choosing hours never overwrites a rate already typed", async () => {
    const { lastChange, user } = setup([LINE({ unit: "ea", rate: "250" })]);

    await user.selectOptions(row(0).getByLabelText(/unit/i), "hr");

    expect(lastChange()[0]!.rate).toBe("250");
  });

  test("a rate agreed for this job carries to the next hourly line", async () => {
    // Eric negotiated $200/hr on this job; the second labour line should
    // follow what he just typed, not the shop default.
    const { lastChange, user } = setup([
      LINE({ id: "a", unit: "hr", rate: "200" }),
      LINE({ id: "b", unit: "ea", rate: "" }),
    ]);

    await user.selectOptions(row(1).getByLabelText(/unit/i), "hr");

    expect(lastChange()[1]!.rate).toBe("200");
  });

  test("with no configured rate, choosing hours leaves the field empty", async () => {
    const { lastChange, user } = setup([LINE({ unit: "ea", rate: "" })], {
      laborRate: null,
    });

    await user.selectOptions(row(0).getByLabelText(/unit/i), "hr");

    expect(lastChange()[0]!.rate).toBe("");
  });
});

describe("LineItemEditor — the tax toggle", () => {
  test("each line's taxable flag can be turned off independently", async () => {
    const lines = [LINE({ id: "a" }), LINE({ id: "b" })];
    const { lastChange, user } = setup(lines);

    await user.click(row(0).getByRole("checkbox", { name: /tax/i }));

    expect(lastChange()[0]!.taxable).toBe(false);
    expect(lastChange()[1]!.taxable).toBe(true);
  });
});

describe("LineItemEditor — what the line is worth", () => {
  test("shows the computed amount for each line as it is typed", () => {
    setup([LINE({ qty: "25", unit: "hr", rate: "175" })]);
    expect(row(0).getByText("$4,375.00")).toBeInTheDocument();
  });

  test("an unparseable rate shows no amount instead of NaN", () => {
    setup([LINE({ qty: "1", rate: "abc" })]);
    expect(screen.queryByText(/NaN/)).toBeNull();
    expect(row(0).getByText("—")).toBeInTheDocument();
  });

  test("a part-hour quantity computes correctly", () => {
    setup([LINE({ qty: "1.5", unit: "hr", rate: "175" })]);
    expect(row(0).getByText("$262.50")).toBeInTheDocument();
  });
});

describe("LineItemEditor — built for a phone", () => {
  test("number fields ask for the numeric keypad", () => {
    setup([LINE()]);
    expect(row(0).getByLabelText(/qty/i)).toHaveAttribute(
      "inputMode",
      "decimal",
    );
    expect(row(0).getByLabelText(/rate/i)).toHaveAttribute(
      "inputMode",
      "decimal",
    );
  });

  test("every line is a labelled group so screen readers can navigate rows", () => {
    setup([LINE({ id: "a" }), LINE({ id: "b" })]);
    const rows = screen.getAllByRole("group", { name: /line item/i });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAccessibleName("Line item 1");
    expect(rows[1]).toHaveAccessibleName("Line item 2");
  });
});
