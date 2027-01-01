import { cleanup, screen, waitFor, within } from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import { describe, expect, test } from "vitest";
import type { api } from "../../../convex/_generated/api";
import {
  as,
  enter,
  heading,
  link,
  list,
  paper,
  server,
  words,
} from "./paper-test-setup";

type Found = NonNullable<
  FunctionReturnType<typeof api.signedCopyOpens.foundWrong>
>;

const FOUND = "signedCopyOpens:foundWrong";
const row = (person: string, problem: Found["rows"][number]["problem"]) => ({
  ...{ person, paper: "Example paper", taskId: "p1", problem },
  signedAt: Date.UTC(2027, 0, 4, 19, 52),
});
const found = (...rows: ReturnType<typeof row>[]) => ({
  ...{ checkedAt: Date.UTC(2027, 0, 5, 10), rows, more: false },
});
const section = () => screen.queryByText("Signed copies with a wrong file");
const may = () => as("onboarding.manage", "signedpapers.read");

describe("the copies that the daily check found wrong", () => {
  test("each says whose it is and what is wrong, and opens the document's page", async () => {
    may();
    server.reads[FOUND] = found(
      row("Ann", "missing"),
      row("Bo", "changed"),
      row("Cy", "marked"),
    );
    server.reads["paperState:document"] = paper();
    list();
    const part = within(section()?.parentElement as HTMLElement);
    const signed = "Example paperSigned Jan 4, 2027, 1:52 PM";
    expect(part.getAllByRole("listitem").map(words)).toEqual([
      `Ann${signed}The file is missing.`,
      `Bo${signed}The file has changed.`,
      `Cy${signed}Somebody tried to open it, and the file was missing or had changed.`,
    ]);
    expect(
      part.getByText(/^Found by the daily check on Jan 5, 2027, 4:00 AM\./),
    ).toBeTruthy();
    expect(part.queryByText(/^There are more/)).toBeNull();
    await enter(link(/^Bo/));
    await waitFor(() => expect(heading()).toBe("Example paper"));
    expect(window.location.search).toContain("id=p1");
  });

  test("says when there are more", () => {
    may();
    server.reads[FOUND] = { ...found(row("Ann", "missing")), more: true };
    list();
    expect(
      screen.getByText("There are more that aren't shown here."),
    ).toBeTruthy();
  });

  test.each([
    ["nothing is wrong", found()],
    ["no check has finished", null],
  ])("there is no list when %s", (_, answer) => {
    may();
    server.reads[FOUND] = answer;
    list();
    expect(server.asked).toContainEqual([FOUND, { token: "the-token" }]);
    expect(section()).toBeNull();
  });

  test("without the right it isn't asked for", () => {
    server.reads[FOUND] = found(row("Ann", "missing"));
    may();
    list();
    expect(section()).toBeTruthy();
    cleanup();
    server.asked = [];
    as("onboarding.manage");
    list();
    expect(heading()).toBe("Documents for signing");
    expect(section()).toBeNull();
    expect(server.asked).not.toContainEqual([FOUND, expect.anything()]);
  });
});
