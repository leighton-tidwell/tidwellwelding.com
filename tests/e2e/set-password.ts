import type { APIRequestContext, Page } from "@playwright/test";

const address = (token: unknown) => `/admin/set-password?token=${token}`;

// Short on purpose, like convexRun: the test's name says which page it was.
const didNotOpen = () => {
  throw new Error("the set-password page did not open");
};

/** Open somebody's set-password link in the browser. */
export async function openSetPassword(
  page: Page,
  token: unknown,
  options?: { timeout: number },
) {
  await page.goto(address(token), options).catch(didNotOpen);
}

/** The set-password page's HTML as the server sends it, before any script runs. */
export function setPasswordHtml(request: APIRequestContext, token: unknown) {
  return request
    .get(address(token))
    .then((response) => response.text())
    .catch(didNotOpen);
}
