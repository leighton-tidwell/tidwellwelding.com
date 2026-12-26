import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AdminShell } from "./shell";

vi.mock("convex/react", () => ({
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));
afterEach(cleanup);

function Buttons({ onPress }: { onPress: (label: string) => void }) {
  return (
    <AdminShell
      workspace="Shop"
      sections={[]}
      homes={{}}
      current={undefined}
      person={{ name: null, role: "Owner" }}
      onNavigate={vi.fn()}
      onSignOut={vi.fn()}
      moved={false}
      visit={0}
      screenKey="invoice"
    >
      {["Make invoice", "Make packing slip"].map((label) => (
        <button key={label} type="button" onClick={() => onPress(label)}>
          {label}
        </button>
      ))}
    </AdminShell>
  );
}

const press = (name: string, clientX: number, detail: number) =>
  fireEvent.click(screen.getByRole("button", { name }), {
    clientX,
    clientY: 40,
    detail,
  });

test("only a second click on another button in the same spot is dropped", () => {
  const pressed = vi.fn();
  render(<Buttons onPress={pressed} />);
  press("Make invoice", 100, 1);
  press("Make packing slip", 103, 2);
  expect(pressed.mock.calls).toEqual([["Make invoice"]]);

  // The same button, another spot and the keyboard all still count.
  press("Make invoice", 100, 2);
  press("Make packing slip", 300, 1);
  press("Make invoice", 0, 0);
  expect(pressed).toHaveBeenCalledTimes(4);
});

test("a slow double click is caught too, but a harmless button is not held back", () => {
  const pressed = vi.fn();
  render(<Buttons onPress={pressed} />);
  const pressAt = (name: string, ms: number) => {
    const button = screen.getByRole("button", { name });
    const click = createEvent.click(button, { clientX: 100, detail: 1 });
    Object.defineProperty(click, "timeStamp", { value: ms });
    fireEvent(button, click);
  };
  pressAt("Make invoice", 0);
  pressAt("Make packing slip", 900);
  expect(pressed.mock.calls).toEqual([["Make invoice"]]);
  pressAt("Make packing slip", 1_100);
  expect(pressed).toHaveBeenCalledTimes(2);

  screen
    .getByRole("button", { name: "Make invoice" })
    .setAttribute("data-harmless", "");
  pressAt("Make invoice", 1_200);
  expect(pressed).toHaveBeenCalledTimes(3);
});
