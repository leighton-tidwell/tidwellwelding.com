import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import DateField, { useDateGate } from "./date-field";

afterEach(cleanup);

const PROBLEM = "Enter a year from 2000 to 2100.";

/** A form with one date box and a Save that runs the shared check. */
function Form({
  problem,
  onSave,
}: {
  problem: string | null;
  onSave: () => void;
}) {
  const dates = useDateGate();
  const [value, setValue] = useState("");
  return (
    <>
      <DateField
        id="due"
        label="Due date"
        value={value}
        onChange={setValue}
        problem={problem}
        reveal={dates.attempt}
      />
      <button
        type="button"
        onClick={() => {
          if (dates.ready([{ id: "due", problem }])) onSave();
        }}
      >
        Save
      </button>
    </>
  );
}

/** Make the box report a half-typed date, as a browser does for "03/__/2027".
 * jsdom has no date editor, so it never sets this itself. */
function halfType(box: HTMLElement) {
  Object.defineProperty(box, "validity", {
    configurable: true,
    value: { badInput: true },
  });
}

describe("DateField", () => {
  test("keeps quiet about a problem while the date is still being typed", () => {
    render(
      <DateField
        id="due"
        label="Due date"
        value="0002-03-14"
        onChange={() => {}}
        problem={PROBLEM}
      />,
    );
    expect(screen.queryByText(PROBLEM)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Due date")).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  test("says what is wrong once the box is left, tied to the box", async () => {
    const user = userEvent.setup();
    render(
      <DateField
        id="due"
        label="Due date"
        value="0002-03-14"
        onChange={() => {}}
        problem={PROBLEM}
      />,
    );
    const box = screen.getByLabelText("Due date");
    await user.click(box);
    await user.tab();
    const message = screen.getByText(PROBLEM);
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box.getAttribute("aria-describedby")).toContain(message.id);
  });

  test("stops the picker at the years the app accepts", () => {
    render(
      <DateField
        id="due"
        label="Due date"
        value=""
        onChange={() => {}}
        problem={null}
      />,
    );
    const box = screen.getByLabelText("Due date");
    expect(box).toHaveAttribute("type", "date");
    expect(box).toHaveAttribute("min", "2000-01-01");
    expect(box).toHaveAttribute("max", "2100-12-31");
  });

  test("a date-and-time box stops at the same years", () => {
    render(
      <DateField
        id="ended"
        label="Ended"
        value=""
        onChange={() => {}}
        problem={null}
        withTime
      />,
    );
    const box = screen.getByLabelText("Ended");
    expect(box).toHaveAttribute("type", "datetime-local");
    expect(box).toHaveAttribute("min", "2000-01-01T00:00");
    expect(box).toHaveAttribute("max", "2100-12-31T23:59");
  });
});

describe("the check a form runs before it saves", () => {
  test("saves when the date has no problem", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<Form problem={null} onSave={onSave} />);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("a problem stops the save, shows on the box and takes the focus", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<Form problem={PROBLEM} onSave={onSave} />);
    expect(screen.queryByText(PROBLEM)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(PROBLEM)).toBeInTheDocument();
    expect(screen.getByLabelText("Due date")).toHaveFocus();
  });

  // The browser reports a half-typed date as "", the same as an empty box.
  // Saving it would clear a date nobody meant to clear.
  test("a half-typed date stops the save, though its value reads as empty", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<Form problem={null} onSave={onSave} />);
    const box = screen.getByLabelText("Due date");
    halfType(box);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText("Enter a full date, like 03/14/2027."),
    ).toBeInTheDocument();
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("aria-invalid", "true");
  });
});

test("a Save that finds a problem brings the whole field into view, with its message", async () => {
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  render(<Form problem={PROBLEM} onSave={() => {}} />);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(scrolled.mock.contexts.at(-1)).toContainElement(
    screen.getByText(PROBLEM),
  );
  scrolled.mockRestore();
});
