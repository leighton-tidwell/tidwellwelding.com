import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useCallback } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  EditResource,
  NewResource,
  ResourceList,
  ResourcePage,
} from "./resources";

const h = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  sent: [] as { name: string; args: Record<string, unknown> }[],
  failure: null as Error | null,
  pass: "p1",
  passes: 0,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => h.answers[getFunctionName(fn)],
  useMutation: (fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    // The same function on every render, as Convex gives.
    return useCallback(
      async (args: Record<string, unknown>) => {
        if (name === "resources:openFiles") {
          h.passes++;
          return { site: "https://files.test", pass: h.pass };
        }
        if (name === "resources:uploadUrl") return "https://upload.test";
        h.sent.push({ name, args });
        if (h.failure) throw h.failure;
        return "new1";
      },
      [name],
    );
  },
}));

/** The browser's upload, which answers in the way `status` says, or not at all
 * when it is null. */
const uploads = {
  status: 200 as number | null,
  sent: [] as string[],
  aborted: 0,
};
class FakeUpload {
  upload = { onprogress: null };
  status = 0;
  response: unknown = null;
  type = "";
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  open() {}
  abort() {
    uploads.aborted++;
    this.onabort();
  }
  setRequestHeader(_: string, value: string) {
    this.type = value;
  }
  send() {
    uploads.sent.push(this.type);
    if (uploads.status === null) return;
    this.status = uploads.status;
    this.response = { storageId: `file${uploads.sent.length}` };
    queueMicrotask(uploads.status ? this.onload : this.onerror);
  }
}

const row = (name: string, topic = "Time clock") => ({
  id: name as Id<"resources">,
  kind: "link",
  name,
  description: "",
  topic,
  url: "https://www.example.com/a",
  seconds: null,
  hasCover: false,
  sharedWith: null,
});

const guide = {
  ...row("How do I clock in?"),
  id: "r1" as Id<"resources">,
  kind: "video",
  url: null,
  credit: "",
  hasCaptions: true,
  files: "f1",
  manage: {
    sharedWith: { roles: ["Employees"], people: [] },
    roles: ["employee"],
    people: [
      { id: "lee", name: "Lee Park", role: "employee", deactivated: true },
      { id: "ana", name: "Ana Ruiz", role: "hr", deactivated: false },
    ],
    updatedAt: 7,
  },
};

beforeEach(() => {
  h.sent = [];
  h.failure = null;
  h.pass = "p1";
  h.passes = 0;
  h.answers = {
    "resources:people": [
      { id: "sam", name: "Sam Rivera", role: "employee" },
      { id: "kit", name: "Kit Vale", role: "manager" },
    ],
    "resources:get": guide,
  };
  uploads.status = 200;
  uploads.sent = [];
  uploads.aborted = 0;
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the list", () => {
  const show = (rows: unknown[], canManage = false) => {
    h.answers["resources:list"] = { canManage, rows };
    render(<ResourceList token="t" onOpen={() => {}} onAdd={() => {}} />);
  };

  test("search finds by any words in the name or topic, and can be cleared", async () => {
    const user = userEvent.setup();
    show([
      ...["One", "Two", "Three", "Four", "Five"].map((n) => row(n)),
      row("How do I void an invoice?", "Billing"),
    ]);
    const search = screen.getByLabelText("What do you need to do?");
    await user.type(search, "billing VOID");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByText("1 resource found")).toBeInTheDocument();
    await user.type(search, "zz");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveFocus();
    expect(screen.getAllByRole("link")).toHaveLength(6);
  });

  test("someone who sees one resource gets no search, no topic and no way to add", () => {
    show([row("How do I clock in?")]);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("Time clock")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("a cover that did not load is tried again at its next address", async () => {
    show([{ ...row("How do I clock in?"), hasCover: true }]);
    const cover = () => document.querySelector("img");
    await vi.waitFor(() => expect(cover()?.src).toContain("pass=p1"));
    fireEvent.error(cover()!);
    expect(cover()).toBeNull();
    h.pass = "p2";
    fireEvent(document, new Event("visibilitychange"));
    await vi.waitFor(() => expect(cover()?.src).toContain("pass=p2"));
  });

  test("an open page renews its pass every 20 minutes, and a closed one stops", async () => {
    vi.useFakeTimers();
    show([row("How do I clock in?")]);
    expect(h.passes).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(20 * 60_000));
    expect(h.passes).toBe(2);
    cleanup();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.passes).toBe(2);
  });
});

describe("adding", () => {
  const mp4 = () => new File(["x"], "weld.mp4", { type: "video/mp4" });
  /** Everything a video needs, but not yet sent. */
  const fillVideo = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText(/^Name/), "How do I weld?");
    await user.selectOptions(screen.getByLabelText(/^Topic/), "Other");
    await user.upload(screen.getByLabelText(/^Video file/), mp4());
  };
  const start = async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onSaved = vi.fn();
    render(<NewResource token="t" onBack={() => {}} onSaved={onSaved} />);
    return { user, onSaved, add: screen.getByRole("button", { name: /^Add/ }) };
  };

  test("nothing is sent until the name, topic and file are there", async () => {
    const { user, add } = await start();
    await user.click(add);
    expect(h.sent).toEqual([]);
    expect(screen.getByLabelText(/^Name/)).toHaveFocus();
    expect(screen.getByLabelText(/^Video file/)).toHaveAccessibleDescription(
      "Choose an MP4 video.",
    );
  });

  test("a wrong file is refused, and the form is not sent without it", async () => {
    const { user, add } = await start();
    await fillVideo(user);
    const captions = screen.getByLabelText(/^Captions file/);
    await user.upload(captions, new File(["x"], "a.txt"));
    await user.click(add);
    expect(captions).toHaveFocus();
    expect(captions).toHaveAccessibleDescription(
      "Not uploaded. Choose a captions file that ends in .vtt.",
    );
    expect(uploads.sent).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  test("every box is locked while files are on their way, and Cancel opens them", async () => {
    const { user, add } = await start();
    await fillVideo(user);
    uploads.status = null;
    await user.type(screen.getByLabelText(/^Name/), "{Enter}");
    const cancel = await screen.findByRole("button", { name: "Cancel upload" });
    const boxes = [
      ...document.querySelectorAll(
        ".adm-resource-form :is(input, select, textarea)",
      ),
    ];
    expect(boxes.length).toBeGreaterThan(8);
    for (const box of boxes) expect(box).toBeDisabled();
    // Enter was pressed in a box, which can't keep the focus.
    expect(add).toHaveFocus();

    await user.click(cancel);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Upload cancelled. Nothing was saved.",
    );
    for (const box of boxes) expect(box).toBeEnabled();
    expect(h.sent).toEqual([]);
  });

  test("leaving the form stops its upload", async () => {
    const { user, add } = await start();
    await fillVideo(user);
    uploads.status = null;
    await user.click(add);
    await screen.findByRole("button", { name: "Cancel upload" });
    expect(uploads.aborted).toBe(0);
    cleanup();
    expect(uploads.aborted).toBe(1);
  });

  test("a video that did not arrive says that a big one needs a fast connection", async () => {
    const { user, add } = await start();
    expect(screen.getByLabelText(/^Video file/)).toHaveAccessibleDescription(
      /needs a fast connection or a smaller file/,
    );
    await fillVideo(user);
    uploads.status = 0;
    await user.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A big video needs a fast connection or a smaller file.",
    );
  });

  test("a cover still being read when the form is sent goes with it", async () => {
    let read = (_: unknown) => {};
    vi.stubGlobal(
      "createImageBitmap",
      () =>
        new Promise((done) => {
          read = done;
        }),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(new Blob(["jpg"])),
    );
    // jsdom loads no video, so its length is never known.
    vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(
      function (this: HTMLMediaElement) {
        this.onerror?.("");
      },
    );
    const { user, onSaved, add } = await start();
    await fillVideo(user);
    await user.upload(
      screen.getByLabelText(/^Cover picture/),
      new File(["x"], "a.png", { type: "image/png" }),
    );
    await user.click(add);
    expect(screen.getByLabelText(/^Name/)).toBeDisabled();
    expect(uploads.sent).toEqual([]);
    await act(async () => read({ width: 100, height: 50 }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(uploads.sent).toEqual(["video/mp4", "image/jpeg"]);
    expect(h.sent[0]?.args).toMatchObject({ file: "file1", cover: "file2" });
  });

  test("a dropped connection keeps the form, and a retry sends no file twice", async () => {
    const { user, onSaved, add } = await start();
    await user.selectOptions(screen.getByLabelText(/^Type/), "PDF");
    await user.type(screen.getByLabelText(/^Name/), "How do I read a print?");
    await user.selectOptions(screen.getByLabelText(/^Topic/), "Other");
    await user.upload(
      screen.getByLabelText(/^PDF file/),
      new File(["x"], "print.pdf", { type: "application/pdf" }),
    );
    uploads.status = 0;
    await user.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not uploaded. The connection dropped.",
    );
    expect(h.sent).toEqual([]);

    uploads.status = 200;
    h.failure = new ConvexError("Not saved. Pick another name.");
    // The same spot twice within a second is taken for a double click.
    await new Promise((done) => setTimeout(done, 1100));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Pick another name/)).toBeInTheDocument();
    h.failure = null;
    await new Promise((done) => setTimeout(done, 1100));
    await user.click(screen.getByRole("button", { name: "Add resource" }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith("new1"));
    expect(uploads.sent).toEqual(["application/pdf", "application/pdf"]);
    expect(h.sent.at(-1)?.args).toMatchObject({ kind: "pdf", file: "file2" });
  });

  test("the summary says who will see it, and a role covers its people", async () => {
    const { user } = await start();
    const summary = () =>
      screen.getByText(/, plus anyone|^Only people/).textContent;
    expect(summary()).toBe(
      "Only people who can manage resources can see this.",
    );
    await user.click(screen.getByLabelText(/^Sam Rivera/));
    expect(summary()).toBe(
      "Sam Rivera can see this, plus anyone who can manage resources.",
    );
    await user.click(screen.getByLabelText("Managers"));
    expect(summary()).toMatch(/^All managers and Sam Rivera can see this/);
    const kit = screen.getByLabelText("Kit Vale Already included: Managers");
    expect(kit).toBeChecked();
    expect(kit).toBeDisabled();
  });
});

const edit = () => {
  const user = userEvent.setup({ applyAccept: false });
  render(
    <EditResource token="t" id="r1" onBack={() => {}} onOpen={() => {}} />,
  );
  return user;
};

test("an edit sends the version it began from, and leaves the files it does not show", async () => {
  const user = edit();
  await user.click(screen.getByLabelText("Remove the captions"));
  await user.click(screen.getByLabelText(/^Kit Vale/));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const { args } = h.sent[0]!;
  expect(args).toMatchObject({
    seen: 7,
    captions: null,
    roles: ["employee"],
    people: ["kit", "lee", "ana"],
  });
  expect(args.file).toBeUndefined();
  expect(args.cover).toBeUndefined();
});

test("people who are no longer offered show with the reason, and can be taken off", async () => {
  const user = edit();
  const lee = screen.getByLabelText("Lee Park Deactivated");
  expect(lee).toBeChecked();
  expect(
    screen.getByLabelText("Ana Ruiz Already sees every resource"),
  ).toBeChecked();
  expect(
    screen.getByText(/^All employees, Lee Park, and Ana Ruiz can see this/),
  ).toBeInTheDocument();
  await user.click(lee);
  expect(
    screen.getByText(/^All employees and Ana Ruiz can see this/),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(h.sent[0]?.args.people).toEqual(["ana"]);
});

test("a replacement that was refused is not passed over when the rest is saved", async () => {
  const user = edit();
  const file = screen.getByLabelText(/^Replace the video/);
  await user.upload(file, new File(["x"], "a.mov", { type: "video/mov" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(file).toHaveFocus();
  expect(file).toHaveAccessibleDescription(
    "Not uploaded. Choose an MP4 video.",
  );
  expect(h.sent).toEqual([]);
});

describe("one resource", () => {
  const show = () => {
    const onDeleted = vi.fn();
    render(
      <ResourcePage
        token="t"
        id="r1"
        onBack={() => {}}
        onEdit={() => {}}
        onDeleted={onDeleted}
      />,
    );
    return onDeleted;
  };

  test("someone who only watches gets no edit, delete or list of who sees it", () => {
    h.answers["resources:get"] = { ...guide, manage: null };
    show();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Who can see it")).toBeNull();
  });

  test("it is deleted only when its name is typed", async () => {
    const user = userEvent.setup();
    const onDeleted = show();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = within(screen.getByRole("dialog"));
    const box = dialog.getByRole("textbox");
    await user.type(box, "How do I clock{Enter}");
    await user.click(dialog.getByRole("button", { name: /permanently/ }));
    expect(h.sent).toEqual([]);
    await user.type(box, " in?{Enter}");
    await vi.waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith("How do I clock in?"),
    );
    expect(h.sent.map((s) => s.name)).toEqual(["resources:remove"]);
  });
});
