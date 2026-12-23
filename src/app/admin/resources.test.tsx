import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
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
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => h.answers[getFunctionName(fn)],
  useMutation: (fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    return async (args: Record<string, unknown>) => {
      if (name === "resources:openFiles") {
        return { site: "https://files.test", pass: "p1" };
      }
      if (name === "resources:uploadUrl") return "https://upload.test";
      h.sent.push({ name, args });
      if (h.failure) throw h.failure;
      return "new1";
    };
  },
}));

/** The browser's upload, which answers in the way `status` says. */
const uploads = { status: 200, sent: [] as string[] };
class FakeUpload {
  upload = { onprogress: null };
  status = 0;
  response: unknown = null;
  type = "";
  onload = () => {};
  onerror = () => {};
  open() {}
  abort() {}
  setRequestHeader(_: string, value: string) {
    this.type = value;
  }
  send() {
    uploads.sent.push(this.type);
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
    people: ["left"],
    updatedAt: 7,
  },
};

beforeEach(() => {
  h.sent = [];
  h.failure = null;
  h.answers = {
    "resources:people": [
      { id: "sam", name: "Sam Rivera", role: "employee" },
      { id: "kit", name: "Kit Vale", role: "manager" },
    ],
    "resources:get": guide,
  };
  uploads.status = 200;
  uploads.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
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
});

describe("adding", () => {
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

  test("a wrong file is refused before it is sent", async () => {
    const { user } = await start();
    const file = screen.getByLabelText(/^Video file/);
    await user.upload(file, new File(["x"], "a.mov", { type: "video/mov" }));
    expect(file).toHaveAccessibleDescription(
      "Not uploaded. Choose an MP4 video.",
    );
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
      screen.getByText(/plus owners|^Only owners/).textContent;
    expect(summary()).toBe("Only owners, developers and HR can see this.");
    await user.click(screen.getByLabelText(/^Sam Rivera/));
    expect(summary()).toBe(
      "Sam Rivera can see this, plus owners, developers and HR.",
    );
    await user.click(screen.getByLabelText("Managers"));
    expect(summary()).toMatch(/^All managers and Sam Rivera can see this/);
    const kit = screen.getByLabelText("Kit Vale Already included: Managers");
    expect(kit).toBeChecked();
    expect(kit).toBeDisabled();
  });
});

test("an edit sends the version it began from, and leaves files and people it does not show", async () => {
  const user = userEvent.setup();
  render(
    <EditResource token="t" id="r1" onBack={() => {}} onOpen={() => {}} />,
  );
  await user.click(screen.getByLabelText("Remove the captions"));
  await user.click(screen.getByLabelText(/^Kit Vale/));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  const { args } = h.sent[0]!;
  expect(args).toMatchObject({
    seen: 7,
    captions: null,
    roles: ["employee"],
    people: ["kit", "left"],
  });
  expect(args.file).toBeUndefined();
  expect(args.cover).toBeUndefined();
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
