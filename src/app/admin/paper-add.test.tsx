import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "../../../convex/lib/permissions";
import {
  button,
  draft,
  enter,
  heading,
  link,
  main,
  nowIs,
  press,
  SHA,
  server,
  show,
  signs,
  words,
} from "./paper-test-setup";

const LIMIT = { bytes: 128 * 1024, pages: 10, pictures: false };
const NOT_CHECKED =
  "We couldn't check the file. Nothing was saved. Try again in a few minutes.";

/** What the server answers by the name of the function. */
const answers = (by: Record<string, unknown>) => {
  server.run = async (name) => {
    const answer = by[name];
    if (answer instanceof Error) throw answer;
    return answer;
  };
};
const sent = (name: string) =>
  server.runs.flatMap(([ran, args]) => (ran === name ? [args] : []));
const pdf = (content = "%PDF-1.7") => new File([content], "example.pdf");
const pdfBox = () => screen.getByLabelText<HTMLInputElement>(/^The PDF/);
const textBox = (name: RegExp) => screen.getByLabelText(name);

const choose = (name: RegExp) =>
  userEvent.click(screen.getByRole("radio", { name }));
const fillDetails = async (file: File) => {
  await userEvent.upload(pdfBox(), file);
  fireEvent.change(textBox(/^Title/), {
    target: { value: " Example  paper " },
  });
  fireEvent.change(textBox(/^Edition/), { target: { value: "1.0" } });
  fireEvent.change(textBox(/^Date of this edition/), {
    target: { value: "2027-01-02" },
  });
};
/** Everything filled in, with the spaces a person can leave behind. */
const fillIn = async (file = pdf()) => {
  show("?screen=paper-add");
  await choose(/They agree to it/);
  await fillDetails(file);
  fireEvent.change(textBox(/^The exact statement/), {
    target: { value: "I agree to the example. " },
  });
};
/** What a screen reader is told by itself. */
const heard = () => screen.getAllByRole("status").map(words);
/** What is said about the thing that has the focus. */
const saidAtFocus = () => {
  const at = document.activeElement;
  const ids = at?.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => words(document.getElementById(id)));
};

beforeEach(() => {
  signs(true);
  Object.assign(server.reads, {
    "paperUpload:limits": { received: LIMIT, agreed: LIMIT },
    "paperState:list": [],
    "paperLook:loaded": [draft()],
  });
});

describe("the way in", () => {
  it("shows only to an account that runs signing", async () => {
    const account = server.reads["people:me"];
    server.reads["people:me"] = undefined;
    const view = show("?screen=papers");
    const door = () => screen.queryByRole("button", { name: "Add a document" });
    expect(door()).not.toBeInTheDocument();
    nowIs(view, { "people:me": account });
    expect(heading()).toBe("Documents");
    expect(door()).toBeVisible();
    await press(/Add a document/);
    expect(heading()).toBe("Add a document");
    expect(link("Documents")).toBeVisible();
    expect(pdfBox().files).toHaveLength(0);
    const warning = "Only add documents you or someone you trust made.";
    expect(pdfBox()).toHaveAccessibleDescription(
      expect.stringContaining(warning),
    );
    expect(screen.getByText(warning, { exact: false })).toBeVisible();
  });

  it("waits for the account when opened by its address", () => {
    const account = server.reads["people:me"];
    server.reads["people:me"] = undefined;
    const view = show("?screen=paper-add");
    expect(screen.queryByLabelText(/^The PDF/)).not.toBeInTheDocument();
    expect(server.asked).not.toContainEqual([
      "paperUpload:limits",
      expect.anything(),
    ]);
    nowIs(view, { "people:me": account });
    expect(heading()).toBe("Add a document");
  });

  it("keeps the link and the form for whoever runs signing, regardless of role", () => {
    // Even with both permissions needed to open Onboarding.
    for (const role of ROLES) {
      signs(false, role);
      for (const page of ["papers", "paper-add", `paper-add&id=${SHA}`]) {
        show(`?screen=${page}`);
        if (page === "papers") expect(heading()).toBe("Documents");
        expect(screen.queryByText("Change the words")).not.toBeInTheDocument();
        expect(screen.queryByText("Add a document")).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/^The PDF/)).not.toBeInTheDocument();
        expect(screen.queryByText("Add and check")).not.toBeInTheDocument();
        cleanup();
      }
    }
    expect(server.asked).not.toContainEqual([
      "paperUpload:limits",
      expect.anything(),
    ]);
    signs(true, "developer");
    show("?screen=paper-add");
    expect(pdfBox()).toBeVisible();
  });
});

it("says what is missing at each box, and goes to the first one", async () => {
  show("?screen=paper-add");
  await press(/Add and check/);
  expect(screen.getAllByRole("alert").map(words)).toEqual([
    "Choose what signing it means.",
    "Choose a PDF.",
    "Enter a title.",
    "Enter an edition.",
    "Enter a full date, like 03/14/2027.",
    "Enter the statement.",
  ]);
  expect(document.activeElement).toBe(
    screen.getByRole("group", { name: /What does signing it mean/ }),
  );
  expect(server.runs).toEqual([]);
});

describe("the statement", () => {
  const received = "I received and read this document.";
  const agreed = "I have read this document and I agree to it.";

  it.each([
    { name: /They received it/, act: "received", statement: received },
    { name: /They agree to it/, act: "agreed", statement: agreed },
  ])("fills and sends the $act sentence", async ({ name, act, statement }) => {
    answers({ "paperUpload:upload": { result: "saved", sha256: SHA } });
    show("?screen=paper-add");
    await choose(name);
    expect(textBox(/^The exact statement/)).toHaveValue(statement);
    await fillDetails(pdf());
    await press(/Add and check/);
    await waitFor(() =>
      expect(sent("paperUpload:upload")).toMatchObject([
        { words: { act, statement } },
      ]),
    );
  });

  it("swaps the original sentence and clears its error but keeps edits", async () => {
    answers({
      "paperUpload:upload": { result: "badWords", fields: ["statement"] },
    });
    show("?screen=paper-add");
    const box = textBox(/^The exact statement/);
    await userEvent.type(box, "I read it.");
    await choose(/They agree to it/);
    expect(box).toHaveValue("I read it.");
    await userEvent.clear(box);
    await choose(/They received it/);
    expect(box).toHaveValue(received);
    await fillDetails(pdf());
    await press(/Add and check/);
    await screen.findByRole("alert");
    await choose(/They agree to it/);
    expect(box).toHaveValue(agreed);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.type(box, " ");
    await choose(/They received it/);
    expect(box).toHaveValue(`${agreed} `);
  });

  it("keeps a draft's words until the box is cleared and the choice changes", async () => {
    show(`?screen=paper-add&id=${SHA}`);
    const box = textBox(/^The exact statement/);
    expect(box).toHaveValue("I agree to the example.");
    await choose(/They received it/);
    expect(box).toHaveValue("I agree to the example.");
    fireEvent.change(box, { target: { value: "   " } });
    await choose(/They agree to it/);
    expect(box).toHaveValue(agreed);
  });
});

it("sends the file with its words and opens the document", async () => {
  answers({ "paperUpload:upload": { result: "saved", sha256: SHA } });
  await fillIn();
  await press(/Add and check/);
  await waitFor(() => expect(heading()).toBe("Example paper"));
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(sent("paperUpload:upload")).toEqual([
    {
      token: "the-token",
      attempt: expect.stringMatching(/^[\w-]{36}$/),
      file: expect.anything(),
      words: {
        title: "Example paper",
        editionLabel: "1.0",
        editionDate: "2027-01-02",
        act: "agreed",
        statement: "I agree to the example.",
        audience: "contractor",
      },
    },
  ]);
});

describe("a refusal", () => {
  const refused = (...problems: object[]) => ({ result: "refused", problems });
  it.each([
    [
      refused({ code: "picture", page: 1 }, { code: "pages", found: 14 }),
      "Page 1 has a picture, such as a logo. Take the pictures out, save it as a PDF again, then choose the new file.",
    ],
    [
      refused({ code: "picture" }),
      "This file has a picture, such as a logo. Take the pictures out, save it as a PDF again, then choose the new file.",
    ],
    [
      refused({ code: "notPdf" }),
      "This isn't a PDF. Save it as a PDF, then choose the new file.",
    ],
    [
      refused({ code: "password" }),
      "This file is locked with a password. Save it without one, then choose the new file.",
    ],
    [
      refused({ code: "size", found: 310, most: 128 }),
      "This file is 310 KB. It can be at most 128 KB. Make it smaller, then choose the new file.",
    ],
    [
      refused({ code: "pages", found: 14, most: 10 }),
      "This file has 14 pages. It can have at most 10. Make it shorter, then choose the new file.",
    ],
    [
      refused({ code: "pages" }),
      "This file has too many pages. It can have at most 10. Make it shorter, then choose the new file.",
    ],
    [
      refused({ code: "form", page: 3 }),
      "This file has boxes to fill in. Save it without them, then choose the new file.",
    ],
    [
      refused({ code: "hidden" }),
      "This file has something that moves or can't be seen, such as a video, a comment, a button or words cut off at the edge. Take it out, save it as a PDF again, then choose the new file.",
    ],
    [
      refused({ code: "hidden", page: 2 }),
      "Page 2 has something that moves or can't be seen, such as a video, a comment, a button or words cut off at the edge. Take it out, save it as a PDF again, then choose the new file.",
    ],
    [
      refused({ code: "seeThrough", page: 2 }),
      "Page 2 has see-through parts, such as a shadow or a highlight. Take them out, save it as a PDF again, then choose the new file.",
    ],
    [
      refused({ code: "font", page: 2 }),
      "The site can't check a font in this PDF. Print the document to PDF, then choose the new file. If that doesn't help, use another font, such as Arial.",
    ],
    [
      refused({ code: "detailed" }),
      "This PDF is too detailed for the site. Try a shorter or simpler version.",
    ],
    [
      refused({ code: "unreadable", page: 2 }),
      "The site can't use this PDF. Print the document to PDF, then choose the new file.",
    ],
    [
      { result: "sameFile", title: "Shop rules", editionLabel: "1.0" },
      "This is the same file as Shop rules, edition 1.0. It can't be added again.",
    ],
    [
      { result: "withdrawn" },
      "This file was withdrawn. It can't be used again.",
    ],
  ])("of the file %j is said at the file", async (answer, text) => {
    answers({ "paperUpload:upload": answer });
    await fillIn();
    await press(/Add and check/);
    await waitFor(() => expect(pdfBox()).toHaveFocus());
    expect(saidAtFocus()).toEqual([
      text,
      "Only add documents you or someone you trust made. Text only, no pictures for now. At most 128 KB and 10 pages.",
    ]);
    expect(pdfBox().files).toHaveLength(1);
    expect(textBox(/^Title/)).toHaveValue(" Example  paper ");
    expect(textBox(/^The exact statement/)).toHaveValue(
      "I agree to the example. ",
    );
  });

  it("doesn't stop a new file with the same name from being sent", async () => {
    answers({ "paperUpload:upload": { result: "withdrawn" } });
    const old = pdf();
    await fillIn(old);
    await press(/Add and check/);
    await screen.findByRole("alert");
    // As Chrome does it: the box holds the new file and there is no event.
    old.arrayBuffer = async () => {
      throw new DOMException("Changed", "NotReadableError");
    };
    Object.defineProperty(pdfBox(), "files", { value: [pdf("%PDF-1.7 new")] });
    await press(/Add and check/);
    await waitFor(() => expect(sent("paperUpload:upload")).toHaveLength(2));
  });

  it("says so when the browser can't read the file", async () => {
    const file = pdf();
    file.arrayBuffer = async () => {
      throw new DOMException("Changed", "NotReadableError");
    };
    await fillIn(file);
    await press(/Add and check/);
    await waitFor(() => expect(pdfBox()).toHaveFocus());
    expect(saidAtFocus()[0]).toBe(
      "Your browser can't read this file any more. Choose it again.",
    );
    expect(server.runs).toEqual([]);
  });

  it("goes when they choose another file", async () => {
    answers({ "paperUpload:upload": { result: "withdrawn" } });
    await fillIn();
    await press(/Add and check/);
    expect(await screen.findByRole("alert")).toBeVisible();
    await userEvent.upload(pdfBox(), pdf("%PDF-1.7 new"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("of a title that is taken is said at the title", async () => {
    answers({
      "paperUpload:upload": { result: "titleTaken", title: "Example paper" },
    });
    await fillIn();
    await press(/Add and check/);
    await waitFor(() => expect(textBox(/^Title/)).toHaveFocus());
    expect(saidAtFocus()).toEqual([
      "We already have a document called Example paper. Choose another title.",
    ]);
  });

  it("of words that can't be printed is said at each of them", async () => {
    answers({
      "paperUpload:upload": {
        result: "badWords",
        fields: ["editionLabel", "statement"],
      },
    });
    await fillIn();
    await press(/Add and check/);
    await waitFor(() => expect(textBox(/^Edition/)).toHaveFocus());
    expect(screen.getAllByRole("alert").map(words)).toEqual([
      "This has a character we can't print, such as an emoji, a tab or a hidden one. Take it out, or type the text again.",
      "This has a character we can't print, such as an emoji, a tab or a hidden one. Take it out, or type the text again.",
    ]);
  });

  it.each([
    [{ result: "limited" }, "Too many uploads. Try again in an hour."],
    [
      { result: "changed" },
      "This document was changed after you opened this page, so this wasn't saved. Copy what you typed, then press Cancel and open it again.",
    ],
    [{ result: "notChecked" }, NOT_CHECKED],
  ])("of %j is said above the buttons", async (answer, text) => {
    answers({ "paperUpload:upload": answer });
    await fillIn();
    await press(/Add and check/);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    await waitFor(() => expect(alert).toHaveFocus());
  });
});

it.each([
  ["", "This file is 129 KB. It can be at most 128 KB."],
  ["/Subtype /Image ", "This file has a picture, such as a logo."],
])("doesn't send a file that is too big %j", async (start, text) => {
  await fillIn(pdf(start + "x".repeat(LIMIT.bytes + 1)));
  await press(/Add and check/);
  await waitFor(() => expect(pdfBox()).toHaveFocus());
  expect(saidAtFocus()[0]).toContain(text);
  expect(server.runs).toEqual([]);
});

describe("while the file is checked", () => {
  /** A check that goes on until the test says so. */
  const checking = async (cancel: unknown) => {
    const check = { end: (_answer: unknown) => {}, fail: (_: Error) => {} };
    server.run = async (name) =>
      name === "paperUpload:upload"
        ? new Promise((resolve, reject) => {
            Object.assign(check, { end: resolve, fail: reject });
          })
        : cancel;
    await fillIn();
    await press(/Add and check/);
    await waitFor(() => expect(sent("paperUpload:upload")).toHaveLength(1));
    return check;
  };
  const attempt = () => {
    const [args] = sent("paperUpload:upload") as { attempt: string }[];
    return { token: "the-token", attempt: args?.attempt };
  };

  it("says so and locks the boxes", async () => {
    await checking(null);
    expect(heard()).toContain("Checking the file…");
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("value");
    expect(main()).toContain("This can take a minute. Keep this page open.");
    expect(await button(/Checking…/)).toHaveFocus();
    expect(pdfBox()).toBeDisabled();
    expect(textBox(/^Title/)).toBeDisabled();
  });

  it("stops with Cancel, and keeps what was typed", async () => {
    await checking({ result: "canceled" });
    await press(/^Cancel$/);
    expect(await button(/Add and check/)).toBeEnabled();
    expect(sent("paperUpload:cancel")).toEqual([attempt()]);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(heard()).toContain("Canceled. Nothing was saved.");
    expect(textBox(/^Title/)).toHaveValue(" Example  paper ");
    expect(pdfBox().files).toHaveLength(1);
  });

  it("keeps Cancel in view", async () => {
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    await checking(null);
    const cancel = await button(/^Cancel$/);
    expect(
      seen.mock.contexts.some((box) => (box as Element).contains(cancel)),
    ).toBe(true);
    seen.mockRestore();
  });

  it("stays at the box that was refused after a Cancel that failed", async () => {
    const check = await checking(null);
    server.run = async () => {
      throw new Error("Server error");
    };
    await press(/^Cancel$/);
    await screen.findByRole("alert");
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    const problems = [{ code: "notPdf" }];
    await act(async () => check.end({ result: "refused", problems }));
    await waitFor(() => expect(pdfBox()).toHaveFocus());
    const last = seen.mock.contexts.at(-1) as Element;
    seen.mockRestore();
    expect(last.contains(pdfBox())).toBe(true);
  });

  it("says so when Cancel fails, and can be pressed again", async () => {
    await checking({ result: "canceled" });
    const answer = server.run;
    server.run = async () => {
      throw new Error("Server error");
    };
    await press(/^Cancel$/);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't cancel. Try again.",
    );
    expect(await button(/Checking…/)).toBeInTheDocument();
    server.run = answer;
    await press(/^Cancel$/);
    expect(await button(/Add and check/)).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens the document when Cancel came too late", async () => {
    await checking({ result: "saved", sha256: SHA });
    await press(/^Cancel$/);
    await waitFor(() => expect(heading()).toBe("Example paper"));
  });

  it.each([
    [{ result: "saved", sha256: SHA }, "Example paper", ""],
    [{ result: "canceled" }, "Add a document", NOT_CHECKED],
  ])(
    "asks what became of it when the connection is lost: %j",
    async (answer, title, text) => {
      const check = await checking(answer);
      await act(async () => check.fail(new Error("Connection lost")));
      await waitFor(() => expect(heading()).toBe(title));
      expect(sent("paperUpload:cancel")).toEqual([attempt()]);
      expect(main()).toContain(text);
    },
  );

  it("says that it doesn't know when that can't be asked either", async () => {
    const check = await checking(null);
    server.run = async () => {
      throw new Error("Connection lost");
    };
    await act(async () => check.fail(new Error("Connection lost")));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "The connection was lost, so we don't know if it was saved. Look under Documents before you try again.",
    );
    expect(main()).not.toContain("Nothing was saved");
  });

  it("asks before they leave, and then stops it", async () => {
    const check = await checking({ result: "canceled" });
    await enter(link("Documents"));
    const dialog = within(screen.getByRole("alertdialog"));
    expect(sent("paperUpload:cancel")).toEqual([]);
    await enter(dialog.getByRole("button", { name: "Leave anyway" }));
    await waitFor(() => expect(heading()).toBe("Documents"));
    expect(sent("paperUpload:cancel")).toEqual([attempt()]);
    // Saved all the same: it must not pull them back here.
    await act(async () => check.end({ result: "saved", sha256: SHA }));
    expect(heading()).toBe("Documents");
  });
});

describe("while the browser still reads the file", () => {
  /** A file that takes until the test says so. */
  const reading = async () => {
    const file = pdf();
    const read = { end: () => {} };
    file.arrayBuffer = () =>
      new Promise((resolve) => {
        read.end = () => resolve(new ArrayBuffer(8));
      });
    await fillIn(file);
    await press(/Add and check/);
    expect(heard()).toContain("Checking the file…");
    return read;
  };

  it("sends nothing after Cancel", async () => {
    const read = await reading();
    await press(/^Cancel$/);
    expect(heard()).toContain("Canceled. Nothing was saved.");
    await act(async () => read.end());
    expect(server.runs).toEqual([]);
    expect(heading()).toBe("Add a document");
  });

  it("sends nothing after they left", async () => {
    const read = await reading();
    await enter(link("Documents"));
    const dialog = within(screen.getByRole("alertdialog"));
    await enter(dialog.getByRole("button", { name: "Leave anyway" }));
    await waitFor(() => expect(heading()).toBe("Documents"));
    await act(async () => read.end());
    expect(server.runs).toEqual([]);
  });
});
