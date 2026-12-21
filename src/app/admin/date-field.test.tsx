import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test } from "vitest";
import DateField from "./date-field";

afterEach(cleanup);

const PROBLEM = "Enter a year from 2000 to 2100.";

describe("DateField", () => {
  test("keeps quiet about a problem while the date is still being typed", () => {
    render(
      <DateField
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

  test("says what is wrong at once when the form was submitted", () => {
    render(
      <DateField
        label="Due date"
        value=""
        onChange={() => {}}
        problem={PROBLEM}
        reveal
      />,
    );
    expect(screen.getByText(PROBLEM)).toBeInTheDocument();
  });

  test("stops the picker at the years the app accepts", () => {
    render(
      <DateField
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

  test("a date-and-time box gets the same limits, and a closer one when given", () => {
    render(
      <DateField
        label="Ended"
        value=""
        onChange={() => {}}
        problem={null}
        withTime
        max="2026-12-21T17:00"
      />,
    );
    const box = screen.getByLabelText("Ended");
    expect(box).toHaveAttribute("type", "datetime-local");
    expect(box).toHaveAttribute("min", "2000-01-01T00:00");
    expect(box).toHaveAttribute("max", "2026-12-21T17:00");
  });
});
