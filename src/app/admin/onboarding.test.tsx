import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ROLE_PERMISSIONS, type Role } from "../../../convex/lib/permissions";
import {
  as,
  draft,
  enter,
  heading,
  link,
  main,
  nowIs,
  row,
  server,
  show,
  words,
} from "./paper-test-setup";

const signIn = (role: Role, runsSigning = role === "owner") => {
  as(...ROLE_PERMISSIONS[role]);
  Object.assign(server.reads["people:me"] as object, { role, runsSigning });
};
const menu = () => [...document.querySelectorAll(".adm-nav__item")];
const lit = () =>
  menu()
    .filter((at) => at.ariaCurrent === "page")
    .map(words);
const video = (state?: string, active = true) => ({
  ...{ kind: "video", active, video: state && { state, lengthMs: null } },
});
const setUp = () => [...document.querySelectorAll("main a.admin-row")];
/** The account menu is where Settings is. */
const openAccount = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Account/ }));

beforeEach(() => {
  server.reads["onboarding:usualLists"] = ["employee", "contractor"].map(
    (workType) => ({ role: "hr", workType, entries: [] }),
  );
  server.reads["paperState:list"] = [
    row(),
    row({ taskId: "paper-2" as never }),
  ];
  server.reads["paperLook:loaded"] = [draft()];
  server.reads["onboarding:tasks"] = [
    ...[video("ready"), video("ready"), video("checking"), video("failed")],
    ...[video(), video("ready", false), { ...video("ready"), kind: "sign" }],
  ];
});

describe("who gets there", () => {
  test.each<[Role, string]>([
    ["hr", "Documents 2 published"],
    ["owner", "Documents 1 to look at, 2 published"],
  ])("%s has it in the menu, and each part opens", async (role, documents) => {
    signIn(role);
    show("?screen=onboarding");
    expect(heading()).toBe("Onboarding");
    expect(lit()).toEqual(["Onboarding"]);
    expect(menu().map(words).join()).toContain("People,Onboarding,Time");
    expect(setUp().map(words)).toEqual([
      "Default lists 2 lists",
      documents,
      "Videos 5 videos, 3 not ready yet",
    ]);
    for (const [name, title] of [
      [/^Default lists/, "Default lists"],
      [/^Documents/, "Documents for signing"],
      [/^Videos/, "Videos"],
    ] as const) {
      await enter(link(name));
      expect(heading()).toBe(title);
      expect(lit()).toEqual(["Onboarding"]);
      await enter(link("Onboarding"));
      await waitFor(() => expect(heading()).toBe("Onboarding"));
    }
  });

  test.each<Role>(["employee", "manager"])(
    "%s neither has it in the menu nor gets there by address, as HR does",
    (role) => {
      const ways = [
        "onboarding",
        "onboarding-give",
        "onboarding-lists",
        "papers",
        "task-list",
      ];
      for (const way of ways) {
        signIn("hr");
        show(`?screen=${way}`);
        const title = heading();
        expect(lit()).toEqual(["Onboarding"]);
        cleanup();

        signIn(role);
        server.asked = [];
        show(`?screen=${way}`);
        expect(menu().map(words)).not.toContain("Onboarding");
        expect(heading()).not.toBe(title);
        expect(JSON.stringify(server.asked)).not.toMatch(
          /onboarding:usualLists|onboarding:tasks|onboardingChoices:|paperState:|paperLook:/,
        );
        cleanup();
      }
    },
  );

  test("the old addresses are part of it", () => {
    for (const search of [
      "?screen=papers",
      "?screen=paper&id=paper-1",
      "?screen=task-list",
    ]) {
      show(search);
      expect(lit()).toEqual(["Onboarding"]);
      cleanup();
    }
  });
});

describe("the numbers", () => {
  test("how many wait for a look is only for who runs signing", () => {
    signIn("owner", false);
    show("?screen=onboarding");
    expect(words(setUp()[1])).toBe("Documents 2 published");
    expect(JSON.stringify(server.asked)).not.toMatch(/paperLook:/);
  });

  test("a part with nothing in it is left out", () => {
    signIn("owner");
    server.reads["paperState:list"] = [];
    const view = show("?screen=onboarding");
    expect(words(setUp()[1])).toBe("Documents 1 to look at");
    nowIs(view, { "paperState:list": [row()], "paperLook:loaded": [] });
    expect(words(setUp()[1])).toBe("Documents 1 published");
    nowIs(view, { "onboarding:tasks": [video("ready")] });
    expect(words(setUp()[2])).toBe("Videos 1 video");
    nowIs(view, { "paperState:list": [], "onboarding:usualLists": [] });
    nowIs(view, { "onboarding:tasks": [] });
    expect(setUp().map(words)).toEqual([
      "Default lists",
      "Documents",
      "Videos",
    ]);
  });

  test("the rows are there without them, and open their page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads["onboarding:usualLists"] = undefined;
    server.reads["paperState:list"] = new Error("No connection");
    server.reads["onboarding:tasks"] = new Error("No connection");
    show("?screen=onboarding");
    expect(setUp().map(words)).toEqual([
      "Default lists",
      "Documents",
      "Videos",
    ]);
    await enter(link("Default lists"));
    expect(heading()).toBe("Default lists");
  });
});

describe("Settings", () => {
  const days = () => screen.getByLabelText<HTMLInputElement>(/days to pay/i);
  const sections = () =>
    screen.getAllByRole("heading", { level: 2 }).map(words);

  test("has a section for onboarding and one for proposals, for the owner", async () => {
    signIn("owner");
    server.reads["onboardingProgress:list"] = [
      { ...{ userId: "a", name: "Pat Example", tasks: [] }, left: 1, done: 0 },
    ];
    show("?screen=settings");
    expect(heading()).toBe("Settings");
    expect(sections().slice(0, 2)).toEqual(["Onboarding", "Proposals"]);
    expect(setUp().map(words)).toEqual([
      "Progress 1 person isn't finished",
      "Default lists 2 lists",
      "Documents 1 to look at, 2 published",
      "Videos 5 videos, 3 not ready yet",
    ]);
    openAccount();
    expect(screen.getByRole("link", { name: "Settings" })).toBeTruthy();
    await enter(link(/^Progress/));
    expect(heading()).toBe("Onboarding");
  });

  test("isn't there for HR, who has Onboarding, also not by address", () => {
    signIn("hr");
    show("?screen=settings");
    expect(heading()).not.toBe("Settings");
    expect(menu().map(words)).toContain("Onboarding");
    openAccount();
    expect(screen.getByRole("link", { name: "Profile" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
  });

  test("has only proposals for who can't manage onboarding", () => {
    as("settings.shop");
    show("?screen=settings");
    expect(sections()[0]).toBe("Proposals");
    expect(main()).not.toMatch(/Onboarding|Default lists|Documents/);
  });

  test.each([/^Default lists 2/, /^Documents 2/])(
    "asks about unsaved proposal changes before %s opens",
    async (name) => {
      show("?screen=settings");
      fireEvent.change(days(), { target: { value: "45" } });
      await enter(link(name));
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      expect(heading()).toBe("Settings");
      expect(days().value).toBe("45");
    },
  );
});
