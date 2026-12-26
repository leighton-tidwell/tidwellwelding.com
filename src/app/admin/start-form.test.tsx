import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { FilteredList } from "./filter-bar";
import { configOf, type Filters } from "./list-filters";

const config = configOf("jobs");
const facts = (name: string) => ({ text: name, name });

function List({ rows }: { rows?: string[] }) {
  const [filters, onFilters] = useState<Filters>({});
  return (
    <FilteredList
      {...{ config, filters, onFilters, rows, facts }}
      side={<input aria-label="Job title" />}
      empty="No jobs yet"
    >
      {(shown) => shown.join()}
    </FilteredList>
  );
}

test("the form waits for the list, then stays with what is typed in it", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<List />);
  const box = () => screen.queryByLabelText("Job title");
  expect(box()).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("Loading…");

  rerender(<List rows={[]} />);
  expect(screen.getByText("No jobs yet")).toBeTruthy();
  const first = box() as HTMLElement;
  await user.type(first, "Handrail");
  rerender(<List rows={["Gate", "Stairs"]} />);
  expect(first).toHaveFocus();

  await user.type(screen.getByLabelText("Search jobs"), "gate");
  expect(screen.queryByText(/Stairs/)).toBeNull();
  // The same box, not one like it.
  expect(box()).toBe(first);
  expect(first).toHaveValue("Handrail");
});
