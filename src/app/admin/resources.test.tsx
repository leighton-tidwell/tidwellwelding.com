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
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import { configOf, type Filters } from "./list-filters";
import { sendFile } from "./resource-files";
import {
  EditResource,
  NewResource,
  ResourceList,
  ResourcePage,
} from "./resources";
import { leaveSafely } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  sent: [] as { name: string; args: Record<string, unknown> }[],
  failure: null as Error | null,
  /** What each upload is, in the order they were begun. */
  started: [] as string[],
  /** Saves that never answer. */
  hold: false,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => h.answers[getFunctionName(fn)],
  useMutation: (fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    // The same function on every render, as Convex gives.
    return useCallback(
      async (args: Record<string, unknown>) => {
        if (name === "resources:startUpload") {
          h.started.push(String(args.what));
          return `file${h.started.length}`;
        }
        h.sent.push({ name, args });
        if (h.hold) return new Promise(() => {});
        if (h.failure) throw h.failure;
        return "new1";
      },
      [name],
    );
  },
}));

/** The site's server, which answers an upload in the way `status` says, or not
 * at all when it is null. */
const uploads = {
  status: 200 as number | null,
  sent: [] as string[],
  parts: [] as { address: string; size: number; sender: string }[],
  /** The parts that were put together, by what the server called them. */
  joined: [] as string[],
  aborted: 0,
};
class FakeUpload {
  upload = { onprogress: (_: { loaded: number }) => {} };
  status = 0;
  response: unknown = null;
  method = "";
  address = "";
  sender = "";
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  open(method: string, address: string) {
    Object.assign(this, { method, address });
  }
  abort() {
    uploads.aborted++;
    this.onabort();
  }
  setRequestHeader(_: string, value: string) {
    this.sender = value;
  }
  send(body: Blob | string | null) {
    if (this.method === "POST") {
      const id = this.address.split("/").at(-1) ?? "";
      uploads.sent.push(h.started[Number(id.replace("file", "")) - 1] ?? id);
      this.response = { uploadId: "u1" };
    }
    if (body instanceof Blob) {
      const { address, sender } = this;
      uploads.parts.push({ address, size: body.size, sender });
      this.upload.onprogress({ loaded: body.size });
      this.response = { etag: `e${uploads.parts.length}` };
    }
    if (typeof body === "string") uploads.joined = JSON.parse(body).etags;
    if (uploads.status === null) return;
    this.status = uploads.status;
    queueMicrotask(uploads.status ? this.onload : this.onerror);
  }
}

/** How often the page asked the server to let this browser open files. */
const renewed = vi.fn(async (_address: string, _init: RequestInit) =>
  Response.json({ tab: "t1" }),
);

const row = (name: string, topic = "Time clock") => ({
  id: name as Id<"resources">,
  kind: "link",
  name,
  description: "",
  topic,
  url: "https://www.example.com/a",
  seconds: null,
  hasCover: false,
  files: "f1",
  sharedWith: null as { roles: string[]; people: string[] } | null,
});

const guide = {
  ...row("How do I clock in?"),
  id: "r1" as Id<"resources">,
  kind: "video",
  url: null,
  credit: "",
  hasCaptions: true,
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
  h.started = [];
  h.hold = false;
  h.answers = {
    "resources:people": [
      { id: "sam", name: "Sam Rivera", role: "employee" },
      { id: "kit", name: "Kit Vale", role: "manager" },
    ],
    "resources:get": guide,
  };
  uploads.status = 200;
  uploads.sent = [];
  uploads.parts = [];
  uploads.aborted = 0;
  renewed.mockClear();
  vi.stubGlobal("fetch", renewed);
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

const BACK = {
  label: "Resources",
  to: { name: "resources" },
  onOpen: () => {},
} as const;

/** Keeps the search, as the address does. */
function Searched({ from }: { from: string }) {
  const [filters, onFilters] = useState<Filters>({ q: from });
  return (
    <ResourceList
      token="t"
      config={configOf("resources")}
      filters={filters}
      onFilters={onFilters}
      onOpen={() => {}}
      onAdd={() => {}}
    />
  );
}

describe("the list", () => {
  const show = (rows: unknown[], canManage = false, from = "") => {
    h.answers["resources:list"] = { canManage, rows };
    render(<Searched from={from} />);
  };

  test("search passes over accents and the kind of apostrophe", async () => {
    const user = userEvent.setup();
    show(
      [row("Fix someone’s résumé"), row("Clock in")],
      false,
      "someone's resume",
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
    // A search that came with the address can be changed, even in a short list.
    await user.clear(screen.getByLabelText("Search resources"));
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  test("a row names two people it is shared with and counts the rest", () => {
    show(
      [
        {
          ...row("One"),
          sharedWith: { roles: ["Managers"], people: ["Ana", "Kit", "Lee"] },
        },
        { ...row("Two"), sharedWith: { roles: [], people: [] } },
      ],
      true,
    );
    expect(
      screen.getByText("Shared with: Managers, Ana, Kit and 1 more"),
    ).toBeInTheDocument();
    expect(screen.getByText("Not shared yet")).toBeInTheDocument();
  });

  test("search finds by any words in the name or topic, and can be cleared", async () => {
    const user = userEvent.setup();
    show([
      ...["One", "Two", "Three", "Four", "Five"].map((n) => row(n)),
      row("How do I void an invoice?", "Billing"),
    ]);
    const search = screen.getByLabelText("Search resources");
    await user.type(search, "billing VOID");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByText("1 of 6 resources")).toBeInTheDocument();
    await user.type(search, "zz");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveFocus();
    expect(screen.getAllByRole("link")).toHaveLength(6);
  });

  test("someone who sees one resource gets no topic heading and no way to add", () => {
    show([row("How do I clock in?")]);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Time clock" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
  });

  test("a cover that did not load is tried again when the page renews", async () => {
    show([{ ...row("How do I clock in?"), hasCover: true }]);
    const cover = () => document.querySelector("img");
    await vi.waitFor(() => expect(cover()).not.toBeNull());
    fireEvent.error(cover()!);
    expect(cover()).toBeNull();
    fireEvent(document, new Event("visibilitychange"));
    await vi.waitFor(() => expect(cover()).not.toBeNull());
  });

  test("one failed renewal leaves a cover that has loaded", async () => {
    show([{ ...row("How do I clock in?"), hasCover: true }]);
    const cover = () => document.querySelector("img");
    await vi.waitFor(() => expect(cover()).not.toBeNull());
    renewed.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(renewed).toHaveBeenCalledTimes(2);
    expect(cover()).not.toBeNull();
  });

  test("a cover that did not load makes way for the one that replaces it", async () => {
    const guide = { ...row("How do I clock in?"), hasCover: true };
    const screenOf = (files: string) => {
      h.answers["resources:list"] = {
        canManage: false,
        rows: [{ ...guide, files }],
      };
      return <Searched from="" />;
    };
    const { rerender } = render(screenOf("old"));
    const cover = () => document.querySelector("img");
    await vi.waitFor(() => expect(cover()).not.toBeNull());
    fireEvent.error(cover()!);
    expect(cover()).toBeNull();
    rerender(screenOf("new"));
    expect(cover()?.getAttribute("src")).toBe(
      "/admin/resources/How do I clock in?/cover?v=new&tab=t1",
    );
  });

  test("an open page renews every 5 minutes, and a closed one stops", async () => {
    vi.useFakeTimers();
    show([row("How do I clock in?")]);
    expect(renewed.mock.calls).toEqual([
      [
        "/admin/resources/session",
        { method: "POST", headers: { Authorization: "Bearer t" } },
      ],
    ]);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(renewed).toHaveBeenCalledTimes(2);
    cleanup();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(renewed).toHaveBeenCalledTimes(2);
  });
});

test("a big file goes in parts, in order, and is put together from them", async () => {
  const told: number[] = [];
  h.started = ["video"];
  await sendFile(
    "file1" as Id<"looseFiles">,
    new Blob([new Uint8Array(20_000_000)]),
    {
      token: "t",
      signal: new AbortController().signal,
      onSent: (bytes) => told.push(bytes),
    },
  );
  const address = "/admin/resources/upload/file1?uploadId=u1&part=";
  const sender = "Bearer t";
  expect(uploads.parts).toEqual([
    { address: `${address}1`, size: 8_388_608, sender },
    { address: `${address}2`, size: 8_388_608, sender },
    { address: `${address}3`, size: 3_222_784, sender },
  ]);
  expect(uploads.joined).toEqual(["e1", "e2", "e3"]);
  expect(told).toEqual([8_388_608, 16_777_216, 20_000_000]);
  expect(renewed).not.toHaveBeenCalled();
});

test("an upload that is cancelled leaves nothing in the bucket", async () => {
  h.started = ["video"];
  const stop = new AbortController();
  await expect(
    sendFile(
      "file1" as Id<"looseFiles">,
      new Blob([new Uint8Array(20_000_000)]),
      { token: "t", signal: stop.signal, onSent: () => stop.abort() },
    ),
  ).rejects.toThrow("Upload cancelled");
  expect(uploads.parts).toHaveLength(1);
  expect(renewed.mock.calls).toEqual([
    [
      "/admin/resources/upload/file1?uploadId=u1",
      {
        method: "DELETE",
        headers: { Authorization: "Bearer t" },
        keepalive: true,
      },
    ],
  ]);
});

test("closing the page gives up the upload that is on its way", async () => {
  const page = new AbortController();
  const sending = sendFile("file1" as Id<"looseFiles">, new Blob(["x"]), {
    token: "t",
    signal: page.signal,
    onSent: () => {
      // The site never answers this part.
      uploads.status = null;
      window.dispatchEvent(new Event("pagehide"));
    },
  });
  await vi.waitFor(() =>
    expect(renewed.mock.calls).toEqual([
      [
        "/admin/resources/upload/file1?uploadId=u1",
        {
          method: "DELETE",
          headers: { Authorization: "Bearer t" },
          keepalive: true,
        },
      ],
    ]),
  );
  page.abort();
  await expect(sending).rejects.toThrow("Upload cancelled");
});

test("closing the page after an upload leaves the file alone", async () => {
  await sendFile("file1" as Id<"looseFiles">, new Blob(["x"]), {
    token: "t",
    signal: new AbortController().signal,
    onSent: () => {},
  });
  window.dispatchEvent(new Event("pagehide"));
  expect(renewed).not.toHaveBeenCalled();
});

test("a file the site refuses is not called a dropped connection", async () => {
  uploads.status = 404;
  const sending = sendFile("file1" as Id<"looseFiles">, new Blob(["x"]), {
    token: "t",
    signal: new AbortController().signal,
    onSent: () => {},
  });
  await expect(sending).rejects.toThrow("The site didn't accept the file");
});

describe("adding", () => {
  const mp4 = () => new File(["x"], "weld.mp4", { type: "video/mp4" });
  /** Everything a video needs, but not yet sent. */
  const fillVideo = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText(/^Name/), "How do I weld?");
    await user.selectOptions(screen.getByLabelText(/^Topic/), "Other");
    await user.upload(screen.getByLabelText(/^Video file/), mp4());
  };
  /** jsdom loads no video, and a save waits 5 seconds for one's length. */
  const videoFails = () =>
    vi
      .spyOn(HTMLMediaElement.prototype, "src", "set")
      .mockImplementation(function (this: HTMLMediaElement) {
        this.onerror?.("");
      });
  const start = async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onSaved = vi.fn();
    render(<NewResource token="t" back={BACK} onSaved={onSaved} />);
    return { user, onSaved, add: screen.getByRole("button", { name: /^Add/ }) };
  };

  test("nothing is sent until the name, topic and file are there", async () => {
    const { user, add } = await start();
    await user.click(add);
    expect(h.sent).toEqual([]);
    expect(screen.getByLabelText(/^Name/)).toHaveFocus();
    expect(screen.getByLabelText(/^Video file/)).toHaveAccessibleDescription(
      /^Choose an MP4 video\. /,
    );
  });

  test("a wrong file is refused, and the form is not sent without it", async () => {
    videoFails();
    const { user, onSaved, add } = await start();
    await fillVideo(user);
    const captions = screen.getByLabelText(/^Captions file/);
    await user.upload(captions, new File(["x"], "a.txt"));
    await user.click(add);
    expect(captions).toHaveFocus();
    expect(captions).toHaveAccessibleDescription(
      /^Not uploaded\. Choose a captions file that ends in \.vtt\. Add captions if/,
    );
    expect(uploads.sent).toEqual([]);
    expect(h.sent).toEqual([]);

    await user.click(
      screen.getByRole("button", { name: "Don't use this file" }),
    );
    expect(captions).toHaveFocus();
    expect(captions).toHaveAccessibleDescription(/^Add captions if/);
    await user.type(screen.getByLabelText(/^Name/), "{Enter}");
    await vi.waitFor(() => expect(uploads.sent).toEqual(["video"]));
    // Its save would else end in a later test.
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  test("a file called .vtt that holds no captions is refused", async () => {
    const { user } = await start();
    await fillVideo(user);
    const captions = screen.getByLabelText(/^Captions file/);
    await user.upload(captions, new File(["1\n00:00 --> 00:01"], "a.vtt"));
    await vi.waitFor(() =>
      expect(captions).toHaveAccessibleDescription(
        /^Not uploaded\. That file holds no captions\./,
      ),
    );
    // As after it was moved or deleted.
    const moved = new File(["WEBVTT"], "a.vtt");
    const gone = new DOMException("gone", "NotFoundError");
    moved.slice = () =>
      Object.assign(new Blob(), { text: () => Promise.reject(gone) });
    await user.upload(captions, moved);
    await vi.waitFor(() =>
      expect(captions).toHaveAccessibleDescription(
        /^Not uploaded\. That file can't be read\./,
      ),
    );
    await user.upload(captions, new File(["\uFEFFWEBVTT\n\n"], "a.vtt"));
    await vi.waitFor(() =>
      expect(captions).toHaveAccessibleDescription(/^Add captions if/),
    );
  });

  test("leaving while a file is on its way asks first", async () => {
    const { user, add } = await start();
    render(<Questions />);
    await fillVideo(user);
    uploads.status = null;
    await user.click(add);
    await screen.findByRole("button", { name: "Cancel upload" });
    const leave = vi.fn();
    act(() => leaveSafely(leave));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      /still uploading/,
    );
    expect(leave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Leave anyway" }));
    expect(leave).toHaveBeenCalledTimes(1);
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

  test("the end of an upload is said while the rest is saved", async () => {
    videoFails();
    const { user, add } = await start();
    await fillVideo(user);
    h.hold = true;
    await user.click(add);
    expect(await screen.findByText("Upload finished")).toHaveAttribute(
      "role",
      "status",
    );
    // Its save would else begin in a later test.
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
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
    videoFails();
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
    expect(uploads.sent).toEqual(["video", "cover"]);
    expect(h.sent[0]?.args).toMatchObject({ file: "file1", cover: "file2" });
  });

  /** Pictures that are read when the test says so, in the order picked. */
  const slowPictures = () => {
    const reads: { done: (_: unknown) => void; fail: (_: Error) => void }[] =
      [];
    vi.stubGlobal(
      "createImageBitmap",
      () => new Promise((done, fail) => reads.push({ done, fail })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(new Blob(["jpg"])),
    );
    videoFails();
    return reads;
  };
  const png = (name: string) => new File(["x"], name, { type: "image/png" });

  test("a first cover that fails after the second was read changes nothing", async () => {
    const reads = slowPictures();
    const { user, onSaved, add } = await start();
    await fillVideo(user);
    const cover = screen.getByLabelText(/^Cover picture/);
    await user.upload(cover, png("a.png"));
    await user.upload(cover, png("b.png"));
    await act(async () => reads[1]?.done({ width: 100, height: 50 }));
    await act(async () => reads[0]?.fail(new Error("not a picture")));
    expect(cover).toHaveAccessibleDescription(/^Optional/);
    await user.click(add);
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(uploads.sent).toEqual(["video", "cover"]);
  });

  test("a cover still being read when the type changes is not picked", async () => {
    const reads = slowPictures();
    const { user, onSaved, add } = await start();
    await fillVideo(user);
    await user.upload(screen.getByLabelText(/^Cover picture/), png("a.png"));
    await user.selectOptions(screen.getByLabelText(/^Type/), "PDF");
    await user.selectOptions(screen.getByLabelText(/^Type/), "Video");
    await act(async () => reads[0]?.done({ width: 100, height: 50 }));
    await user.upload(screen.getByLabelText(/^Video file/), mp4());
    await user.click(add);
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(uploads.sent).toEqual(["video"]);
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
    expect(uploads.sent).toEqual(["pdf", "pdf"]);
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
    expect(summary()).toMatch(/Anyone given this role later/);
    await user.click(screen.getByLabelText("Employees"));
    expect(summary()).toMatch(/Anyone given one of these roles later/);
  });
});

const edit = () => {
  const user = userEvent.setup({ applyAccept: false });
  render(<EditResource token="t" id="r1" back={BACK} onOpen={() => {}} />);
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
    screen.getByText(/^All employees and Ana Ruiz can see this/),
  ).toBeInTheDocument();
  await user.click(lee);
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
    /^Not uploaded\. Choose an MP4 video\. /,
  );
  expect(h.sent).toEqual([]);
});

test("a new video says that the old captions stay, until they are taken off", async () => {
  const user = edit();
  await user.upload(
    screen.getByLabelText(/^Replace the video/),
    new File(["x"], "a.mp4", { type: "video/mp4" }),
  );
  expect(
    screen.getByText(/^The new video keeps the old captions\./),
  ).toHaveAttribute("role", "status");
  await user.click(screen.getByLabelText("Remove the captions"));
  expect(screen.queryByText(/^The new video keeps/)).toBeNull();
});

describe("one resource", () => {
  const show = () => {
    const onDeleted = vi.fn();
    render(
      <ResourcePage
        token="t"
        id="r1"
        back={BACK}
        onEdit={() => {}}
        onDeleted={onDeleted}
      />,
    );
    return onDeleted;
  };
  const video = () => document.querySelector("video");
  const track = () => document.querySelector("track");

  test("a replaced file gets a new address, so the old one is not played", async () => {
    show();
    await vi.waitFor(() => expect(video()?.src).toContain("v=f1"));
    cleanup();
    h.answers["resources:get"] = { ...guide, files: "f2" };
    show();
    await vi.waitFor(() => expect(video()?.src).toContain("v=f2"));
  });

  test("one failed renewal leaves a PDF and the focus on it", async () => {
    h.answers["resources:get"] = { ...guide, kind: "pdf" };
    show();
    const open = await screen.findByRole("link", { name: /Open PDF/ });
    open.focus();
    renewed.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(renewed).toHaveBeenCalledTimes(2);
    expect(open).toHaveFocus();
  });

  test("Try again on a video that did not load leaves the focus on the player", async () => {
    const user = userEvent.setup();
    show();
    await vi.waitFor(() => expect(video()).not.toBeNull());
    fireEvent.error(video()!);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(video()).toHaveFocus());
  });

  test("Try again goes on from where the video stopped", async () => {
    const user = userEvent.setup();
    show();
    await vi.waitFor(() => expect(video()).not.toBeNull());
    video()!.currentTime = 42;
    // The second try fails before it knows anything, so it is at 0.
    for (const _ of ["stopped", "failed at once"]) {
      fireEvent.error(video()!);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await vi.waitFor(() => expect(video()).not.toBeNull());
      expect(video()?.currentTime).toBe(0);
    }
    fireEvent.loadedMetadata(video()!);
    expect(video()?.currentTime).toBe(42);
  });

  test("captions that did not load say so until they do", async () => {
    const user = userEvent.setup();
    show();
    await vi.waitFor(() => expect(track()).not.toBeNull());
    fireEvent.error(track()!);
    expect(screen.getByText("Captions didn't load")).toBeInTheDocument();
    const first = track();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(track()).not.toBe(first));
    expect(screen.getByText("Captions didn't load")).toBeInTheDocument();
    fireEvent.load(track()!);
    expect(screen.queryByText("Captions didn't load")).toBeNull();
    expect(video()).toHaveFocus();
  });

  test("someone who only watches gets no edit, delete or list of who sees it", () => {
    h.answers["resources:get"] = { ...guide, manage: null };
    show();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Who can see it")).toBeNull();
  });

  test("it is deleted only when its name is typed", async () => {
    const user = userEvent.setup();
    const onDeleted = show();
    await user.click(screen.getByRole("button", { name: "Delete resource" }));
    const dialog = within(screen.getByRole("dialog"));
    const box = dialog.getByRole("textbox");
    await user.type(box, "How do I clock{Enter}");
    await user.click(dialog.getByRole("button", { name: /permanently/ }));
    expect(h.sent).toEqual([]);
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(/^That doesn't match the name\./);
    await user.type(box, " in?{Enter}");
    await vi.waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith("How do I clock in?"),
    );
    expect(h.sent.map((s) => s.name)).toEqual(["resources:remove"]);
  });
});
