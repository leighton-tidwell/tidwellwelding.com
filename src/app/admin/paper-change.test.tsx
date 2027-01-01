import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it } from "vitest";
import { ROLES } from "../../../convex/lib/permissions";
import {
  alerts,
  draft,
  each,
  enter,
  files,
  heading,
  holder,
  link,
  main,
  notes,
  nowIs,
  type Paper,
  page,
  paper,
  press,
  SHA,
  server,
  show,
  signed,
  signs,
  waiting,
  words,
} from "./paper-test-setup";

const LIMIT = { bytes: 128 * 1024, pages: 10, pictures: false };
const OTHER = "c".repeat(64);

/** What the server answers by the name of the function. */
const answers = (by: Record<string, () => unknown>) => {
  server.run = async (name) =>
    name === "paperLook:check" ? files() : by[name]?.();
};
const sent = (name: string) =>
  server.runs.flatMap(([ran, args]) => (ran === name ? [args] : []));
const dialog = () => within(screen.getByRole("alertdialog"));
/** The same draft after the other account changed its words. */
const changed = () =>
  draft({
    wordsSha256: "f".repeat(64),
    words: { ...draft().words, title: "Newer paper" },
  });
const answer = (name: string) => enter(dialog().getByRole("button", { name }));
const buttonNow = (name: string | RegExp) =>
  screen.queryByRole("button", { name });

beforeEach(() => {
  signs(true);
  Object.assign(server.reads, {
    "paperUpload:limits": { received: LIMIT, agreed: LIMIT },
    "paperState:list": [],
  });
  answers({});
});

describe("changing one that waits", () => {
  const title = () => screen.getByLabelText<HTMLInputElement>(/^Title/);
  const open = async () => {
    const view = waiting(draft());
    await press(/^Change the words/);
    return view;
  };
  const retitle = (value: string) =>
    fireEvent.change(title(), { target: { value } });

  it("offers no changes to accounts that don't run signing", () => {
    for (const role of ROLES) {
      signs(false, role);
      waiting(draft());
      expect(heading()).toBe("Example paper");
      expect(buttonNow(/Change the words|Throw it away/)).toBeNull();
      cleanup();
    }
  });

  it("starts with its words, and saves other ones without a file", async () => {
    answers({
      "paperUpload:changeWords": () => {
        const { words } = draft();
        server.reads["paperLook:loaded"] = [
          draft({ words: { ...words, title: "Other paper" } }),
        ];
        return { result: "saved", sha256: SHA };
      },
    });
    await open();
    expect(heading()).toBe("Change the words");
    expect(title().value).toBe("Example paper");
    expect(screen.getByLabelText(/^The PDF/)).not.toBeRequired();
    retitle("Other paper");
    await press(/^Save and check/);
    await waitFor(() => expect(heading()).toBe("Other paper"));
    expect(sent("paperUpload:changeWords")).toEqual([
      {
        ...{ token: "the-token", sha256: SHA },
        wordsSha256: draft().wordsSha256,
        words: { ...draft().words, title: "Other paper" },
      },
    ]);
    expect(main()).toContain("You changed it. Look at both files again.");
    expect(sent("paperUpload:upload")).toEqual([]);
  });

  it("sends another PDF in place of this one, and opens that", async () => {
    answers({
      "paperUpload:upload": () => {
        server.reads["paperLook:loaded"] = [draft({ sha256: OTHER })];
        return { result: "saved", sha256: OTHER };
      },
    });
    await open();
    await userEvent.upload(
      screen.getByLabelText(/^The PDF/),
      new File(["%PDF-1.7"], "example.pdf"),
    );
    await press(/^Save and check/);
    await waitFor(() => expect(window.location.search).toContain(OTHER));
    expect(sent("paperUpload:upload")).toEqual([
      expect.objectContaining({
        ...{ changes: SHA, wordsSha256: draft().wordsSha256 },
        words: draft().words,
      }),
    ]);
  });

  it("waits for the list before it opens another PDF", async () => {
    answers({
      "paperUpload:upload": () => ({ result: "saved", sha256: OTHER }),
    });
    const view = await open();
    await userEvent.upload(
      screen.getByLabelText(/^The PDF/),
      new File(["%PDF-1.7"], "example.pdf"),
    );
    await press(/^Save and check/);
    await waitFor(() => expect(buttonNow(/^Save|^Checking/)).toBeNull());
    expect(heading()).toBe("Change the words");
    expect(window.location.search).not.toContain(OTHER);
    nowIs(view, { "paperLook:loaded": [draft({ sha256: OTHER })] });
    await waitFor(() => expect(heading()).toBe("Example paper"));
    expect(window.location.search).toContain(OTHER);
  });

  it("keeps what was typed when it can't be changed any more", async () => {
    answers({
      "paperUpload:changeWords": () => {
        server.reads["paperLook:loaded"] = [];
        return { result: "gone" };
      },
    });
    await open();
    retitle("Other paper");
    await press(/^Save and check/);
    await waitFor(() =>
      expect(alerts()).toEqual([
        "This document can't be changed any more. It was published or thrown away. Nothing was saved.",
      ]),
    );
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(title().value).toBe("Other paper");
  });

  it.each([
    ["words", "paperUpload:changeWords", false],
    ["another PDF", "paperUpload:upload", true],
  ])(
    "doesn't undo what the other account saved meanwhile, with %s",
    async (_what, name, withFile) => {
      answers({ [name]: () => ({ result: "changed" }) });
      const view = await open();
      retitle("Other paper");
      if (withFile) {
        await userEvent.upload(
          screen.getByLabelText(/^The PDF/),
          new File(["%PDF-1.7"], "example.pdf"),
        );
      }
      nowIs(view, { "paperLook:loaded": [changed()] });
      await press(/^Save and check/);
      await waitFor(() =>
        expect(alerts()).toEqual([
          "This document was changed after you opened this page, so this wasn't saved. Copy what you typed, then press Cancel and open it again.",
        ]),
      );
      expect(screen.getByRole("alert")).toHaveFocus();
      expect(title().value).toBe("Other paper");
      // What the form started from, not what the list says by now.
      expect(sent(name)).toEqual([
        expect.objectContaining({ wordsSha256: draft().wordsSha256 }),
      ]);
    },
  );

  it("goes back without asking the server when nothing changed", async () => {
    await open();
    await press(/^Save and check/);
    expect(heading()).toBe("Example paper");
    expect(main()).not.toContain("You changed it");
    await press(/^Change the words/);
    await press(/^Cancel/);
    expect(heading()).toBe("Example paper");
    expect(sent("paperUpload:changeWords")).toEqual([]);
  });

  it("asks before typed words are left", async () => {
    await open();
    retitle("Other paper");
    await press(/^Cancel/);
    expect(heading()).toBe("Change the words");
    await answer("Leave without saving");
    await waitFor(() => expect(heading()).toBe("Example paper"));
  });

  it("can't be shown once it is gone", () => {
    server.reads["paperLook:loaded"] = [];
    show(`?screen=paper-add&id=${SHA}`);
    expect(heading()).toBe("This document can't be shown");
  });
});

describe("throwing away one that waits", () => {
  const ask = async () => {
    const view = waiting(draft());
    await press(/^Throw it away/);
    return view;
  };
  const leavesTheList = (result: string) => () => {
    server.reads["paperLook:loaded"] = [];
    return { result };
  };

  it("asks first", async () => {
    await ask();
    expect(words(screen.getByRole("alertdialog"))).toContain(
      "Throw away Example paper?Nobody has it. The file and what you typed are gone for good.",
    );
    await answer("Keep it");
    expect(heading()).toBe("Example paper");
    expect(sent("paperUpload:throwAway")).toEqual([]);
  });

  it.each([
    ["thrownAway", "Example paper is gone."],
    ["gone", "Example paper is gone."],
    [
      "published",
      "Example paper is published already, so it can't be thrown away.",
    ],
  ])("%s: goes to the list and says so", async (result, text) => {
    answers({ "paperUpload:throwAway": leavesTheList(result) });
    await ask();
    await answer("Throw it away");
    await waitFor(() => expect(heading()).toBe("Documents"));
    expect(main()).toContain(text);
    expect(sent("paperUpload:throwAway")).toEqual([
      {
        ...{ token: "the-token", sha256: SHA },
        wordsSha256: draft().wordsSha256,
      },
    ]);
  });

  it("asks again when the words changed while the question was open", async () => {
    const view = await ask();
    nowIs(view, { "paperLook:loaded": [changed()] });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(heading()).toBe("Newer paper");
    await press(/^Throw it away/);
    expect(words(screen.getByRole("alertdialog"))).toContain(
      "Throw away Newer paper?",
    );
    expect(sent("paperUpload:throwAway")).toEqual([]);
  });

  it("stays, and says so, when it was changed meanwhile", async () => {
    answers({
      "paperUpload:throwAway": () => {
        server.reads["paperLook:loaded"] = [changed()];
        return { result: "changed" };
      },
    });
    await ask();
    await answer("Throw it away");
    await waitFor(() =>
      expect(alerts()).toEqual([
        "This document was changed meanwhile, so it wasn't thrown away. Look at it before you try again.",
      ]),
    );
    expect(heading()).toBe("Newer paper");
    await press(/^Throw it away/);
    await answer("Keep it");
    expect(buttonNow(/^Change the words/)).toBeVisible();
  });

  it("stays, and says so, when no answer comes", async () => {
    answers({
      "paperUpload:throwAway": () => {
        throw new Error("lost");
      },
    });
    await ask();
    await answer("Throw it away");
    await waitFor(() =>
      expect(alerts()).toEqual([
        "We didn't get an answer. Look at the list before you try again.",
      ]),
    );
    expect(heading()).toBe("Example paper");
  });

  it("doesn't pull them back once they went on", async () => {
    let done = (_answer: unknown) => {};
    answers({
      "paperUpload:throwAway": () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    });
    await ask();
    await answer("Throw it away");
    await enter(link("Documents"));
    await enter(link("Onboarding"));
    await waitFor(() => expect(heading()).toBe("Onboarding"));
    await act(async () => done({ result: "thrownAway" }));
    expect(heading()).toBe("Onboarding");
  });
});

describe("stopping a published one and bringing it back", () => {
  const stopped = { active: false, stopped: { by: "Robin Example", at: 0 } };
  const becomes = (fields: Partial<Paper>) => () => {
    server.reads["paperState:document"] = paper(fields);
    return null;
  };

  it("stops it after a question, and says what that means", async () => {
    answers({ "onboarding:retireTask": becomes(stopped) });
    page({ runsSigning: "no" });
    await press(/^Stop using it/);
    expect(words(screen.getByRole("alertdialog"))).toContain(
      "Stop using \"Example paper\"?It comes off nobody's list by itself. People who have it open keep it. It can't be given to anyone new.",
    );
    await answer("Stop using it");
    await waitFor(() =>
      expect(words(document.activeElement)).toMatch(/^No longer in use/),
    );
    expect(notes()).toHaveLength(1);
    expect(sent("onboarding:retireTask")).toEqual([
      { token: "the-token", taskId: "paper-1" },
    ]);
  });

  it("brings it back after a question", async () => {
    answers({ "onboarding:unretireTask": becomes({}) });
    page(stopped);
    await press(/^Bring it back/);
    expect(words(screen.getByRole("alertdialog"))).toContain(
      'Use "Example paper" again?This gives it to nobody by itself. Its last edition, 1.0, can be given to people again from now on.',
    );
    await answer("Bring it back");
    await waitFor(() =>
      expect(words(document.activeElement)).toBe("It is in use again."),
    );
    expect(sent("onboarding:unretireTask")).toEqual([
      { token: "the-token", taskId: "paper-1" },
    ]);
  });

  it("offers only what the server says this account can do", () => {
    const refused = (runsSigning: "yes" | "no") => {
      for (const fields of [{}, stopped]) {
        page({ ...fields, runsSigning, change: null });
        expect(heading()).toBe("Example paper");
        expect(buttonNow(/Stop using it|Bring it back/)).toBeNull();
        cleanup();
      }
    };
    refused("yes");
    for (const role of ROLES) {
      signs(false, role);
      refused("no");
    }
  });

  it("shows the server's words when it is refused", async () => {
    answers({
      "onboarding:retireTask": () => {
        throw new ConvexError("It is in the starter tasks.");
      },
    });
    page();
    await press(/^Stop using it/);
    await answer("Stop using it");
    await waitFor(() =>
      expect(alerts()).toEqual(["It is in the starter tasks."]),
    );
    expect(buttonNow("Stop using it")).toBeVisible();
  });

  it("takes its refusal away when the other account stopped it", async () => {
    answers({
      "onboarding:retireTask": () => {
        throw new Error("lost");
      },
    });
    const view = page();
    await press(/^Stop using it/);
    await answer("Stop using it");
    await waitFor(() =>
      expect(alerts()).toEqual(["It is still in use. Try again."]),
    );
    nowIs(view, {
      "paperState:document": paper({ ...stopped, change: "bringBack" }),
    });
    expect(buttonNow("Bring it back")).toBeVisible();
    expect(alerts()).toEqual([]);
  });
});

describe("many people", () => {
  const people = (count: number) =>
    Array.from({ length: count }, (_, n) => {
      const fields = {
        assignmentId: `assignment-${n}` as never,
        name: `Person ${n}`,
      };
      // Only the last one still has to sign.
      return each(n === count - 1 ? holder(fields) : signed(fields));
    });
  const names = () =>
    [...document.querySelectorAll(".ob-people > li")].map(
      (row) => words(row)?.match(/Person \d+/)?.[0],
    );

  it("shows 10, who still has to sign first, then all of them", async () => {
    page({ holders: people(12) });
    expect(names()).toEqual([
      "Person 11",
      ...Array.from({ length: 9 }, (_, n) => `Person ${n}`),
    ]);
    await press(/^Show all 12/);
    expect(names()).toHaveLength(12);
    expect(words(document.activeElement)).toMatch(/Person 9/);
    expect(buttonNow(/^Show all/)).toBeNull();
  });

  it("shows 10 without a button", () => {
    page({ holders: people(10) });
    expect(names()).toHaveLength(10);
    expect(buttonNow(/^Show all/)).toBeNull();
  });
});
