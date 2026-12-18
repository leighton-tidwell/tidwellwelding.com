#!/usr/bin/env node
// Seeds a Convex backend with a named owner account and realistic customers,
// invoices and quotes. Goes through the real functions, so the data is shaped
// exactly like production's. Two targets, and nothing else:
//
//   • the LOCAL backend (`make seed`), with the committed local password;
//   • a PR preview backend (`make seed-preview PR=N`), only through a
//     `preview:` deploy key and only a deployment named `pr-N`, with the
//     password from SEED_OWNER_PASSWORD. It can never reach production.
//
// Safe to run again: an existing owner means the backend is already seeded.
import { execFileSync } from "node:child_process";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference as fn } from "convex/server";
import { OWNER } from "./owner.mjs";

const previewName = process.env.SEED_PREVIEW_NAME;
let mutation;
let owner = OWNER; // the account to seed; a preview swaps in its password

if (previewName) {
  if (!/^pr-\d+$/.test(previewName)) {
    console.error(`seed: refusing preview name "${previewName}" (want pr-N)`);
    process.exit(1);
  }
  // A preview deploy key can only reach preview deployments, so this is the
  // guard that keeps production out of reach.
  if (!process.env.CONVEX_DEPLOY_KEY?.startsWith("preview:")) {
    console.error("seed: refusing remote seed without a preview deploy key");
    process.exit(1);
  }
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!password) {
    console.error("seed: SEED_OWNER_PASSWORD is required for a preview");
    process.exit(1);
  }
  owner = { email: OWNER.email, password };
  mutation = async (name, args) => {
    const out = execFileSync(
      "pnpm",
      [
        "exec",
        "convex",
        "run",
        "--preview-name",
        previewName,
        name,
        JSON.stringify(args),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    // Piped, `convex run` prints only the return value to stdout, as
    // indented JSON, and nothing at all for null.
    return out.trim() ? JSON.parse(out) : null;
  };
} else {
  const url = process.env.CONVEX_SELF_HOSTED_URL ?? "";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) {
    console.error(`seed: refusing non-local backend "${url}"`);
    process.exit(1);
  }
  const convex = new ConvexHttpClient(url);
  convex.setAdminAuth(process.env.CONVEX_SELF_HOSTED_ADMIN_KEY);
  mutation = (name, args) => convex.mutation(fn(name), args);
}

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

// Owner account, through the real one-time setup link.
let userId;
try {
  userId = await mutation("auth:createAdminUser", { email: owner.email });
} catch (err) {
  const text = `${err.data ?? ""} ${err.stderr ?? ""} ${err.message ?? ""}`;
  if (!text.includes("An admin with that email exists")) throw err;
  // Already seeded. Still prove the owner can sign in, so a rotated preview
  // password fails here rather than in front of whoever opens the preview.
  const { ok } = await mutation("auth:login", owner);
  if (!ok) {
    console.error(
      `seed: ${owner.email} exists but can't sign in: the password changed, ` +
        "or an earlier seed stopped partway. docs/previews.md says how to reset.",
    );
    process.exit(1);
  }
  console.log(`seed: already seeded; ${owner.email} signs in.`);
  process.exit(0);
}
const setupToken = await mutation("auth:issueSetupToken", { userId });
await mutation("auth:setPassword", {
  token: setupToken,
  password: owner.password,
});
const { token } = await mutation("auth:login", owner);

await mutation("settings:setLaborRate", { rate: 95 });

const customers = [
  {
    name: "Dale Bishop",
    company: "Bishop Fabrication LLC",
    phone: "8175550142",
    email: "dale@bishopfab.test",
    address: "1400 Industrial Blvd, Granbury, TX 76048",
  },
  {
    name: "Rosa Martinez",
    company: "Brazos Ranch Supply",
    phone: "2545550187",
    address: "88 FM 4, Stephenville, TX 76401",
  },
  { name: "Tom Keller", phone: "8175550110", notes: "Pays on pickup." },
];
const customerIds = [];
for (const c of customers) {
  customerIds.push(await mutation("customers:create", { token, ...c }));
}

const invoices = [
  {
    customer: 0,
    daysAgo: 30,
    status: "paid",
    jobPo: "PO-2231",
    lineItems: [
      {
        qty: 6,
        unit: "hr",
        description: "Excavator bucket ear repair",
        rateCents: 9500,
        taxable: false,
      },
      {
        qty: 1,
        unit: "lot",
        description: "Consumables",
        rateCents: 4800,
        taxable: true,
      },
    ],
  },
  {
    customer: 1,
    daysAgo: 9,
    status: "sent",
    lineItems: [
      {
        qty: 40,
        unit: "ft",
        description: "2in sch 40 pipe gate frame",
        rateCents: 1200,
        taxable: true,
      },
      {
        qty: 8,
        unit: "hr",
        description: "Fabricate and hang ranch gate",
        rateCents: 9500,
        taxable: false,
      },
    ],
  },
  {
    customer: 2,
    daysAgo: 1,
    status: "draft",
    lineItems: [
      {
        qty: 2,
        unit: "hr",
        description: "Trailer hitch reinforcement",
        rateCents: 9500,
        taxable: false,
      },
    ],
  },
];
for (const inv of invoices) {
  const id = await mutation("invoices:create", {
    token,
    customerId: customerIds[inv.customer],
    issuedAt: now - inv.daysAgo * DAY,
    jobPo: inv.jobPo,
  });
  await mutation("invoices:update", { token, id, lineItems: inv.lineItems });
  await mutation("invoices:setStatus", { token, id, status: inv.status });
}

await mutation("quotes:insertQuote", {
  requestId: "Q-0001-001",
  name: "Jesse Ward",
  phone: "8175550199",
  job: {
    type: "Heavy equipment repair",
    desc: "Cracked bucket ear on a 320 excavator, about 8 in along the pin boss.",
    location: "Tolar, TX",
  },
  slot: "Tomorrow 9:00 AM",
});

console.log(
  // Never print a password, not even the committed local one: the same line
  // runs in public Actions logs for previews.
  `seed: owner ${owner.email} (password: ${previewName ? "PREVIEW_OWNER_PASSWORD secret" : "local/owner.mjs"}), ` +
    `${customers.length} customers, ${invoices.length} invoices, 1 quote`,
);
