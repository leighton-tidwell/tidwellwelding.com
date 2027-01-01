import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NO_SAMPLE, WRONG_FILE } from "../../../convex/lib/paperAnswers";
import {
  alerts,
  box,
  button,
  day,
  draft,
  enter,
  field,
  files,
  goBack,
  heading,
  link,
  looked,
  main,
  notes,
  nowIs,
  openTabs,
  paper,
  press,
  row,
  run,
  SHA,
  server,
  waiting,
  words,
} from "./paper-test-setup";

describe("publishing", () => {
  beforeEach(openTabs);
  const tick = (name: RegExp) =>
    userEvent.click(screen.getByRole("checkbox", { name }));
  const published = () =>
    server.runs.filter(([name]) => name === "paperPublishing:publish");
  const now = (state: string) => {
    server.reads["paperPublishing:canPublish"] = { state };
  };
  /** What the server answers to the password. */
  const answers = (answer: () => unknown) => {
    server.run = async (name) =>
      name === "paperLook:check" ? files() : answer();
  };
  /** Both files opened, both boxes ticked. */
  const ready = async () => {
    const view = waiting(draft());
    await lookAndTick();
    return view;
  };
  const lookAndTick = async () => {
    await press(/^Open the document/);
    await press(/^Open the sample/);
    await waitFor(() => expect(main()).not.toContain("Not opened yet"));
    await tick(/^This exact statement/);
    await tick(/^I looked at every page/);
  };
  const ask = async () => {
    const view = await ready();
    await press(/^Publish$/);
    return view;
  };
  const send = async (password = "my-own-password") => {
    if (password) await userEvent.type(field(), password);
    await enter(within(box()).getByRole("button", { name: "Publish" }));
  };

  test("says what is missing, leads there, and sends nothing", async () => {
    waiting(draft());
    await press(/^Publish$/);
    expect(alerts()).toEqual([
      "Not published yetOpen the document.Open the sample of the signed copy.Tick that the statement and the document have been checked.Tick that you looked at every page of the sample.",
    ]);
    expect(words(document.activeElement)).toMatch(/^Open the document/);
    await enter(link(/^Tick that you looked/));
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: /^I looked at every page/ }),
    );
    await press(/^Open the document/);
    await tick(/^I looked at every page/);
    await waitFor(() =>
      expect(alerts()).toEqual([
        "Not published yetOpen the sample of the signed copy.Tick that the statement and the document have been checked.",
      ]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(published()).toEqual([]);
  });

  test.each([
    ["agreed", "The statement says that they agree to it."],
    ["received", "The statement says that they received it."],
  ] as const)(
    "the first box says what the statement means: %s",
    async (act, text) => {
      waiting(draft({ words: { ...draft().words, act } }));
      expect(
        (await screen.findAllByRole("checkbox")).map((at) =>
          words(at.closest("label")),
        ),
      ).toEqual([
        `This exact statement and this document have been checked and may be used. ${text}`,
        "I looked at every page of the sample, and it is right.",
      ]);
    },
  );

  test("sends what was looked at, and stays on the page of the published one", async () => {
    const mine = { sha256: SHA, mayGive: false };
    server.reads["paperState:document"] = paper(mine);
    answers(() => {
      // Both can come before the answer.
      server.reads["paperLook:loaded"] = [];
      now("already");
      return { result: "published", taskId: "paper-1" };
    });
    await ask();
    expect(words(box().querySelector("h2"))).toBe("Publish “Example paper”?");
    expect(document.activeElement).toBe(box().querySelector("h2"));
    await send();
    await waitFor(() =>
      expect(notes().filter((note) => note?.startsWith("Published"))).toEqual([
        "Published. Nobody has it yet.",
      ]),
    );
    expect(published()).toEqual([
      [
        "paperPublishing:publish",
        {
          ...{ token: "the-token", sha256: SHA },
          ...{ sampleSha256: "d".repeat(64), wordsSha256: "e".repeat(64) },
          ...{ statementChecked: true, sampleChecked: true },
          password: "my-own-password",
        },
      ],
    ]);
    expect(window.location.search).toBe("?screen=paper&id=paper-1");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(words(document.activeElement)).toBe("Published. Nobody has it yet.");
    expect(document.activeElement?.getAttribute("role")).toBe("status");
  });

  test.each([
    ["given to someone", { holder: run() }],
    ["stopped", { active: false }],
    ["withdrawn", { withdrawnAt: day(8) }],
  ])("the news is over once it is %s", async (_what, fields) => {
    const runs = { runsSigning: "no" } as const;
    server.reads["paperState:document"] = paper(runs);
    answers(() => ({ result: "published", taskId: "paper-1" }));
    const view = await ask();
    await send();
    await waitFor(() => expect(notes()).toHaveLength(1));
    nowIs(view, { "paperState:document": paper({ ...runs, ...fields }) });
    expect(notes().join()).not.toContain("Nobody has it yet");
  });

  test("somebody who can't give it reads who can", async () => {
    server.reads["paperState:document"] = paper({
      runsSigning: "no",
      mayGive: false,
    });
    answers(() => ({ result: "published", taskId: "paper-1" }));
    await ask();
    await send();
    await waitFor(() =>
      expect(notes()).toEqual([
        "Published. Nobody has it yet.Only the accounts that run signing can give it to someone.",
      ]),
    );
    expect(main()).not.toContain("Who has it");
    // It is news once.
    server.reads["paperLook:loaded"] = [];
    server.reads["paperState:list"] = [row()];
    await enter(link("Documents for signing"));
    await enter(link(/^Example paper/));
    expect(notes()).toEqual([]);
    expect(main()).toContain("Who has it");
  });

  test("a password that isn't taken is asked for again, and nothing else is lost", async () => {
    await ask();
    await send("");
    expect(words(box())).toContain("Type your password.");
    expect(published()).toEqual([]);
    for (const [answer, text] of [
      [{ result: "wrong" }, "That password is not right. Try again."],
      [
        { result: "limited", retryAt: day(9) },
        "Too many password tries. Try again later.",
      ],
    ] as const) {
      answers(() => answer);
      await send();
      await waitFor(() => expect(words(box())).toContain(text));
      expect(field().value).toBe("");
      expect(document.activeElement).toBe(field());
    }
    await userEvent.type(field(), "m");
    expect(words(box())).not.toContain("Too many");
    await enter(within(box()).getByRole("button", { name: "Go back" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(words(document.activeElement)).toBe("Publish");
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
  });

  test("while it runs, it can't be sent twice or left", async () => {
    let done: (answer: unknown) => void = () => {};
    await ask();
    answers(() => new Promise((resolve) => (done = resolve)));
    await send();
    const busy = within(box()).getByRole("button", { name: "Publishing…" });
    await enter(busy);
    await enter(within(box()).getByRole("button", { name: "Go back" }));
    await userEvent.keyboard("{Escape}");
    expect(box()).toBeTruthy();
    expect(published()).toHaveLength(1);
    await act(async () => done({ result: "wrong" }));
    expect(words(box())).toContain("That password is not right.");
  });

  test.each([
    [
      "changed",
      "Not publishedSomething changed after you looked. Read the statement, open both files again, then tick both boxes again.",
    ],
    [
      "lookAgain",
      "Not publishedYou opened the files more than 30 minutes ago. Open both again, then tick both boxes again.",
    ],
  ])(
    "%s: both files are fetched again and nothing counts as looked at",
    async (result, text) => {
      await ask();
      answers(() => ({ result }));
      await send();
      await waitFor(() => expect(alerts()).toEqual([text]));
      await screen.findAllByText("Not opened yet");
      expect(screen.queryAllByRole("checkbox", { checked: true })).toEqual([]);
      expect(words(document.activeElement)).toBe("Look at both files");
      expect(
        server.runs.filter(([name]) => name === "paperLook:check"),
      ).toEqual([looked, looked]);
    },
  );

  test("no answer: it says so and leads to the list, also when it was published", async () => {
    server.reads["paperState:list"] = [];
    await ask();
    answers(() => {
      server.reads["paperLook:loaded"] = [];
      now("already");
      throw new Error("lost");
    });
    await send();
    const text =
      "We didn't get an answer.We can't tell if it was published. Look at the list before you try again.";
    await waitFor(() => expect(alerts()).toEqual([text]));
    expect(document.activeElement?.contains(screen.getByRole("alert"))).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(main()).not.toContain("Not published yet");
    await press(/^Look at the list/);
    expect(heading()).toBe("Documents for signing");
  });

  test.each([
    ["a wrong password", () => ({ result: "wrong" })],
    ["a refusal", () => ({ result: "changed" })],
    [
      "a refusal in the server's words",
      () => {
        throw new ConvexError("Try again in 15 minutes.");
      },
    ],
  ])(
    "after %s the page still sees that the document is gone",
    async (_what, answer) => {
      const view = await ask();
      answers(answer);
      await send();
      await waitFor(() => expect(screen.queryByText("Publishing…")).toBeNull());
      expect(heading()).toBe("Example paper");
      nowIs(view, { "paperLook:loaded": [] });
      expect(heading()).toBe("This document can't be shown");
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  test("a refusal in the server's words is shown, and it can be tried again", async () => {
    const text =
      "You have tried to publish too many times. Try again in 15 minutes.";
    await ask();
    answers(() => {
      throw new ConvexError(text);
    });
    await send();
    await waitFor(() => expect(alerts()).toEqual([text]));
    expect(words(document.activeElement)).toBe("Publish");
  });

  test.each([
    [
      WRONG_FILE,
      "This isn't the file that was loadedIt can't be opened or published. Tell whoever looks after the site. Don't delete anything.",
    ],
    [
      NO_SAMPLE,
      "We can't make the sample of this documentIt can't be opened or published. Tell whoever looks after the site. The site can't use this PDF. Print the document to PDF, then choose the new file.",
    ],
  ])(
    "%s: trying again can't help, so nothing leads to it",
    async (refusal, text) => {
      await ask();
      answers(() => {
        throw new ConvexError(refusal);
      });
      await send();
      await waitFor(() => expect(alerts()).toEqual([text]));
      expect(words(document.activeElement)).toBe("Look at both files");
      expect(within(screen.getByRole("main")).queryAllByRole("button")).toEqual(
        [],
      );
      expect(
        server.runs.filter(([name]) => name === "paperLook:check"),
      ).toEqual([looked]);
    },
  );

  describe("when they go back while it is on its way", () => {
    const leave = async (answer: () => unknown) => {
      let done = () => {};
      server.reads["paperState:list"] = [];
      waiting(draft());
      await enter(link("Documents for signing"));
      await enter(link(/^Example paper/));
      await lookAndTick();
      await press(/^Publish$/);
      answers(async () => {
        await new Promise<void>((resolve) => {
          done = resolve;
        });
        return answer();
      });
      await send();
      await goBack();
      expect(heading()).toBe("Documents for signing");
      await act(async () => done());
    };

    test.each([
      [
        "no answer comes",
        () => {
          throw new Error("lost");
        },
      ],
      ["it is refused", () => ({ result: "changed" })],
    ])("a notice says to check if %s", async (_what, answer) => {
      await leave(answer);
      expect(words(await screen.findByRole("alertdialog"))).toContain(
        "“Publish” may not have gone through. Open it again to check.",
      );
      await enter(screen.getByRole("button", { name: "OK" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(heading()).toBe("Documents for signing");
    });

    test("they stay where they went once it is published", async () => {
      await leave(() => ({ result: "published", taskId: "paper-1" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(heading()).toBe("Documents for signing");
    });
  });

  test.each([
    ["it is published", () => ({ result: "published", taskId: "paper-1" })],
    [
      "no answer comes",
      () => {
        throw new Error("lost");
      },
    ],
  ])(
    "their session ends while it is on its way, and then %s: the next person sees nothing of it",
    async (_what, answer) => {
      let done = () => {};
      const view = await ask();
      answers(async () => {
        await new Promise<void>((resolve) => {
          done = resolve;
        });
        return answer();
      });
      await send();
      nowIs(view, { "people:me": null });
      const signIn = await screen.findByRole("heading", { name: "Shop admin" });
      const address = window.location.href;
      await act(async () => done());
      expect(window.location.href).toBe(address);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(signIn).toBeVisible();
    },
  );

  const CANNOT = [
    [
      "already",
      "This document is published alreadyIt can't be published again. You can still look at both files.",
    ],
    [
      "draftWording",
      "Nothing can be published yetThe words about signing online are still a draft. Tell whoever looks after the site. You can still look at both files.",
    ],
  ] as const;
  test.each(CANNOT)(
    "%s: says why, before and after the password",
    async (state, text) => {
      now(state);
      waiting(draft());
      await button(/^Open the document/);
      expect(server.asked).toContainEqual([
        "paperPublishing:canPublish",
        { token: "the-token", sha256: SHA },
      ]);
      expect(notes()).toEqual([text]);
      expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
      cleanup();
      now("open");
      await ask();
      answers(() => ({ result: state }));
      await send();
      await waitFor(() => expect(notes()).toEqual([text]));
      expect(words(document.activeElement)).toBe(text);
    },
  );

  test("a refusal it has no words for is said, and the ticks stay", async () => {
    await ask();
    answers(() => ({ result: "unheardOf" }));
    await send();
    await waitFor(() => expect(alerts()).toEqual(["Not published."]));
    expect(notes()).toEqual([]);
    await button(/^Publish$/);
    for (const box of screen.getAllByRole("checkbox")) {
      expect((box as HTMLInputElement).checked).toBe(true);
    }
  });

  test("the question goes away when somebody else publishes it meanwhile", async () => {
    const view = await ask();
    nowIs(view, {
      "paperPublishing:canPublish": { state: "already" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(notes().join()).toContain("This document is published already");
    expect(published()).toEqual([]);
  });

  test("while it isn't known yet, it says so and there is nothing to press", async () => {
    server.reads["paperPublishing:canPublish"] = undefined;
    waiting(draft());
    await button(/^Open the document/);
    expect(main()).toContain("Checking if this can be published…");
    expect(screen.queryByRole("button", { name: /^Publish/ })).toBeNull();
  });

  test("when it can't be known, nothing can be published until it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads["paperPublishing:canPublish"] = new Error("offline");
    waiting(draft());
    await button(/^Open the document/);
    expect(alerts()).toEqual([
      "Nothing can be published until this page knows.",
    ]);
    now("open");
    await press(/^Look again/);
    await button(/^Publish$/);
  });
});
