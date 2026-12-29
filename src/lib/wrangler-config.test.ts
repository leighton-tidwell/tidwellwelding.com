import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// Read by Wrangler itself, as `wrangler deploy` does, in its own process since
// it doesn't load in jsdom. A missing line reads as undefined, and then a
// deploy leaves the live setting as it was. Warnings would mix with the answer.
const READ_CONFIG = `
  import { unstable_readConfig } from "wrangler";
  const { name, preview_urls } = unstable_readConfig(
    { config: "wrangler.jsonc" },
    { hideWarnings: true },
  );
  console.log(JSON.stringify({ name, preview_urls }));
`;

it("the live Worker offers no separate addresses for uploaded versions", () => {
  const args = ["--input-type=module", "-e", READ_CONFIG];
  const live = JSON.parse(
    execFileSync(process.execPath, args, { encoding: "utf8", timeout: 25_000 }),
  );

  expect(live).toEqual({ name: "tidwellwelding", preview_urls: false });
}, 30_000);
