import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ask, dropQuestions, Questions, useAskHere } from "./ask";
import type { Answered } from "./password-form";

const send = vi.fn<(password: string) => Promise<string | Answered>>();
const no = vi.fn();
const box = () => screen.getByRole("dialog");
const field = () =>
  within(box()).getByLabelText<HTMLInputElement>(/Your password/);
const press = (name: string) =>
  userEvent.click(within(box()).getByRole("button", { name }));

function Asking() {
  const askHere = useAskHere();
  const password = { saving: "Doing it…", send };
  const asks = { text: "Do it here?", yes: "Do it", no: "Go back", password };
  const failedAway = (why: string) => `It went wrong: ${why}`;
  return (
    <>
      <button type="button" onClick={() => askHere(asks)}>
        Ask
      </button>
      <button type="button" onClick={() => askHere({ ...asks, failedAway })}>
        Ask in its own words
      </button>
    </>
  );
}

beforeEach(() => {
  send.mockReset();
  no.mockReset();
  render(<Questions />);
  act(() =>
    ask({
      text: "Do the thing?",
      about: <p>What it is about.</p>,
      yes: "Do it",
      no: "Go back",
      onNo: no,
      password: { saving: "Doing it…", send },
    }),
  );
});

afterEach(() => {
  act(dropQuestions);
  cleanup();
});

test("is read before the password is typed, with what it is about", () => {
  expect(
    within(box()).getByRole("heading", { name: "Do the thing?" }),
  ).toHaveFocus();
  expect(box()).toHaveAccessibleDescription("What it is about.");
  expect(field()).toHaveAttribute("autocomplete", "current-password");
});

test("without a password nothing is sent", async () => {
  await press("Do it");
  expect(send).not.toHaveBeenCalled();
  expect(field()).toHaveAccessibleDescription("Type your password.");
  expect(field()).toHaveFocus();
});

test("a password that isn't taken is typed again, in an empty box", async () => {
  send.mockResolvedValue("That password is not right. Try again.");
  await userEvent.type(field(), "wrong one");
  await press("Do it");
  await waitFor(() => expect(field()).toHaveAccessibleDescription(/not right/));
  expect(send).toHaveBeenCalledExactlyOnceWith("wrong one");
  expect(field()).toHaveValue("");
  expect(field()).toHaveFocus();
});

test("stays, busy and without a way out, until there is an answer", async () => {
  let answer = (_: Answered) => {};
  const show = vi.fn();
  send.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await userEvent.type(field(), "right one");
  await press("Do it");
  expect(within(box()).getByRole("button", { name: /Doing it/ })).toBeVisible();
  // Escape.
  act(() => {
    box().dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(no).not.toHaveBeenCalled();
  await act(async () => answer({ show }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(show).toHaveBeenCalledOnce();
  expect(no).not.toHaveBeenCalled();
});

test("sent twice at once, it goes once and still has no way out", async () => {
  send.mockReturnValue(new Promise(() => {}));
  await userEvent.type(field(), "right one");
  const form = field().form as HTMLFormElement;
  await act(async () => {
    form.requestSubmit();
    form.requestSubmit();
  });
  // Escape.
  act(() => {
    box().dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(box()).toBeVisible();
  expect(no).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith("right one");
});

test.each([
  ["it was done", { show: () => {} }],
  ["the password wasn't taken", "That password is not right. Try again."],
])(
  "the next person's question is left alone when the session ended and %s",
  async (_, answer) => {
    act(dropQuestions);
    const asks = { yes: "Do it", no: "Go back" };
    const password = { saving: "Doing it…", send };
    const [yes, nextYes, nextNo] = [vi.fn(), vi.fn(), vi.fn()];
    act(() => ask({ ...asks, text: "Do the first?", password, onYes: yes }));
    let finish = (_: string | Answered) => {};
    send.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.type(field(), "right one");
    await press("Do it");
    act(dropQuestions);
    expect(screen.queryByRole("dialog")).toBeNull();
    const next = { password, onYes: nextYes, onNo: nextNo };
    act(() => ask({ ...asks, ...next, text: "Do the next?" }));
    await act(async () => finish(answer));
    expect(box()).toHaveAccessibleName("Do the next?");
    expect(field()).toHaveValue("");
    expect(field()).toHaveAccessibleDescription("");
    for (const ran of [yes, nextYes, nextNo])
      expect(ran).not.toHaveBeenCalled();
  },
);

describe("when the screen that asked is gone before the answer", () => {
  const show = vi.fn();
  const answered = async (answer: string | Answered, name = "Ask") => {
    act(dropQuestions);
    const asking = render(<Asking />);
    await userEvent.click(screen.getByRole("button", { name }));
    let finish = (_: string | Answered) => {};
    send.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await userEvent.type(field(), "right one");
    await press("Do it");
    asking.unmount();
    await act(async () => finish(answer));
  };

  test.each([
    ["it wasn't done", { show, failure: "Not done." }],
    ["the password wasn't taken", "That password is not right. Try again."],
  ])("a notice says so if %s", async (_, answer) => {
    await answered(answer);
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "“Do it” may not have gone through. Open it again to check.",
    );
    expect(show).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test.each([
    ["it wasn't done", { show, failure: "Not done." }, "Not done."],
    [
      "the password wasn't taken",
      "That password is not right. Try again.",
      "That password is not right. Try again.",
    ],
  ])("its own words get the reason if %s", async (_, answer, why) => {
    await answered(answer, "Ask in its own words");
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      `It went wrong: ${why}`,
    );
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
  });

  test("nothing more is said if it was done", async () => {
    await answered({ show });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
