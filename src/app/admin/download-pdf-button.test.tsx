import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import DownloadPdfButton from "./download-pdf-button";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PDF = new ArrayBuffer(8);

beforeEach(() => {
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => "blob:generated-url"),
    revokeObjectURL: vi.fn(),
  });
});

/** A generate call that resolves only when we let it, so the in-flight state
 * can be observed rather than raced. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("DownloadPdfButton — preventing repeat clicks", () => {
  test("a second and third click while generating do not start more work", async () => {
    const gate = deferred<ArrayBuffer>();
    const generate = vi.fn(() => gate.promise);
    const user = userEvent.setup();
    render(<DownloadPdfButton generate={generate} filename="INV-1.pdf" />);

    const button = screen.getByRole("button");
    await user.click(button);
    await user.click(button);
    await user.click(button);

    // The impatient triple-tap must produce exactly one generation.
    expect(generate).toHaveBeenCalledTimes(1);

    gate.resolve(PDF);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  });

  test("the button keeps the focus and says it is busy while the PDF is being built", async () => {
    const gate = deferred<ArrayBuffer>();
    const user = userEvent.setup();
    render(
      <DownloadPdfButton generate={() => gate.promise} filename="INV-1.pdf" />,
    );

    const button = screen.getByRole("button");
    await user.click(button);
    expect(button).toHaveFocus();
    // A browser takes the focus from a disabled button; jsdom does not.
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-busy", "true");

    gate.resolve(PDF);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  });

  test("a fresh download is possible once the first one finishes", async () => {
    const generate = vi.fn(() => Promise.resolve(PDF));
    const user = userEvent.setup();
    render(<DownloadPdfButton generate={generate} filename="INV-1.pdf" />);

    const button = screen.getByRole("button");
    await user.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
    await user.click(button);

    await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  });
});

describe("DownloadPdfButton — when the form still has a problem", () => {
  test("does no work while the check before it says no", async () => {
    const generate = vi.fn(() => Promise.resolve(PDF));
    let ready = false;
    const before = vi.fn(() => ready);
    const user = userEvent.setup();
    render(
      <DownloadPdfButton
        generate={generate}
        filename="INV-1.pdf"
        before={before}
      />,
    );

    const button = screen.getByRole("button");
    await user.click(button);
    expect(before).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    // Still pressable: fixing the date and trying again must work.
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toHaveTextContent("");

    ready = true;
    await user.click(button);
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
  });
});

describe("DownloadPdfButton — telling the owner what is happening", () => {
  test("news about one of several files says which", () => {
    render(
      <DownloadPdfButton
        generate={() => Promise.resolve(PDF)}
        filename="gate.pdf"
        what="gate.pdf"
      />,
    );
    expect(
      screen.getByRole("group", { name: "About the download of gate.pdf" }),
    ).toBeInTheDocument();
  });

  test("a photo is not called a PDF", async () => {
    const gate = deferred<ArrayBuffer>();
    const user = userEvent.setup();
    render(
      <DownloadPdfButton generate={() => gate.promise} filename="a.JPG" />,
    );
    await user.click(screen.getByRole("button"));
    expect(screen.getByRole("status")).toHaveTextContent("Getting the file");
    gate.resolve(PDF);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Your file is ready and downloading",
      ),
    );
  });

  test("shows building copy and a spinner while it works", async () => {
    const gate = deferred<ArrayBuffer>();
    const user = userEvent.setup();
    render(
      <DownloadPdfButton generate={() => gate.promise} filename="INV-1.pdf" />,
    );

    await user.click(screen.getByRole("button"));

    expect(screen.getByRole("button")).toHaveTextContent(/building/i);
    expect(document.querySelector(".admin-spinner")).not.toBeNull();

    gate.resolve(PDF);
    await waitFor(() =>
      expect(screen.getByRole("button")).toHaveTextContent(/download/i),
    );
  });

  test("announces progress politely for screen readers", async () => {
    const gate = deferred<ArrayBuffer>();
    const user = userEvent.setup();
    render(
      <DownloadPdfButton generate={() => gate.promise} filename="INV-1.pdf" />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("");

    await user.click(screen.getByRole("button"));
    expect(status).toHaveTextContent(/building/i);

    gate.resolve(PDF);
    await waitFor(() => expect(status).toHaveTextContent(/ready/i));
  });

  test("the busy state is exposed to assistive tech, not just visually", async () => {
    const gate = deferred<ArrayBuffer>();
    const user = userEvent.setup();
    render(
      <DownloadPdfButton generate={() => gate.promise} filename="INV-1.pdf" />,
    );

    const button = screen.getByRole("button");
    await user.click(button);
    expect(button).toHaveAttribute("aria-busy", "true");

    gate.resolve(PDF);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  });
});

describe("DownloadPdfButton — when generating fails", () => {
  test("surfaces the failure and lets the owner try again", async () => {
    const generate = vi
      .fn()
      .mockRejectedValueOnce(new Error("network died"))
      .mockResolvedValueOnce(PDF);
    const user = userEvent.setup();
    render(<DownloadPdfButton generate={generate} filename="INV-1.pdf" />);

    const button = screen.getByRole("button");
    await user.click(button);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/could not/i),
    );
    // The button must come back, or a transient failure strands him.
    expect(button).toHaveAttribute("aria-busy", "false");

    await user.click(button);
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  });

  test("says why when the save before it was refused", async () => {
    const generate = () =>
      Promise.reject(new ConvexError("That invoice is archived."));
    render(<DownloadPdfButton generate={generate} filename="INV-1.pdf" />);
    await userEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That invoice is archived.",
    );
  });

  test("a failure clears the busy state so the UI is not stuck spinning", async () => {
    const generate = vi.fn().mockRejectedValue(new Error("nope"));
    const user = userEvent.setup();
    render(<DownloadPdfButton generate={generate} filename="INV-1.pdf" />);

    const button = screen.getByRole("button");
    await user.click(button);

    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
    expect(document.querySelector(".admin-spinner")).toBeNull();
  });
});

describe("DownloadPdfButton — delivering the file", () => {
  test("triggers a download using the invoice's filename", async () => {
    const clicks: string[] = [];
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === "a") {
        el.click = () => clicks.push((el as HTMLAnchorElement).download);
      }
      return el;
    });

    const user = userEvent.setup();
    render(
      <DownloadPdfButton
        generate={() => Promise.resolve(PDF)}
        filename="TSWS-091426.pdf"
      />,
    );

    await user.click(screen.getByRole("button"));

    await waitFor(() => expect(clicks).toEqual(["TSWS-091426.pdf"]));
    vi.restoreAllMocks();
  });
});
