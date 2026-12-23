import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { NAME } from "@/lib/business";
import { nameTab, useKeepTabName } from "./tab-name";

afterEach(cleanup);

test("a name with double spaces settles instead of being set forever", async () => {
  renderHook(() => useKeepTabName());
  let changes = 0;
  const observer = new MutationObserver(() => {
    changes += 1;
    // Set without end, it would hang the test run: stop it, and fail below.
    if (changes > 20) cleanup();
  });
  observer.observe(document.head, { childList: true, subtree: true });
  nameTab("Gate  Shop");
  await new Promise((resolve) => setTimeout(resolve, 20));
  observer.disconnect();
  expect(document.title).toBe(`Gate Shop | ${NAME}`);
  expect(changes).toBeLessThan(5);
});

test("the page's own title arriving late does not replace the screen's", async () => {
  renderHook(() => useKeepTabName());
  nameTab("Gate Shop");
  document.title = "Admin";
  await waitFor(() => expect(document.title).toBe(`Gate Shop | ${NAME}`));
});
