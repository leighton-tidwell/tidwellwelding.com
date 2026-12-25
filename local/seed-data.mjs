// Demo data for `make seed` and PR previews. The aim is coverage: every state
// and variation the admin console can show, so nobody has to make data by
// hand to see a screen. Add to it when a feature adds a state.
//
// Covered:
//   customers   companies and individuals, full details, name only, a company
//               with no people, a billing contact, a changed point of contact,
//               a contact who left, long notes, no invoices, many invoices,
//               archived, a name a new request collides with
//   requests    new with no estimate, high / medium / low confidence, every
//               job field, a competitor's price, legacy photo names, saved as
//               a customer, turned into a quote, a name already in the book
//   quotes      draft, sent, expired, accepted, declined, sent with no end
//               date, one like that marked expired by hand, made from a
//               website request, turned into an invoice
//   proposals   draft with milestones that do not add up yet, sent and split by
//               percent, with its price and terms changed since (its History
//               says so), accepted and split in dollars with its own terms, one
//               milestone paid, one sent and one not billed yet
//   invoices    draft (empty and filled), sent (unpaid, part-paid, net 30,
//               overdue by days, weeks and months), paid, overpaid (credit),
//               void; discount, no tax, every unit, taxable mix, notes,
//               customer PO, two on one day, raised from a quote, billed from
//               a packing slip, on a job and not on one, six months of paid
//               history, a payment taken back off (its History says why)
//   slips       standalone, from an invoice, billed into an invoice, every
//               shipping field, notes
//   people      one account per role (local/owner.mjs), an invite still
//               waiting on its link, a deactivated account, a granted and a
//               denied permission override, one of them expiring
//   jobs        every status, two of them in progress; with and without a
//               manager, crew, past crew, a contact pinned or changed, and
//               dates; one with an invoice and a slip; a crew the manager
//               only partly leads; something on the job list of every role
//               account
//   archived    a customer; a job with its proposal, invoice, slip and
//               hours; and a quote and a request archived by themselves
//   resources   links shared by role, by name and with nobody
//
// Not covered: an account with no role, which the console labels "No role",
// can't be made through any function (createAdminUser always sets one).
// Uploaded quote files, generated PDFs, and resource videos, PDFs, captions
// and covers need real blobs in storage. Quote requests all show as received today, since their created
// time can't be set. AI chat, contact messages and failed quotes have no admin
// screen.

const hr = (qty, description, rateCents = 9500) => ({
  qty,
  unit: "hr",
  description,
  rateCents,
  taxable: false,
});
const part = (qty, unit, description, rateCents) => ({
  qty,
  unit,
  description,
  rateCents,
  taxable: true,
});

// Companies have people under them (the first one is the point of contact);
// an individual carries their own phone and email.
export const CUSTOMERS = [
  {
    key: "ferris",
    kind: "company",
    name: "Ferris Fabrication LLC",
    address: "1400 Industrial Blvd, Granbury, TX 76048",
    notes: "Net 30. Sends a PO number with every job.",
    contact: {
      name: "Wade Ferris",
      title: "Owner",
      phone: "8175550142",
      email: "wade@ferrisfab.test",
    },
  },
  {
    key: "brazos",
    kind: "company",
    name: "Brazos Ranch Supply",
    address: "88 FM 4, Stephenville, TX 76401",
    contact: {
      name: "Rosa Martinez",
      phone: "2545550187",
      email: "rosa@brazosranch.test",
    },
  },
  {
    key: "keller",
    kind: "individual",
    name: "Tom Keller",
    phone: "8175550110",
    notes: "Pays on pickup.",
  },
  // Name only: every optional field empty.
  { key: "nameOnly", kind: "individual", name: "Walk-in customer" },
  {
    key: "lakeside",
    kind: "company",
    name: "Lakeside Marina & Boat Storage",
    address: "5100 Lakeshore Dr, Granbury, TX 76049",
    contact: {
      name: "Gina Holt",
      title: "Yard manager",
      phone: "8175550163",
      email: "office@lakesidemarina.test",
    },
  },
  {
    key: "fwConcrete",
    kind: "company",
    name: "Fort Worth Concrete Pumping",
    address: "2900 Hemphill St, Fort Worth, TX 76110",
    notes:
      "Fleet account: boom trucks and line pumps. Call dispatch before any on-site job; the yard gate closes at 4 PM and the code changes monthly.",
    contact: {
      name: "Marcus Lee",
      phone: "8175550171",
      email: "dispatch@fwconcrete.test",
    },
  },
  {
    key: "acuff",
    kind: "company",
    name: "Acuff Cattle Co.",
    address: "County Rd 312, Dublin, TX 76446",
    contact: { name: "Hank Acuff", phone: "2545550120" },
  },
  {
    key: "chen",
    kind: "individual",
    name: "Linda Chen",
    email: "linda.chen@example.test",
    phone: "6825550134",
    address: "712 Pearl St, Granbury, TX 76048",
  },
  {
    key: "school",
    kind: "company",
    name: "Cedar Mill School District",
    address: "100 Example Way, Granbury, TX 76048",
    notes: "Needs a W-9 on file and a PO before work starts.",
    contact: {
      name: "Ray Dunn",
      title: "Maintenance director",
      phone: "2545550101",
      email: "maintenance@cedarmillschools.test",
    },
  },
  // A company with nobody under it yet.
  {
    key: "riverbend",
    kind: "company",
    name: "Riverbend Church",
    address: "400 River Rd, Granbury, TX 76048",
  },
  {
    key: "patel",
    kind: "company",
    name: "Patel Trailers",
    address: "6600 E Hwy 377, Granbury, TX 76049",
    contact: {
      name: "Sam Patel",
      phone: "8175550188",
      email: "sam@pateltrailers.test",
    },
  },
  {
    key: "ortiz",
    kind: "individual",
    name: "Javier Ortiz",
    phone: "6825550177",
    notes: "Spanish preferred. Text, don't call.",
  },
  // No invoices at all: the customer page's empty state.
  {
    key: "noInvoices",
    kind: "individual",
    name: "Beth Carrow",
    phone: "8175550129",
    email: "beth.carrow@example.test",
  },
  {
    key: "roadCrew",
    kind: "company",
    name: "Cedar Mill Road & Bridge, Pct. 2",
    address: "1500 Example Highway, Granbury, TX 76049",
    contact: { name: "Earl Watts", title: "Foreman", phone: "8175550102" },
  },
];

// daysAgo sets the issue date. dueInDays moves the due date off the issue
// date (due on receipt is the default). A paid invoice is paid in full unless
// paidCents says otherwise; paidCents also records a partial payment, and
// lowered is what was recorded before it and why that changed. reason is why
// it was voided. key
// names an invoice a packing slip is made from.
export const INVOICES = [
  // Draft with no lines yet: the editor's empty state.
  { customer: "nameOnly", daysAgo: 0, status: "draft", lineItems: [] },
  // A second invoice the same day, so the number gets a -2.
  {
    customer: "keller",
    daysAgo: 0,
    status: "draft",
    lineItems: [hr(2, "Trailer hitch reinforcement")],
  },
  {
    customer: "patel",
    daysAgo: 2,
    status: "draft",
    customerPo: "PT-0419",
    notes: "Rates pending Sam's approval.",
    lineItems: [
      part(4, "ea", "Gooseneck coupler plate, 1/2in A36", 18500),
      part(120, "lb", "Steel, misc. shapes", 95),
      hr(6, "Fit and weld coupler plates"),
    ],
  },
  // Sent, unpaid, due on receipt.
  {
    customer: "brazos",
    daysAgo: 9,
    status: "sent",
    lineItems: [
      part(40, "ft", "2in sch 40 pipe gate frame", 1200),
      hr(8, "Fabricate and hang ranch gate"),
    ],
  },
  // Sent, net 30, part-paid.
  {
    customer: "ferris",
    daysAgo: 12,
    dueInDays: 30,
    status: "sent",
    customerPo: "PO-2287",
    paidCents: 50000,
    lowered: { fromCents: 130000, reason: "The second check bounced" },
    lineItems: [
      hr(14, "Structural mezzanine stair, fit and weld"),
      part(1, "lot", "Steel, stringers and treads", 128000),
      part(1, "lot", "Consumables", 6500),
    ],
  },
  // Sent, and its due date has passed.
  {
    customer: "fwConcrete",
    daysAgo: 47,
    dueInDays: 15,
    status: "sent",
    customerPo: "FW-1102",
    notes: "Second notice sent.",
    lineItems: [
      hr(5, "Boom pipe clamp repair, on site", 11500),
      part(2, "ea", "Clamp ear, cut and drilled", 4200),
      part(1, "lot", "Mileage, Fort Worth", 7500),
    ],
  },
  // Months late, so every choice under Overdue finds one.
  {
    customer: "chen",
    daysAgo: 110,
    dueInDays: 30,
    status: "sent",
    lineItems: [hr(4, "Trailer hitch repair"), part(1, "ea", "Hitch", 8900)],
  },
  // A discount and no sales tax (a tax-exempt school district).
  {
    customer: "school",
    daysAgo: 20,
    dueInDays: 30,
    status: "sent",
    customerPo: "PO-26-0088",
    discountCents: 15000,
    taxRateBasisPoints: 0,
    notes: "Tax exempt. Exemption certificate on file.",
    lineItems: [
      hr(10, "Bleacher frame weld repair"),
      part(6, "ea", "Replacement bleacher brackets", 3800),
    ],
  },
  // Paid in full.
  {
    customer: "ferris",
    daysAgo: 30,
    status: "paid",
    customerPo: "PO-2231",
    lineItems: [
      hr(6, "Excavator bucket ear repair"),
      part(1, "lot", "Consumables", 4800),
    ],
  },
  // Paid more than owed, so the balance shows as a credit.
  {
    customer: "acuff",
    daysAgo: 35,
    status: "paid",
    paidCents: 160000,
    lineItems: [
      hr(8, "Squeeze chute rebuild"),
      part(30, "ft", "2in square tube", 950),
    ],
  },
  // Void.
  {
    customer: "chen",
    daysAgo: 25,
    status: "void",
    reason: "Customer cancelled the job",
    notes: "Customer cancelled before work started.",
    lineItems: [part(1, "ea", "Custom fire pit ring, 42in", 65000)],
  },
  // Every unit on one invoice, taxable and not.
  {
    key: "lakesideDock",
    customer: "lakeside",
    daysAgo: 5,
    status: "sent",
    lineItems: [
      hr(3, "Dock cleat and rail repair"),
      part(12, "ea", "Stainless cleats, 8in", 2400),
      part(24, "ft", "1-1/2in aluminum rail", 1650),
      part(18, "lb", "Aluminum filler and plate", 400),
      part(1, "lot", "Haul-off and cleanup", 6000),
    ],
  },
  // Long descriptions, to see the wrap in the editor and the PDF.
  {
    customer: "roadCrew",
    daysAgo: 15,
    status: "sent",
    customerPo: "PO-5531",
    lineItems: [
      hr(
        9,
        "Motor grader moldboard: gouge and rebuild cracked mounting brackets, hardface wear edge, and straighten the bent end bit",
      ),
      part(
        1,
        "lot",
        "Hardfacing wire, plate and consumables for the moldboard rebuild",
        21500,
      ),
    ],
  },
];

// Six months of paid history, so lists and customer pages have volume.
const HISTORY_JOBS = [
  {
    customer: "ferris",
    job: "Trailer deck crossmember replacement",
    hours: 7,
    qty: 1,
    rateCents: 38000,
  },
  {
    customer: "fwConcrete",
    job: "Outrigger pad weld repair",
    hours: 4,
    qty: 2,
    rateCents: 12000,
  },
  {
    customer: "acuff",
    job: "Hay ring repair, three rings",
    hours: 5,
    qty: 3,
    rateCents: 9000,
  },
  {
    customer: "lakeside",
    job: "Boat lift cradle repair",
    hours: 6,
    qty: 1,
    rateCents: 21000,
  },
  {
    customer: "riverbend",
    job: "Handrail for front steps",
    hours: 8,
    qty: 1,
    rateCents: 46000,
  },
  {
    customer: "patel",
    job: "Trailer fender brackets",
    hours: 3,
    qty: 6,
    rateCents: 2800,
  },
  {
    customer: "ortiz",
    job: "Gate latch and hinge repair",
    hours: 2,
    qty: 2,
    rateCents: 1500,
  },
  {
    customer: "keller",
    job: "Lawn mower deck patch",
    hours: 1.5,
    qty: 1,
    rateCents: 2500,
  },
  {
    customer: "roadCrew",
    job: "Culvert grate fabrication",
    hours: 7,
    qty: 2,
    rateCents: 31000,
  },
  {
    customer: "brazos",
    job: "Pipe fence corner posts",
    hours: 6,
    qty: 4,
    rateCents: 6500,
  },
  {
    customer: "ferris",
    job: "Forklift fork extension",
    hours: 4,
    qty: 2,
    rateCents: 17500,
  },
  {
    customer: "chen",
    job: "Garden trellis, powder-coated",
    hours: 5,
    qty: 1,
    rateCents: 34000,
  },
  {
    customer: "school",
    job: "Goal post sleeve repair",
    hours: 3,
    qty: 2,
    rateCents: 4500,
  },
  {
    customer: "fwConcrete",
    job: "Hopper grate rebuild",
    hours: 9,
    qty: 1,
    rateCents: 52000,
  },
  {
    customer: "acuff",
    job: "Feed bunk legs",
    hours: 4,
    qty: 8,
    rateCents: 1800,
  },
  {
    customer: "lakeside",
    job: "Fuel dock ladder",
    hours: 5,
    qty: 1,
    rateCents: 28000,
  },
];
HISTORY_JOBS.forEach(({ customer, job, hours, qty, rateCents }, i) => {
  INVOICES.push({
    customer,
    daysAgo: 40 + i * 9,
    status: "paid",
    lineItems: [hr(hours, job), part(qty, "ea", "Material", rateCents)],
  });
});

const estimate = (
  confidence,
  title,
  lines,
  dollarsLow,
  dollarsHigh,
  questions = [],
) => ({
  title,
  summary: `${title}. Estimate assumes the part comes to the shop unless noted.`,
  line_items: lines.map(([task, hours, crew = 1]) => ({ task, crew, hours })),
  hours_low: lines.reduce((sum, [, hours]) => sum + hours, 0),
  hours_high: lines.reduce((sum, [, hours]) => sum + hours, 0) * 1.3,
  dollars_low: dollarsLow,
  dollars_high: dollarsHigh,
  confidence,
  questions,
});

/** Archived as soon as it is in. */
export const SPAM_REQUEST = {
  requestId: "Q-0001-099",
  name: "Best Web Rankings",
  phone: "8175550100",
  email: "sales@rankings.test",
  job: { type: "Other", desc: "We can put your shop first in every search." },
  slot: "Tomorrow 9:00 AM",
};

// Requests from the website form. followUp: "customer" saves the request as a
// customer with a lead job; "quote" also makes a draft quote from it.
export const QUOTE_REQUESTS = [
  {
    requestId: "Q-0001-001",
    name: "Jesse Ward",
    phone: "8175550199",
    job: {
      type: "Heavy equipment repair",
      desc: "Cracked bucket ear on a 320 excavator, about 8 in along the pin boss.",
      location: "Tolar, TX",
    },
    slot: "Tomorrow 9:00 AM",
  },
  {
    requestId: "Q-0001-002",
    name: "Karen Ruiz",
    company: "Ruiz Landscaping",
    phone: "8175550144",
    email: "karen@ruizlandscaping.test",
    job: {
      type: "Fabrication (new build)",
      material: "Carbon steel",
      desc: "Two 6x12 utility trailer ramps with a spring assist.",
      dims: "48in x 60in each",
      thickness: "3/16in",
      quantity: "2",
      timeline: "Within 2 weeks",
      location: "Granbury, TX",
      compQuote: "$2,400 from another shop",
      photoNames: ["trailer-rear.jpg", "old-ramp.jpg"],
    },
    estimate: estimate(
      "high",
      "Two spring-assist trailer ramps",
      [
        ["Cut and fit ramp frames", 4],
        ["Weld and grind", 5],
        ["Spring assist install", 2],
      ],
      1450,
      1900,
    ),
    slot: "Thu 1:00 PM",
  },
  {
    requestId: "Q-0001-003",
    name: "Derek Simmons",
    phone: "2545550166",
    email: "derek.s@example.test",
    job: {
      type: "Staircase / handrail / structural",
      material: "Carbon steel",
      desc: "Exterior stair stringers rusted through at the base, 9 steps.",
      timeline: "This month",
      location: "Stephenville, TX",
    },
    estimate: estimate(
      "medium",
      "Exterior stair stringer replacement",
      [
        ["Remove old stringers", 3],
        ["Fabricate new stringers", 8, 2],
        ["Install and paint", 4],
      ],
      2800,
      4200,
      ["Is the stair bolted to a slab or set in footings?"],
    ),
    slot: "Mon 8:00 AM",
  },
  {
    requestId: "Q-0001-004",
    name: "Pat O'Brien",
    phone: "6825550111",
    job: {
      type: "Emergency",
      desc: "Hydraulic line bracket snapped on a dump truck, truck is down.",
      location: "Cresson, TX",
    },
    estimate: estimate(
      "low",
      "Dump truck hydraulic bracket, on site",
      [["Diagnose and weld bracket", 3]],
      400,
      1100,
      ["Which truck and model year?", "Can it be moved to the shop?"],
    ),
    slot: "ASAP",
  },
  {
    requestId: "Q-0001-005",
    name: "Alyssa Grant",
    phone: "8175550193",
    job: {
      type: "CNC plasma cutting",
      material: "Stainless",
      desc: "House number sign, laser-straight letters, brushed finish.",
      dims: "36in x 10in",
      thickness: "14 ga",
      quantity: "1",
    },
    slot: "Any weekday",
  },
  // Saved as a customer, nothing invoiced yet.
  {
    requestId: "Q-0001-006",
    name: "Victor Nguyen",
    company: "Nguyen Auto Body",
    phone: "8175550138",
    email: "victor@nguyenauto.test",
    job: {
      type: "Mobile / on-site repair",
      desc: "Paint booth door track broke loose from the header.",
      location: "Granbury, TX",
    },
    estimate: estimate(
      "medium",
      "Paint booth door track repair",
      [["Re-weld track to header", 3]],
      450,
      700,
    ),
    slot: "Fri 10:00 AM",
    followUp: "customer",
  },
  // Saved and quoted: the request shows as quoted, the draft quote links back.
  {
    requestId: "Q-0001-007",
    name: "Molly Sanders",
    phone: "2545550179",
    email: "molly.sanders@example.test",
    job: {
      type: "Pipe welding",
      material: "Carbon steel",
      desc: "Water line to the barn, 2in, about 60 ft, two tees.",
      location: "Bluff Dale, TX",
    },
    estimate: estimate(
      "high",
      "Barn water line, 2in steel",
      [
        ["Cut, bevel and fit pipe", 5],
        ["Weld joints and tees", 6],
      ],
      1100,
      1450,
    ),
    slot: "Wed 9:00 AM",
    followUp: "quote",
  },
  // The same name as a saved customer: saving it asks link or create.
  {
    requestId: "Q-0001-008",
    name: "Wade Ferris",
    company: "Ferris Fabrication LLC",
    phone: "8175550142",
    job: {
      type: "Fabrication (new build)",
      desc: "Second mezzanine stair, same as the first one.",
    },
    slot: "Next week",
  },
];

export const PACKING_SLIPS = [
  {
    // Standalone, every shipping field filled in.
    customer: "lakeside",
    fields: {
      customerPo: "LM-7781",
      jobProject: "Dock B cleats",
      shippedVia: "Customer pickup",
      packages: "1 crate",
      notes: "Fragile: polished finish, do not stack.",
      lineItems: [
        {
          partNumber: "CL-8SS",
          description: "Stainless cleat, 8in",
          qty: 12,
          unit: "ea",
        },
        {
          partNumber: "",
          description: "Mounting hardware kit",
          qty: 12,
          unit: "set",
        },
      ],
    },
  },
  {
    // Shipped by freight with tracking.
    customer: "fwConcrete",
    fields: {
      shippedVia: "Freight, Central Freight Lines",
      tracking: "CFL 4471 2290 18",
      packages: "2 pallets",
      lineItems: [
        {
          partNumber: "HG-24",
          description: "Hopper grate, rebuilt",
          qty: 2,
          unit: "ea",
        },
      ],
    },
  },
  // From an invoice: hourly lines stay behind.
  { fromInvoice: "lakesideDock" },
  // Billed: an invoice raised from this slip.
  {
    customer: "patel",
    bill: true,
    fields: {
      customerPo: "PT-0402",
      lineItems: [
        {
          partNumber: "FB-1",
          description: "Fender bracket",
          qty: 8,
          unit: "ea",
        },
      ],
    },
  },
];

// People beyond one-per-role (local/owner.mjs). All are made by the owner.
export const PEOPLE = {
  // Invited and never set a password, so the link is still live.
  invited: [
    {
      email: "invited@tidwellwelding.test",
      name: "Rosa Diaz",
      role: "employee",
      title: "Fitter",
      supervisor: "manager@tidwellwelding.test",
    },
  ],
  // Set a password once, then deactivated.
  deactivated: [
    {
      email: "former@tidwellwelding.test",
      name: "Cody Wren",
      role: "employee",
      title: "Helper",
    },
  ],
  overrides: [
    {
      user: "employee@tidwellwelding.test",
      permission: "quotes.inbox",
      effect: "grant",
      reason: "Covering the phones while the office is short",
      expiresInDays: 14,
    },
    {
      user: "manager@tidwellwelding.test",
      permission: "jobs.assign",
      effect: "deny",
      reason: "Assignments go through the owner this month",
    },
  ],
};
const milestone = (id, name, share, due, daysToPay = 7) => ({
  id,
  name,
  share,
  due,
  daysToPay,
});

// What new proposals start with. The other terms boxes keep the built-in words.
export const PROPOSAL_DEFAULTS = {
  terms: { exclusions: "Concrete, paint and permits, unless listed above." },
  termsWere: { exclusions: "" },
  daysToPay: 10,
};

// Jobs started by hand, at least one per status. `crew` is on the job now; `pastCrew`
// was on it and came off. People are role accounts from local/owner.mjs.
// `slip` adds a packing slip from the job page. `quotes` are priced quotes on
// the job, one per state between them; `invoice: true` bills an accepted one,
// and one with a `proposal` is a proposal, split into those milestones (shares
// in basis points of the total with tax, or in cents). `terms` are its own
// terms, in place of the shop's. `revised` is saved once it has been sent.
export const JOBS = [
  {
    customer: "brazos",
    title: "Loading chute walk-through",
    // Started, not sent.
    quotes: [
      {
        status: "draft",
        daysAgo: 0,
        lineItems: [hr(10, "Loading chute, fit and weld")],
      },
    ],
    status: "lead",
    siteAddress: "Brazos Ranch Supply yard, Granbury, TX",
  },
  {
    customer: "lakeside",
    title: "Boat lift cradle arms",
    quotes: [
      {
        status: "sent",
        daysAgo: 2,
        notes: "Price holds if the cradle comes to the shop.",
        lineItems: [
          hr(12, "Cut, fit and weld two cradle arms"),
          part(80, "ft", "3in aluminum tube", 1450),
        ],
      },
      // Sent and past its valid-until date, so it shows as expired.
      {
        status: "sent",
        daysAgo: 25,
        lineItems: [hr(16, "Rebuild cradle arms on site", 11500)],
      },
      {
        status: "sent",
        daysAgo: 12,
        noEndDate: true,
        lineItems: [hr(8, "Weld cradle arms, tube supplied by customer")],
      },
      // With no date to expire by, somebody has marked it.
      {
        status: "expired",
        daysAgo: 40,
        noEndDate: true,
        lineItems: [hr(14, "Cradle arms in steel instead of aluminum")],
      },
    ],
    status: "quoted",
    manager: "manager@tidwellwelding.test",
  },
  {
    customer: "fwConcrete",
    title: "Boom pipe clamp repair",
    quotes: [
      {
        status: "accepted",
        daysAgo: 6,
        lineItems: [
          hr(5, "Boom pipe clamp repair, on site", 11500),
          part(2, "ea", "Clamp ear, cut and drilled", 4200),
        ],
      },
    ],
    scope: "Replace the cracked clamp ears on the 5in boom section.",
    status: "won",
    manager: "manager@tidwellwelding.test",
    crew: ["employee@tidwellwelding.test"],
    startsInDays: 3,
    dueInDays: 10,
  },
  {
    customer: "ferris",
    title: "Mezzanine stair stringers",
    quotes: [
      {
        status: "accepted",
        daysAgo: 9,
        customerPo: "PO-2291",
        invoice: true,
        lineItems: [
          hr(22, "Fabricate stair stringers and treads"),
          part(1, "lot", "Steel, C10 and checker plate", 184000),
        ],
      },
    ],
    scope:
      "Two C10 stringers, 14 checker-plate treads, one landing.\nMatch the first mezzanine stair. Prime only; customer paints.",
    status: "in_progress",
    manager: "manager@tidwellwelding.test",
    crew: [
      "employee@tidwellwelding.test",
      "manager@tidwellwelding.test",
      "helper@tidwellwelding.test",
    ],
    pastCrew: ["developer@tidwellwelding.test"],
    siteAddress: "1400 Industrial Blvd, Granbury, TX 76048",
    startsInDays: -6,
    dueInDays: 8,
    // Pinned to Wade for this job while the company's primary is the foreman.
    pinFirstContact: true,
    slip: { shippedVia: "Shop truck", packages: "4 stringers, strapped" },
  },
  // Under way with fewer hours on it, so the Overview has two to compare.
  {
    customer: "patel",
    title: "Trailer gate hinges",
    status: "in_progress",
    crew: ["helper@tidwellwelding.test"],
  },
  {
    customer: "school",
    title: "Bleacher handrail repair",
    status: "complete",
    pastCrew: ["employee@tidwellwelding.test", "helper@tidwellwelding.test"],
    siteAddress: "Cedar Mill High School stadium",
    startsInDays: -20,
    dueInDays: -12,
  },
  {
    customer: "riverbend",
    title: "Steeple cross mount",
    quotes: [
      {
        status: "declined",
        daysAgo: 18,
        notes: "They went with a volunteer.",
        lineItems: [hr(6, "Fabricate and set cross mount")],
      },
    ],
    status: "lost",
  },
  {
    customer: "riverbend",
    title: "Fellowship hall canopy",
    quotes: [
      {
        status: "sent",
        daysAgo: 4,
        lineItems: [
          hr(96, "Fabricate and set canopy frame"),
          part(1, "lot", "Steel tube, plate and anchors", 1164000),
          part(1, "lot", "Standing seam roof panels", 685000),
        ],
        proposal: {
          splitBy: "percent",
          milestones: [
            milestone("deposit", "Deposit", 4000, "On acceptance"),
            milestone("frame", "Frame set", 4000, "When the frame is up"),
            milestone("done", "Final", 2000, "When the job is done", 14),
          ],
        },
        revised: {
          lineItems: [
            hr(96, "Fabricate and set canopy frame"),
            part(1, "lot", "Steel tube, plate and anchors", 1164000),
            part(1, "lot", "Standing seam roof panels", 642500),
          ],
          terms: { other: "The church moves the chairs and tables." },
          termsWere: { other: "" },
        },
      },
      // A second price, still being written: 60% so far.
      {
        status: "draft",
        daysAgo: 0,
        lineItems: [
          hr(140, "Fabricate and set canopy with side walls"),
          part(1, "lot", "Steel tube, plate and anchors", 1390000),
        ],
        proposal: {
          splitBy: "percent",
          milestones: [
            milestone("deposit", "Deposit", 6000, "On acceptance"),
            milestone("rest", "", 0, ""),
          ],
        },
      },
    ],
    status: "quoted",
    manager: "manager@tidwellwelding.test",
  },
  {
    customer: "school",
    title: "Practice field gates",
    quotes: [
      {
        status: "accepted",
        daysAgo: 12,
        customerPo: "PO-7730",
        lineItems: [hr(120, "Build and hang four double gates", 10000)],
        proposal: {
          splitBy: "amount",
          milestones: [
            milestone("materials", "Materials", 500000, "Before we order"),
            milestone("posts", "Posts set", 300000, "When the posts are in"),
            milestone("done", "Gates hung", 400000, "When all four swing", 30),
          ],
        },
        // By milestone id: the status of the invoice for it.
        billed: { materials: "paid", posts: "sent" },
        terms: {
          own: "The gates are built and hung during school holidays.\n\nThe school keeps the field clear while we work and gives us a key to the service road.\n\nWe fix any weld that fails in the first year at no charge.",
        },
      },
    ],
    status: "won",
    manager: "manager@tidwellwelding.test",
    startsInDays: 5,
  },
];

// --- Time clock -------------------------------------------------------------
// Every state the time screens show (local/seed.mjs lays these down relative
// to the current week, Granbury time):
//   • employee@: an overtime week last week, approved; this week's finished
//     days; clocked in today. Two weeks ago HR corrected an entry and then
//     reopened the approved week, both with reasons.
//   • fitter@: on a break right now.
//   • trainee@: a shift left open over 12 hours (flagged, never auto-closed).
//   • manager@: their own time last week, not approved (nobody approves
//     their own week).
// Pay rates: a raise in employee@'s history, a rate for fitter@ and the
// manager, and none for trainee@, so the payroll CSV shows blank pay.
export const PAY_RATES = [
  { email: "employee@tidwellwelding.test", dollars: 22, daysAgo: 120 },
  { email: "employee@tidwellwelding.test", dollars: 24, daysAgo: 30 },
  { email: "fitter@tidwellwelding.test", dollars: 28, daysAgo: 90 },
  { email: "manager@tidwellwelding.test", dollars: 32, daysAgo: 200 },
];

/** A day's punches as wall-clock times: [kind, "HH:MM", "HH:MM"]. */
const ordinaryDay = [
  ["shop", "07:00", "11:30"],
  ["break", "11:30", "12:00"],
  ["shop", "12:00", "15:30"],
];
const longDay = [
  ["shop", "06:00", "11:30"],
  ["break", "11:30", "12:00"],
  ["shop", "12:00", "16:30"],
];

// weeksAgo 1 = last week. Days are 0 = Monday … 4 = Friday.
export const PAST_WEEKS = [
  {
    email: "employee@tidwellwelding.test",
    weeksAgo: 1,
    days: [0, 1, 2, 3, 4],
    punches: longDay, // 50 hours: 10 of them overtime
    approve: true,
  },
  {
    email: "employee@tidwellwelding.test",
    weeksAgo: 2,
    days: [0, 1, 2, 3],
    punches: ordinaryDay,
    correct: {
      day: 1,
      from: "06:30",
      // The morning was on the stair job, punched as shop time: the trail
      // shows the move as well as the earlier start.
      moveTo: "Mezzanine stair stringers",
      reason:
        "Started early to load the trailer for the stair job and forgot to clock in.",
    },
    approve: true,
    reopen: "Eli's Tuesday start was corrected after approval.",
  },
  {
    email: "manager@tidwellwelding.test",
    weeksAgo: 1,
    days: [0, 1, 2, 3, 4],
    punches: ordinaryDay,
  },
];

// How-to links for the Resources screen. `people` are role accounts from
// local/owner.mjs, so two people in one role see different lists. Videos and
// PDFs are files, so those are added by hand.
export const RESOURCES = [
  {
    name: "How do I stay safe when it is hot?",
    description: "Water, rest and shade, and the signs of heat illness.",
    topic: "Other",
    url: "https://www.osha.gov/heat",
    roles: ["employee", "manager"],
    people: [],
  },
  {
    name: "What does a welding symbol mean?",
    description: "",
    topic: "Jobs and quotes",
    url: "https://en.wikipedia.org/wiki/Welding_symbol",
    roles: [],
    people: ["fitter@tidwellwelding.test"],
  },
  {
    name: "How do I write a clear quote?",
    description: "What to put in, and what to leave for the job itself.",
    topic: "Jobs and quotes",
    url: "https://www.sba.gov/business-guide",
    roles: [],
    people: [],
  },
];
