import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useFailureInView } from "./focus";

/** A page whose box for the reason stays when the reason goes. */
function Page({ failure }: { failure: string }) {
  const box = useFailureInView<HTMLDivElement>(failure);
  return (
    <>
      <a href="#list">List</a>
      <div ref={box} data-testid="box">
        {failure}
      </div>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("a link that a reason scrolled off the screen gets its focus back once that is gone", async () => {
  let top = 10;
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
    top = -100;
  });
  vi.spyOn(
    HTMLAnchorElement.prototype,
    "getBoundingClientRect",
  ).mockImplementation(() => new DOMRect(0, top, 100, 50));
  const { rerender } = render(<Page failure="" />);
  const link = screen.getByRole("link", { name: "List" });
  link.focus();
  rerender(<Page failure="It wasn't saved." />);
  await waitFor(() => expect(screen.getByTestId("box")).toHaveFocus());
  rerender(<Page failure="" />);
  expect(link).toHaveFocus();
});
