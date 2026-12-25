import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import NotesField from "./notes-field";

// Globals are off, so RTL's automatic cleanup never registers.
afterEach(cleanup);

// Two 100pt lines of 8pt Helvetica: twelve capital Ws to a line.
const BOX = { lines: 2, width: 100 };

function Harness({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <NotesField label="Notes" box={BOX} value={value} onChange={setValue} />
  );
}

describe("NotesField", () => {
  test("counts printed lines as the note wraps", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByText("0 of 2 printed lines used")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Notes"), "W".repeat(13));

    expect(
      screen.getByText("On the last of 2 printed lines"),
    ).toBeInTheDocument();
  });

  test("stops taking text once the last printed line is full", async () => {
    const user = userEvent.setup();
    render(<Harness initial={"W".repeat(23)} />);
    const field = screen.getByLabelText("Notes");

    await user.type(field, "WWW");

    expect(field).toHaveValue("W".repeat(24));
  });

  test("refuses text typed into the middle of a full note", () => {
    const full = `${"W".repeat(12)}\n${"W".repeat(12)}`;
    render(<Harness initial={full} />);
    const field = screen.getByLabelText("Notes");

    // Clipping this to fit would keep the new letter and drop the last one.
    fireEvent.change(field, { target: { value: `WWWM${full.slice(3)}` } });

    expect(field).toHaveValue(full);
  });

  test("lets an over-long note be cut down a character at a time", async () => {
    const user = userEvent.setup();
    render(<Harness initial={"one\ntwo\nthree\nfour"} />);
    const field = screen.getByLabelText("Notes");
    expect(
      screen.getByText(/Too long: 4 lines, and 2 print/),
    ).toBeInTheDocument();
    expect(field).toBeInvalid();

    await user.type(field, "{Backspace}");

    expect(field).toHaveValue("one\ntwo\nthree\nfou");
  });

  test("drops characters the PDF cannot print", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const field = screen.getByLabelText("Notes");

    await user.click(field);
    await user.paste("Peña ½ in. 👍 ✔");

    expect(field).toHaveValue("Peña ½ in.  ");
  });

  test("keeps the part of a pasted note that fits", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const field = screen.getByLabelText("Notes");

    await user.click(field);
    await user.paste("one\ntwo\nthree");

    expect(field).toHaveValue("one\ntwo");
  });

  test("says so when text is refused, until something is accepted again", async () => {
    const user = userEvent.setup();
    render(<Harness initial={"W".repeat(24)} />);
    const field = screen.getByLabelText("Notes");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    await user.type(field, "W");
    expect(screen.getByRole("status")).toHaveTextContent(/^The note is full/);

    await user.type(field, "{Backspace}");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  test("says that characters were left out, again at each one, and keeps the cursor", () => {
    render(<Harness initial="Weld only" />);
    const field = screen.getByLabelText<HTMLTextAreaElement>("Notes");
    const said = () =>
      within(screen.getByRole("status")).getByText(/can't print were left out/);
    const typeAt = (value: string, cursor: number) =>
      fireEvent.change(field, {
        target: { value, selectionStart: cursor, selectionEnd: cursor },
      });
    typeAt("Weld 🔥only", 7);
    expect(field).toHaveValue("Weld only");
    expect(field.selectionStart).toBe(5);
    expect(field).toHaveAccessibleDescription(/can't print were left out/);
    const first = said();
    typeAt("Weld 🔥only", 7);
    // The same words in the same place would not be read out.
    expect(said()).not.toBe(first);
  });
});
