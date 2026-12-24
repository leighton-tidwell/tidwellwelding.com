import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { dayProblem } from "../../../convex/lib/dates";
import DateField, { type DateFieldProps, useDateGate } from "./date-field";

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

/** Press a key that leaves the box with a half-typed date, "03/__/2027", or
 * without one. jsdom has no date editor, so it never reports one itself. */
function pressKey(box: HTMLElement, badInput: boolean) {
  Object.defineProperty(box, "validity", {
    configurable: true,
    value: { badInput },
  });
  fireEvent.keyUp(box);
}

/** A date box that keeps what is typed, and what the form holds beside it. */
function Kept({
  start,
  ...props
}: { start: string } & Partial<DateFieldProps>) {
  const [value, setValue] = useState(start);
  return (
    <>
      <DateField
        id="due"
        label="Due date"
        value={value}
        onChange={setValue}
        problem={dayProblem(value)}
        {...props}
      />
      <output>{value}</output>
    </>
  );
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

  // No key has come up yet, so the form still holds "", the same as an empty
  // box. Saving it would clear a date nobody meant to clear.
  test("a half-typed date stops the save, though its value reads as empty", () => {
    const onSave = vi.fn();
    render(<Form problem={null} onSave={onSave} />);
    const box = screen.getByLabelText("Due date");
    Object.defineProperty(box, "validity", { value: { badInput: true } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(box).toHaveFocus();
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

const HALF = "Enter a full date, like 03/14/2027.";

test("a half-typed date is a change to the form, not an empty box", () => {
  render(<Kept start="" />);
  const box = screen.getByLabelText("Due date");
  const held = screen.getByRole("status");
  pressKey(box, true);
  expect(held).not.toBeEmptyDOMElement();
  expect(screen.queryByText(HALF)).toBeNull();
  fireEvent.blur(box);
  expect(screen.getByText(HALF)).toBeInTheDocument();
  expect(box).toHaveAttribute("aria-invalid", "true");
  // Deleted again: as it was.
  pressKey(box, false);
  expect(held).toBeEmptyDOMElement();
  expect(screen.queryByText(HALF)).toBeNull();
});

test("a box that was left before keeps quiet while another date is typed", () => {
  render(<Kept start="2027-03-14" />);
  const box = screen.getByLabelText("Due date");
  fireEvent.blur(box);
  fireEvent.change(box, { target: { value: "0002-03-14" } });
  expect(screen.queryByText(PROBLEM)).toBeNull();
  fireEvent.blur(box);
  expect(screen.getByText(PROBLEM)).toBeInTheDocument();
  // Being fixed: the message stays until the date is right.
  fireEvent.change(box, { target: { value: "0020-03-14" } });
  expect(screen.getByText(PROBLEM)).toBeInTheDocument();
  fireEvent.change(box, { target: { value: "2020-03-14" } });
  expect(screen.queryByText(PROBLEM)).toBeNull();
});

test("a box that may be empty says what that means, and has a button to empty it", async () => {
  render(<Kept start="2027-03-14" empty="No end date" remove="Remove" />);
  const box = screen.getByLabelText("Due date");
  expect(screen.queryByText("No end date")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  const note = screen.getByText("No end date");
  expect(box).toHaveValue("");
  expect(box).toHaveAccessibleDescription("No end date");
  // The button is gone, so the focus moves to what replaced it.
  expect(note).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
});
