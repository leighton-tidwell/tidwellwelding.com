import { cleanup, render } from "@testing-library/react";
import { type ReactNode, useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { NAME } from "@/lib/business";
import { SECTIONS } from "./nav";
import { AdminShell, PageHeader } from "./shell";

vi.mock("convex/react", () => ({
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));
afterEach(cleanup);

const shell = (screenKey: string, children: ReactNode) => (
  <AdminShell
    workspace="Office"
    sections={SECTIONS}
    homes={{}}
    current="jobs"
    onNavigate={() => {}}
    onSignOut={() => {}}
    moved={false}
    screenKey={screenKey}
  >
    {children}
  </AdminShell>
);

/** Reads the title when Next.js does, which is before passive effects run. */
function Announcer({ onTitle }: { onTitle: (title: string) => void }) {
  useLayoutEffect(() => onTitle(document.title));
  return null;
}

test("the tab has the new screen's name in time for it to be read out", () => {
  let heard = "";
  const onTitle = (title: string) => {
    heard = title;
  };
  const at = (key: string, children: ReactNode) => (
    <>
      {shell(key, children)}
      <Announcer onTitle={onTitle} />
    </>
  );
  const { rerender } = render(at("job j1", <PageHeader title="Gate" />));
  expect(heard).toBe(`Gate | ${NAME}`);
  // Still loading, so it has no heading of its own.
  rerender(at("job j2", <p>Loading</p>));
  expect(heard).toBe(`Jobs | ${NAME}`);
  rerender(at("job j2", <PageHeader title="Rail" />));
  expect(heard).toBe(`Rail | ${NAME}`);
});
