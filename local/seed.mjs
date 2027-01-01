#!/usr/bin/env node
// Seeds a Convex backend with a named owner account and the demo data in
// local/seed-data.mjs, which covers every state the admin console shows.
// Goes through the real functions, so the data is shaped exactly like
// production's. Two targets, and nothing else:
//
//   • the LOCAL backend (`make seed`), with the committed local password;
//   • a PR preview backend (`make seed-preview PR=N`), only through a
//     `preview:` deploy key and only a deployment named `pr-N`, with the
//     password from SEED_OWNER_PASSWORD. It can never reach production.
//
// Safe to run again: an existing owner skips all but the default lists.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference as fn } from "convex/server";
import {
  shopInstant,
  shopWallTime,
  shopWeekStart,
} from "../convex/lib/timesheet.ts";
import { OWNER, STAFF } from "./owner.mjs";
import {
  CUSTOMERS,
  INVOICES,
  JOBS,
  PACKING_SLIPS,
  PAST_WEEKS,
  PAY_RATES,
  PEOPLE,
  PROPOSAL_DEFAULTS,
  QUOTE_REQUESTS,
  RESOURCES,
  SPAM_REQUEST,
} from "./seed-data.mjs";
import { seedDefaultLists } from "./seed-default-lists.mjs";

const previewName = process.env.SEED_PREVIEW_NAME;
let mutation;
let query;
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
    const running = promisify(execFile)(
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
      { encoding: "utf8" },
    );
    running.child.stdin?.end(); // nothing to read, so it can never wait on input
    const { stdout: out } = await running;
    // Piped, `convex run` prints only the return value to stdout, as
    // indented JSON, and nothing at all for null.
    return out.trim() ? JSON.parse(out) : null;
  };
  query = mutation; // `convex run` runs either kind
} else {
  const url = process.env.CONVEX_SELF_HOSTED_URL ?? "";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) {
    console.error(`seed: refusing non-local backend "${url}"`);
    process.exit(1);
  }
  const convex = new ConvexHttpClient(url);
  convex.setAdminAuth(process.env.CONVEX_SELF_HOSTED_ADMIN_KEY);
  mutation = (name, args) => convex.mutation(fn(name), args);
  query = (name, args) => convex.query(fn(name), args);
}

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

// Accounts, each through the real one-time setup link.
async function account({ email, name, role, title, supervisorId }) {
  const userId = await mutation("auth:createAdminUser", {
    email,
    name,
    role,
    title,
    supervisorId,
  });
  const setupToken = await mutation("auth:issueSetupToken", { userId });
  await mutation("auth:setPassword", {
    token: setupToken,
    password: owner.password,
  });
  return userId;
}

try {
  await account({ email: owner.email, name: "Shop Owner", role: "owner" });
} catch (err) {
  const text = `${err.data ?? ""} ${err.stderr ?? ""} ${err.message ?? ""}`;
  if (!text.includes("An admin with that email exists")) throw err;
  // Already seeded. Still prove the owner can sign in, so a rotated preview
  // password fails here rather than in front of whoever opens the preview.
  const { ok, token } = await mutation("auth:login", owner);
  if (!ok) {
    console.error(
      `seed: ${owner.email} exists but can't sign in: the password changed, ` +
        "or an earlier seed stopped partway. docs/previews.md says how to reset.",
    );
    process.exit(1);
  }
  console.log(`seed: already seeded; ${owner.email} signs in.`);
  await seedDefaultLists(token);
  process.exit(0);
}
// One account per other role, so every role's view can be tried.
const staffIds = {};
for (const { supervisor, ...person } of STAFF) {
  staffIds[person.email] = await account({
    ...person,
    supervisorId: supervisor ? staffIds[supervisor] : undefined,
  });
}
const { token } = await mutation("auth:login", owner);

// The People screen's other states (local/seed-data.mjs).
const userId = { ...staffIds };
for (const { supervisor, ...person } of PEOPLE.invited) {
  const supervisorId = supervisor ? userId[supervisor] : undefined;
  userId[person.email] = await mutation("auth:createAdminUser", {
    ...person,
    supervisorId,
  });
  await mutation("auth:issueSetupToken", { userId: userId[person.email] });
}
for (const person of PEOPLE.deactivated) {
  userId[person.email] = await account(person);
  await mutation("people:setActive", {
    token,
    userId: userId[person.email],
    active: false,
  });
}
for (const { user, expiresInDays, ...rule } of PEOPLE.overrides) {
  await mutation("people:setOverride", {
    token,
    userId: userId[user],
    ...rule,
    expiresAt: expiresInDays ? now + expiresInDays * DAY : undefined,
  });
}

for (const { people, ...resource } of RESOURCES) {
  await mutation("resources:create", {
    token,
    kind: "link",
    credit: "",
    ...resource,
    people: people.map((email) => userId[email]),
  });
}

await mutation("settings:setLaborRate", { rate: 95 });
await mutation("settings:setProposalDefaults", {
  token,
  ...PROPOSAL_DEFAULTS,
});

// Runs each over items, a few at a time. Each preview call is a `convex run`
// process, so one after another would take minutes. A batch always settles
// before an error is thrown, so no call is left writing as the script exits.
async function inBatches(items, each, size = 6) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    const settled = await Promise.allSettled(
      items.slice(i, i + size).map(each),
    );
    const failed = settled.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    out.push(...settled.map((r) => r.value));
  }
  return out;
}

const customerId = {};
await inBatches(CUSTOMERS, async ({ key, ...customer }) => {
  customerId[key] = await mutation("customers:create", { token, customer });
});

// Ferris Fabrication has three people on file. Its point of contact moved from
// Wade to the shop foreman, so the page has history to show, and its invoices
// go to accounts payable.
const foremanId = await mutation("customers:addContact", {
  token,
  customerId: customerId.ferris,
  name: "Marcus Reed",
  title: "Shop foreman",
  phone: "8175550177",
  email: "marcus@ferrisfab.test",
});
await mutation("customers:setPrimaryContact", {
  token,
  customerId: customerId.ferris,
  contactId: foremanId,
});
const payablesId = await mutation("customers:addContact", {
  token,
  customerId: customerId.ferris,
  name: "Nora Pike",
  title: "Accounts payable",
  phone: "8175550143",
  email: "ap@ferrisfab.test",
});
await mutation("customers:updateContact", {
  token,
  id: payablesId,
  billing: { on: true, was: null },
});

// A buyer who left Brazos (inactive, kept for history) and an archived account.
const formerBuyerId = await mutation("customers:addContact", {
  token,
  customerId: customerId.brazos,
  name: "Wade Pruitt",
  title: "Former buyer",
  phone: "2545550111",
});
await mutation("customers:setContactActive", {
  token,
  id: formerBuyerId,
  active: false,
});
/** Archives a customer or a job with everything on it. */
async function archiveAll(root, reason) {
  const { plan } = await query("archive:preview", { token, root });
  await mutation("archive:setAll", {
    token,
    root,
    archived: true,
    seen: plan.seen,
    reason,
  });
}
await archiveAll(
  { kind: "customer", id: customerId.noInvoices },
  { kind: "duplicate", note: "Same person as another customer" },
);

// The employee's shipped job: its invoice and slip hang off it, so their job
// page shows the shipment with the money left out.
const shippedJob = await mutation("jobs:create", {
  token,
  customerId: customerId.lakeside,
  title: "Dock cleat and rail repair",
  status: "in_progress",
  managerId: staffIds["manager@tidwellwelding.test"],
});

// Oldest first, so the console's newest-first lists come out in issue order.
const invoicesOldestFirst = [...INVOICES].sort((a, b) => b.daysAgo - a.daysAgo);
const invoiceId = {};
await inBatches(invoicesOldestFirst, async (inv) => {
  const issuedAt = now - inv.daysAgo * DAY;
  const id = await mutation("invoices:create", {
    token,
    for:
      inv.key === "lakesideDock"
        ? { jobId: shippedJob }
        : { customerId: customerId[inv.customer] },
    issuedAt,
  });
  await mutation("invoices:update", {
    token,
    id,
    customerPo: inv.customerPo,
    lineItems: inv.lineItems,
    dueAt: issuedAt + (inv.dueInDays ?? 0) * DAY,
    discountCents: inv.discountCents,
    taxRateBasisPoints: inv.taxRateBasisPoints,
    notes: inv.notes,
  });
  const paymentsCents =
    inv.paidCents ??
    (inv.status === "paid"
      ? (await query("invoices:get", { token, id })).totals.totalCents
      : 0);
  if (inv.lowered) {
    await mutation("invoices:update", {
      token,
      id,
      paymentsCents: inv.lowered.fromCents,
    });
  }
  if (paymentsCents) {
    await mutation("invoices:update", {
      token,
      id,
      paymentsCents,
      reason: inv.lowered?.reason,
    });
  }
  if (inv.status !== "draft") {
    await mutation("invoices:setStatus", {
      token,
      id,
      status: inv.status,
      reason: inv.reason,
    });
  }
  if (inv.key) invoiceId[inv.key] = id;
});

await inBatches(QUOTE_REQUESTS, async ({ followUp, ...request }) => {
  const { id } = await mutation("quotes:insertQuote", request);
  if (!followUp) return;
  await mutation("adminQuotes:createCustomerFromQuote", { token, id });
  if (followUp === "quote") {
    await mutation("adminQuotes:createQuote", { token, id });
  }
});

await inBatches(PACKING_SLIPS, async (slip) => {
  if (slip.fromInvoice) {
    await mutation("packingSlips:createFromInvoice", {
      token,
      invoiceId: invoiceId[slip.fromInvoice],
    });
    return;
  }
  const id = await mutation("packingSlips:create", {
    token,
    for: { customerId: customerId[slip.customer] },
  });
  await mutation("packingSlips:update", { token, id, ...slip.fields });
  if (slip.bill) {
    await mutation("invoices:createFromPackingSlip", {
      token,
      packingSlipId: id,
    });
  }
});

// Jobs started by hand, at least one per status, with crews.
const idOf = (email) => (email === owner.email ? null : staffIds[email]);
const jobByTitle = {};
await inBatches(JOBS, async (job) => {
  const id = await mutation("jobs:create", {
    token,
    customerId: customerId[job.customer],
    title: job.title,
    scope: job.scope,
    status: job.status,
    managerId: job.manager ? idOf(job.manager) : undefined,
    siteAddress: job.siteAddress,
    startsAt:
      job.startsInDays === undefined ? undefined : now + job.startsInDays * DAY,
    dueAt: job.dueInDays === undefined ? undefined : now + job.dueInDays * DAY,
  });
  jobByTitle[job.title] = id;
  if (job.pinFirstContact) {
    const page = await query("customers:get", {
      token,
      id: customerId[job.customer],
    });
    const first = page.contacts.find((c) => c.name === "Wade Ferris");
    await mutation("jobs:update", { token, id, primaryContactId: first._id });
  }
  for (const email of [...(job.pastCrew ?? []), ...(job.crew ?? [])]) {
    await mutation("jobs:assign", { token, jobId: id, userId: idOf(email) });
  }
  if (job.pastCrew?.length) {
    const page = await query("jobs:get", { token, id });
    const past = new Set(job.pastCrew.map(idOf));
    for (const row of page.crew.filter((c) => past.has(c.userId))) {
      await mutation("jobs:unassign", { token, assignmentId: row._id });
    }
  }
  for (const quote of job.quotes ?? []) {
    const issuedAt = now - quote.daysAgo * DAY;
    const quoteId = await mutation(
      quote.proposal ? "shopQuotes:createProposal" : "shopQuotes:create",
      { token, jobId: id },
    );
    await mutation("shopQuotes:update", {
      token,
      id: quoteId,
      issuedAt,
      validUntil: quote.noEndDate || quote.proposal ? null : issuedAt + 7 * DAY,
      ...(quote.proposal && {
        proposal: quote.proposal,
        proposalWas: { splitBy: "percent", milestones: [] },
      }),
      terms: quote.terms,
      termsWere: quote.terms && { own: null },
      customerPo: quote.customerPo,
      lineItems: quote.lineItems,
      notes: quote.notes,
    });
    if (quote.status !== "draft") {
      // Only a sent quote can be marked expired.
      const steps =
        quote.status === "expired" ? ["sent", "expired"] : [quote.status];
      for (const status of steps) {
        await mutation("shopQuotes:setStatus", { token, id: quoteId, status });
      }
      if (quote.revised) {
        await mutation("shopQuotes:update", {
          token,
          id: quoteId,
          ...quote.revised,
        });
      }
      // Accepting a quote moves the job to Won; put back the status it is here
      // to show.
      await mutation("jobs:update", { token, id, status: job.status });
    }
    if (quote.invoice) {
      await mutation("invoices:createFromQuote", { token, quoteId });
    }
    for (const [milestoneId, status] of Object.entries(quote.billed ?? {})) {
      // Split in dollars, so its share is what it comes to.
      const { share: cents } = quote.proposal.milestones.find(
        ({ id }) => id === milestoneId,
      );
      const invoiceId = await mutation("invoices:createFromMilestone", {
        token,
        id: quoteId,
        milestoneId,
        cents,
      });
      await mutation("invoices:setStatus", { token, id: invoiceId, status });
    }
  }
  if (job.slip) {
    const slipId = await mutation("packingSlips:create", {
      token,
      for: { jobId: id },
    });
    await mutation("packingSlips:update", { token, id: slipId, ...job.slip });
  }
});

await mutation("jobs:assign", {
  token,
  jobId: shippedJob,
  userId: staffIds["employee@tidwellwelding.test"],
});

// --- Time clock: every state the time screens show (see seed-data.mjs). ---
const signIn = async (email) =>
  (await mutation("auth:login", { email, password: owner.password })).token;
const hrToken = await signIn("hr@tidwellwelding.test");
const managerToken = await signIn("manager@tidwellwelding.test");
const HOUR = 60 * 60 * 1000;

/** Granbury wall time `HH:MM` on the day `dayOffset` days after `weekStart`. */
function wall(weekStart, dayOffset, hhmm) {
  const day = shopWallTime(weekStart + dayOffset * DAY + 12 * HOUR);
  const [h, m] = hhmm.split(":").map(Number);
  return shopInstant(day.year, day.month, day.day, h, m);
}
const asEntries = (weekStart, day, punches) =>
  punches.map(([kind, from, to]) => ({
    kind,
    startedAt: wall(weekStart, day, from),
    endedAt: wall(weekStart, day, to),
  }));

const thisWeek = shopWeekStart(now);
const weekAgo = (n) => shopWeekStart(thisWeek - (n - 1) * 7 * DAY - 1);

// Punch locations: on site, a denied prompt on one clock-out, and none at all
// for seed shifts left without them, so each way the screen shows one appears.
// Demo points in the Granbury area, not anyone's real address.
const SHOP = { ok: true, lat: 32.4421, lng: -97.7942, accuracyM: 9 };
const JOBSITE = { ok: true, lat: 32.3768, lng: -97.7302, accuracyM: 24 };
const DENIED = { ok: false, reason: "Location permission denied" };

// Before any week is approved: a rate can't change a week already approved.
await inBatches(PAY_RATES, ({ email, dollars, daysAgo }) =>
  mutation("timeClock:setPayRate", {
    token: hrToken,
    userId: staffIds[email],
    centsPerHour: dollars * 100,
    effectiveFrom: now - daysAgo * DAY,
  }),
);

for (const week of PAST_WEEKS) {
  const userId = staffIds[week.email];
  const start = weekAgo(week.weeksAgo);
  for (const day of week.days) {
    await mutation("timeClock:recordShift", {
      userId,
      entries: asEntries(start, day, week.punches),
      clockInLocation: day === 2 ? JOBSITE : SHOP,
      clockOutLocation: day === 4 ? DENIED : day === 2 ? JOBSITE : SHOP,
    });
  }
  if (week.correct) {
    const sheet = await query("timeClock:week", {
      token: hrToken,
      userId,
      weekStart: start,
    });
    const target = wall(start, week.correct.day, week.punches[0][1]);
    const entry = sheet.entries.find((e) => e.startedAt === target);
    await mutation("timeClock:editEntry", {
      token: hrToken,
      entryId: entry._id,
      seen: {
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        jobId: entry.jobId,
      },
      startedAt: wall(start, week.correct.day, week.correct.from),
      endedAt: entry.endedAt,
      ...(week.correct.moveTo
        ? { work: { kind: "job", jobId: jobByTitle[week.correct.moveTo] } }
        : {}),
      reason: week.correct.reason,
    });
  }
  if (week.approve) {
    await mutation("timeClock:approveWeek", {
      token: managerToken,
      userId,
      weekStart: start,
    });
  }
  if (week.reopen) {
    await mutation("timeClock:reopenWeek", {
      token: hrToken,
      userId,
      weekStart: start,
      reason: week.reopen,
    });
  }
}

// This week, up to now. Finished weekdays for Eli, then today's open shifts.
const today = Math.floor((now - thisWeek) / DAY);
const eli = staffIds["employee@tidwellwelding.test"];
// Eli's afternoons this week, and today so far, go on the stair job, so its
// page shows hours by person and the timesheet shows job time beside shop time.
const stairJob = jobByTitle["Mezzanine stair stringers"];
// Each finished weekday, stopping at any that would run into today's shift.
for (let day = 0; day < Math.min(today, 5); day++) {
  if (wall(thisWeek, day, "15:30") > now - 2 * HOUR) break;
  await mutation("timeClock:recordShift", {
    userId: eli,
    clockInLocation: SHOP,
    clockOutLocation: JOBSITE,
    entries: asEntries(thisWeek, day, [
      ["shop", "07:00", "11:30"],
      ["break", "11:30", "12:00"],
      ["job", "12:00", "15:30"],
    ]).map((e) => (e.kind === "job" ? { ...e, jobId: stairJob } : e)),
  });
}
// Clocked in two hours ago on the stair job: an ordinary open shift.
await mutation("timeClock:recordShift", {
  userId: eli,
  clockInLocation: JOBSITE,
  entries: [{ kind: "job", jobId: stairJob, startedAt: now - 2 * HOUR }],
});
// helper@ reports to nobody, so the manager sees the stair job's hours
// without theirs while the owner and HR see both.
await mutation("timeClock:recordShift", {
  userId: staffIds["helper@tidwellwelding.test"],
  clockInLocation: JOBSITE,
  clockOutLocation: JOBSITE,
  entries: asEntries(weekAgo(1), 3, [["job", "07:00", "12:00"]]).map((e) => ({
    ...e,
    jobId: stairJob,
  })),
});
await mutation("timeClock:recordShift", {
  userId: staffIds["helper@tidwellwelding.test"],
  clockInLocation: SHOP,
  clockOutLocation: SHOP,
  entries: asEntries(weekAgo(1), 4, [["job", "12:00", "16:00"]]).map((e) => ({
    ...e,
    jobId: jobByTitle["Trailer gate hinges"],
  })),
});
// On a break that began 30 minutes ago.
await mutation("timeClock:recordShift", {
  userId: staffIds["fitter@tidwellwelding.test"],
  entries: [
    { kind: "shop", startedAt: now - 3 * HOUR, endedAt: now - HOUR / 2 },
    { kind: "break", startedAt: now - HOUR / 2 },
  ],
});
// Never clocked out: 13 hours and counting.
await mutation("timeClock:recordShift", {
  userId: staffIds["trainee@tidwellwelding.test"],
  entries: [{ kind: "shop", startedAt: now - 13 * HOUR }],
});

// A job entered twice, archived with its proposal, its invoice, its slip and the
// hours worked on it. Its quote and a junk request were archived by themselves.
const archive = (kind, id, reason) =>
  mutation("archive:set", {
    token,
    record: { kind, id },
    archived: true,
    reason,
  });
const mistake = await mutation("jobs:create", {
  token,
  customerId: customerId.lakeside,
  title: "Dock cleat repair (entered twice)",
});
const helper = staffIds["helper@tidwellwelding.test"];
await mutation("jobs:assign", { token, jobId: mistake, userId: helper });
await mutation("timeClock:recordShift", {
  userId: helper,
  clockInLocation: JOBSITE,
  clockOutLocation: JOBSITE,
  entries: asEntries(weekAgo(1), 4, [["job", "07:00", "09:00"]]).map((e) => ({
    ...e,
    jobId: mistake,
  })),
});
await archive(
  "quote",
  await mutation("shopQuotes:create", { token, jobId: mistake }),
  { kind: "mistake", note: "Priced the wrong dock" },
);
await mutation("shopQuotes:createProposal", { token, jobId: mistake });
await mutation("invoices:create", { token, for: { jobId: mistake } });
await mutation("packingSlips:create", { token, for: { jobId: mistake } });
await archiveAll({ kind: "job", id: mistake }, { kind: "duplicate" });
const { id: spam } = await mutation("quotes:insertQuote", SPAM_REQUEST);
await archive("request", spam, { kind: "other", note: "Junk mail" });

await seedDefaultLists(token);

// Billed quotes and billed slips each add an invoice.
const priced = JOBS.flatMap((j) => j.quotes ?? []);
const jobQuotes = priced.filter((q) => !q.proposal);
const invoiceCount =
  INVOICES.length +
  jobQuotes.filter((q) => q.invoice).length +
  PACKING_SLIPS.filter((s) => s.bill).length;
console.log(
  // Never print a password, not even the committed local one: the same line
  // runs in public Actions logs for previews.
  `seed: owner ${owner.email} (password: ${previewName ? "PREVIEW_OWNER_PASSWORD secret" : "local/owner.mjs"}), ` +
    `${STAFF.map((p) => p.email.split("@")[0]).join(", ")} @tidwellwelding.test (same password), ` +
    `${CUSTOMERS.length} customers, ${invoiceCount} invoices, ` +
    `${QUOTE_REQUESTS.length} website requests, ${jobQuotes.length + QUOTE_REQUESTS.filter((r) => r.followUp === "quote").length} quotes, ${priced.length - jobQuotes.length} proposals, ${PACKING_SLIPS.length + JOBS.filter((j) => j.slip).length} packing slips, ` +
    `${(await query("jobs:list", { token })).length} jobs, ` +
    `${RESOURCES.length} resource links, ` +
    `time for ${PAST_WEEKS.length} past weeks plus today's open shifts`,
);
