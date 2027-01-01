import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PHONE_TEL } from "@/lib/business";
import { GET } from "./route";

const TOKEN = "ab".repeat(32);
const NUMBER = "900-70-0001"; // Made up.
const CONSENT = { version: "7", text: "I agree to sign this here." };
const SIGNED = { signedAt: Date.UTC(2027, 0, 2, 3) }; // January 1 in Texas.
const TRY_AGAIN = "That didn't work. Nothing was saved. Try again.";
const OFFICE =
  "You can't finish this task yourself. Call the office and they will sort it out.";

type Answer = () => Response | Promise<Response>;
type Call = "state" | "preview" | "sign" | "status";
let server: Record<Call, Answer>;
const asked: { path: Call; init: RequestInit }[] = [];
const sentTo = (path: Call) =>
  asked
    .filter((call) => call.path === path)
    .map(({ init }) => JSON.parse(String(init.body)));

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });
const PROOF = { "W9-Proof": "made up", "W9-Attempt": "try 1" };
const pdf = (headers: HeadersInit = PROOF) =>
  new Response("%PDF-", { headers });
const stateIs = (more = {}) =>
  json({
    canSign: true,
    consent: CONSENT,
    signed: null,
    attempt: null,
    ...more,
  });
const offline = () => Promise.reject(new Error("offline"));
const page = () => GET(new Request("https://shop.example/admin/w9"));

const at = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const byName = (name: string) => at(`form [name="${name}"]`);
const shown = (selector: string) =>
  [...document.querySelectorAll(selector)].some((e) => !e.closest("[hidden]"));
/** The part of the page that is there. */
const part = () =>
  [...document.querySelectorAll(".part:not([hidden])")]
    .map(({ id }) => id)
    .join();
const status = () => at("#status").textContent;
const problem = (box: string) => at(`[data-box="${box}"] .error`).textContent;
const press = (selector: string) => at(selector).click();

function type(name: string, value: string) {
  byName(name).value = value;
  byName(name).dispatchEvent(new Event("input", { bubbles: true }));
}
const choose = (name: string, value: string) =>
  press(`form [name="${name}"][value="${value}"]`);

async function load() {
  document.documentElement.innerHTML = await page().text();
  vi.resetModules();
  await import("../../../../public/admin/w9.js");
}

function fillIn(who = "self") {
  choose("usPerson", "yes");
  choose("who", who);
  type("name", " Bob Example ");
  type("address", "1 Sample St");
  type("cityStateZip", "Sampletown, TX 00000");
  choose("numberKind", "ssn");
  type("taxNumber", NUMBER);
  choose("crossOutItem2", "no");
}

/** Lets every answer that is there arrive. */
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise((done) => setImmediate(done));
};
async function checkIt() {
  at<HTMLFormElement>("#form").requestSubmit();
  await settle();
}
function lookAtIt() {
  press("#open");
  press("#show-checked");
  press("#next");
}
async function toSign() {
  await load();
  fillIn();
  await checkIt();
  lookAtIt();
  expect(part()).toBe("sign");
}
async function signIt() {
  if (!byName("agree").checked) press('[name="agree"]');
  type("typedName", " Bob  Example ");
  type("password", "made-up password");
  at<HTMLFormElement>("#signing").requestSubmit();
  await settle();
}
const NOTHING_LEFT = () => {
  expect(byName("taxNumber")).toBeNull();
  expect(byName("name")).toBeNull();
  expect(byName("typedName").value).toBe("");
  expect(byName("password").value).toBe("");
  expect(at("#open")).not.toHaveAttribute("href");
  expect(at("#keep")).not.toHaveAttribute("href");
  expect(at("dl")).toBeEmptyDOMElement();
};
const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));

beforeEach(() => {
  asked.length = 0;
  server = {
    state: stateIs,
    preview: pdf,
    sign: pdf,
    status: () => json({ status: "pending" }),
  };
  sessionStorage.setItem("tsws_admin_session", TOKEN);
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const path = address.replace("/admin/w9/", "") as Call;
    asked.push({ path, init });
    return server[path]();
  });
  let made = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++made}`);
  URL.revokeObjectURL = vi.fn();
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none.
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide")); // Ends this page's script.
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the W-9 page runs its own script and nothing else", async () => {
  const response = page();
  const policy = response.headers.get("Content-Security-Policy")?.split("; ");
  expect(policy).toEqual([
    "default-src 'none'",
    "script-src shop.example/admin/w9.js",
    "style-src shop.example/admin/w9.css",
    "connect-src shop.example/admin/w9/",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
  ]);
  expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
  expect(response.headers.get("Cross-Origin-Opener-Policy")).toBe(
    "same-origin",
  );
  const words = await response.text();
  expect(words.match(/<script[^>]*>/gi)).toEqual([
    '<script type="module" src="/admin/w9.js">',
  ]);
  expect(words + readFileSync("public/admin/w9.js", "utf8")).not.toMatch(
    /Tell the owner/,
  );
});

test("somebody who can't sign is sent to the office", async () => {
  server.state = () => stateIs({ canSign: false, consent: null });
  await load();
  expect(at("#why")).toHaveTextContent(OFFICE);
  expect(at("#office a")).toHaveAttribute("href", PHONE_TEL);
  expect(shown("#office")).toBe(true);
  expect(shown("#sign-in")).toBe(false);
  expect(byName("taxNumber")).toBeNull();
});

test.each<[string, Answer]>([
  ["is lost", offline],
  ["is an error", () => json({ canSign: false }, 500)],
  ["can't be read", () => new Response("<p>Hello</p>")],
  ["doesn't say whether they can sign", () => json({ consent: CONSENT })],
  ["has nothing to agree to", () => stateIs({ consent: null })],
])(
  "the page can be opened again when the first answer %s",
  async (_, answer) => {
    server.state = answer;
    await load();
    expect(status()).toBe(TRY_AGAIN);
    expect(part()).toBe("");
    server.state = stateIs;
    press("#retry");
    await settle();
    expect(part()).toBe("form");
    expect(shown("#retry")).toBe(false);
  },
);

test.each([
  ["usPerson", "no"],
  ["usPerson", "unsure"],
  ["who", "other"],
  ["numberKind", "none"],
])(
  "%s: %s stops the W-9 and gives the office's number",
  async (name, value) => {
    await load();
    fillIn();
    expect(shown("#form button")).toBe(true);
    choose(name, value);
    expect(shown("#form button")).toBe(false);
    expect(shown('[name="taxNumber"]')).toBe(false);
    const stops = [...document.querySelectorAll(".stop")].filter(
      (each) => !each.closest("[hidden]"),
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveTextContent("Nothing was saved.");
    expect(stops[0]?.querySelector("a")).toHaveAttribute("href", PHONE_TEL);
  },
);

test("who it is for is asked before any box to type in", async () => {
  await load();
  expect(shown('[name="who"]')).toBe(false);
  choose("usPerson", "yes");
  expect(shown('[name="who"]')).toBe(true);
  expect(shown("#form input:not([type=radio])")).toBe(false);
});

test("each choice sends what its words say", async () => {
  await load();
  const words = [...document.querySelectorAll("#form [type=radio]")].map(
    (each) => {
      const { name, value, labels } = each as HTMLInputElement;
      return `${name}=${value}: ${labels?.[0]?.textContent}`;
    },
  );
  expect(words).toEqual([
    "usPerson=yes: Yes",
    "usPerson=no: No",
    "usPerson=unsure: Not sure",
    "who=self: Myself, or my business that isn't a company (sole proprietor)",
    "who=llc: My LLC: I'm the only owner and it's taxed as part of my own taxes",
    "who=other: Something else, such as a corporation, a partnership or a trust",
    "numberKind=ssn: Social Security number, or an ITIN",
    "numberKind=ein: Employer identification number",
    "numberKind=none: I don't have a number yet",
    "crossOutItem2=yes: Yes",
    "crossOutItem2=no: No",
  ]);
});

test("the check gets the answers that are on screen and no others", async () => {
  await load();
  fillIn();
  type("businessName", "Sample Works");
  choose("who", "llc");
  await checkIt();
  expect(problem("llcName")).toBe("This one needs an answer.");
  type("llcName", "Sample LLC");
  choose("numberKind", "ein");
  type("taxNumber", "00-0000001");
  choose("crossOutItem2", "yes");
  await checkIt();
  choose("who", "self");
  await checkIt();
  const llc = {
    answers: {
      name: "Bob Example",
      businessName: "Sample LLC",
      business: { kind: "individual" },
      address: "1 Sample St",
      cityStateZip: "Sampletown, TX 00000",
      numberKind: "ein",
      crossOutItem2: true,
    },
    taxNumber: "00-0000001",
  };
  expect(sentTo("preview")).toEqual([
    llc,
    { ...llc, answers: { ...llc.answers, businessName: "Sample Works" } },
  ]);
});

test.each([
  ["self", "address", "address"],
  ["llc", "businessName", "llcName"],
])(
  "a refused answer of %s is shown at its own box: %s",
  async (who, box, at) => {
    server.preview = () => json({ box, message: "This is too long." }, 422);
    await load();
    fillIn(who);
    if (who === "llc") type("llcName", "Sample LLC");
    await checkIt();
    expect(problem(at)).toBe("This is too long.");
    expect(byName(at)).toHaveFocus();
    expect(byName(at)).toHaveAttribute("aria-invalid", "true");
    server.preview = pdf;
    await checkIt();
    expect(problem(at)).toBe("");
    expect(part()).toBe("check");
  },
);

test.each<[string, Answer]>([
  ["is lost", offline],
  ["is an error", () => new Response("%PDF-", { status: 500, headers: PROOF })],
  [
    "isn't a whole answer",
    () => new Response("%PDF-", { status: 206, headers: PROOF }),
  ],
  ["isn't a PDF", () => new Response("<p>Hello</p>", { headers: PROOF })],
  ["has no proof", () => pdf({ "W9-Attempt": "try 1" })],
  ["has no attempt", () => pdf({ "W9-Proof": "made up" })],
  ["says nothing", () => json({}, 422)],
])("a check whose answer %s can be tried again", async (_, answer) => {
  server.preview = answer;
  await load();
  fillIn();
  await checkIt();
  expect(part()).toBe("form");
  expect(status()).toBe(TRY_AGAIN);
  expect(byName("taxNumber").value).toBe(NUMBER);
  server.preview = pdf;
  await checkIt();
  expect(part()).toBe("check");
});

test("too many checks says when to come back", async () => {
  server.preview = () => json({ code: "limited", message: "" }, 429);
  await load();
  fillIn();
  await checkIt();
  expect(status()).toMatch(/15 minutes, or tomorrow/);
});

test("no answer can change while the check runs, and a late one changes nothing", async () => {
  let arrive = (_: Response) => {};
  server.preview = () => new Promise((done) => (arrive = done));
  await load();
  fillIn();
  await checkIt();
  expect(byName("name")).toBeDisabled();
  expect(at("#form button")).toBeDisabled();
  expect(asked.at(-1)?.init.signal?.aborted).toBe(false);
  window.dispatchEvent(new Event("pagehide"));
  expect(asked.at(-1)?.init.signal?.aborted).toBe(true);
  arrive(pdf());
  await settle();
  expect(part()).not.toBe("check");
  NOTHING_LEFT();
});

test.each([
  ["ssn", "900 70 000", "Type all nine digits."],
  ["ssn", "900-700-001", "The dashes go like this: 000-00-0000."],
  ["ssn", "900–70–0001", "Use the short dash of the keyboard (-)"],
  ["ein", "000-00-0001", "An employer number has one dash"],
  ["ein", "00-0000001-", "An employer number has one dash"],
  ["ein", "", "This one needs an answer."],
])("a number (%s) typed as %s isn't sent", async (kind, number, words) => {
  await load();
  fillIn();
  choose("numberKind", "ein");
  // A number of one kind is no number of the other.
  expect(byName("taxNumber").value).toBe("");
  choose("numberKind", kind);
  type("taxNumber", number);
  await checkIt();
  expect(problem("taxNumber")).toContain(words);
  expect(sentTo("preview")).toEqual([]);
  // The same digits without dashes are fine.
  type("taxNumber", " 900 70 0001 ");
  await checkIt();
  expect(sentTo("preview")[0].taxNumber).toBe("900700001");
});

test("the number goes only into the body of the check", async () => {
  await load();
  fillIn();
  await checkIt();
  const digits = /900-?70-?0001/;
  expect(sentTo("preview")[0].taxNumber).toMatch(digits);
  const { init } = asked[1]!;
  expect(init.cache).toBe("no-store");
  expect(init.redirect).toBe("error");
  expect(init.headers).toEqual({
    Authorization: `Bearer ${TOKEN}`,
    "Content-Type": "application/json",
  });
  expect(location.href).not.toMatch(digits);
  expect({ ...sessionStorage }).toEqual({ tsws_admin_session: TOKEN });
  expect({ ...localStorage }).toEqual({});
  expect(document.cookie).toBe("");
});

test("each checked W-9 has to be opened and its number looked at before signing", async () => {
  await load();
  fillIn();
  await checkIt();
  expect(at<HTMLAnchorElement>("#open").href).toBe("blob:1");
  expect(at<HTMLAnchorElement>("#keep").href).toBe("blob:1");
  expect(at("#keep")).toHaveAttribute("download", "W-9 not signed.pdf");
  press("#next");
  expect(status()).toMatch(/^First open/);
  press("#open");
  press("#next");
  expect(status()).toMatch(/^First choose “Show the number”/);
  expect(at("dl")).toHaveTextContent("Ends in 0001");
  expect(at("dl")).not.toHaveTextContent(NUMBER);
  press("#show-checked");
  expect(at("dl")).toHaveTextContent(NUMBER);
  press("#next");
  expect(part()).toBe("sign");
  expect(at("dl")).not.toHaveTextContent(NUMBER);

  press("#recheck");
  press("#change");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
  expect(byName("name").value).toBe(" Bob Example ");
  await checkIt();
  press("#next");
  expect(status()).toMatch(/^First open/);
});

test("what was checked is what gets signed", async () => {
  await toSign();
  byName("name").value = "Somebody Else";
  byName("taxNumber").value = "900-70-0002";
  expect(at("#consent")).toHaveTextContent(CONSENT.text);
  await signIt();
  expect(sentTo("sign")).toEqual([
    {
      ...sentTo("preview")[0],
      attemptId: "try 1",
      proof: "made up",
      typedName: "Bob Example",
      password: "made-up password",
      consentVersion: "7",
    },
  ]);
});

test("signing needs the agreement, a name and a password", async () => {
  await toSign();
  at<HTMLFormElement>("#signing").requestSubmit();
  expect(problem("agree")).toBe("Tick this box to sign here.");
  press('[name="agree"]');
  at<HTMLFormElement>("#signing").requestSubmit();
  expect(problem("agree")).toBe("");
  expect(problem("typedName")).toBe("Type your full name.");
  type("typedName", "Bob Example");
  at<HTMLFormElement>("#signing").requestSubmit();
  expect(problem("password")).toBe("Type your password.");
  expect(sentTo("sign")).toEqual([]);
});

test.each([
  ["no", 0],
  ["yes", 1],
])("item 2 after the answer %s", async (answer, crossed) => {
  await load();
  fillIn();
  choose("crossOutItem2", answer);
  await checkIt();
  lookAtIt();
  expect(document.querySelectorAll("#item2 s")).toHaveLength(crossed);
  expect(at("#item2")).toHaveTextContent(
    /^(Crossed out: )?I am not subject to backup withholding because .* no longer subject to backup withholding; and$/,
  );
});

test("a signed W-9 gives its copy once, and nothing typed stays", async () => {
  await toSign();
  server.state = () => stateIs({ signed: SIGNED });
  await signIt();
  expect(part()).toBe("done");
  expect(at("#signed-on")).toHaveTextContent("Signed on January 1, 2027.");
  expect(at<HTMLAnchorElement>("#save").href).toBe("blob:2");
  expect(at("#save")).toHaveAttribute("download", "W-9 signed.pdf");
  expect(at("#copy")).toHaveTextContent("won't show this copy again");
  expect(shown("#no-copy")).toBe(false);
  NOTHING_LEFT();

  const leaves = () =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(leaves()).toBe(false);
  press("#save");
  expect(leaves()).toBe(true);
});

test.each<[string, Answer]>([
  ["is lost", offline],
  ["says the sign-in ended", () => new Response("", { status: 401 })],
])(
  "the signed copy stays when the answer for its date %s",
  async (_, answer) => {
    await toSign();
    server.state = answer;
    await signIt();
    expect(part()).toBe("done");
    expect(at<HTMLAnchorElement>("#save").href).toBe("blob:2");
  },
);

test.each([
  ["wrongPassword", "password", /isn't your password.*isn't signed yet/],
  ["name", "typedName", /full name.*isn't signed yet/],
])("%s is said at its box", async (code, box, words) => {
  await toSign();
  server.sign = () => json({ code }, 403);
  await signIt();
  expect(problem(box)).toMatch(words);
  expect(byName("password").value).toBe("");
  expect(sentTo("status")).toEqual([]);
  server.sign = pdf;
  await signIt();
  expect(part()).toBe("done");
});

test.each<[string, object, string, RegExp]>([
  ["limited", {}, "sign", /isn't signed. Try again in 15 minutes/],
  ["reviewAgain", {}, "form", /checked again.*Nothing was signed or saved/],
  ["pending", {}, "unsure", /^$/],
  ["committed", {}, "done", /^$/],
])("%s after signing", async (code, more, where, words) => {
  await toSign();
  server.sign = () => json({ code, ...more }, 409);
  await signIt();
  expect(part()).toBe(where);
  expect(status()).toMatch(words);
  expect(sentTo("sign")).toHaveLength(1);
  if (where === "form") expect(byName("name").value).toBe(" Bob Example ");
  if (where === "done") expect(shown("#no-copy")).toBe(true);
});

test("a box refused at signing is shown in the form", async () => {
  await toSign();
  server.sign = () => json({ box: "address", message: "Too long." }, 422);
  await signIt();
  expect(part()).toBe("form");
  expect(problem("address")).toBe("Too long. Nothing was signed or saved.");
});

test("new words to agree to are shown and agreed to again", async () => {
  await toSign();
  server.sign = () => json({ code: "consentChanged" }, 409);
  server.state = () => stateIs({ consent: { version: "8", text: "New." } });
  await signIt();
  expect(part()).toBe("sign");
  expect(at("#consent")).toHaveTextContent("New.");
  expect(byName("agree").checked).toBe(false);
  expect(status()).toMatch(/has changed/);
  server.sign = pdf;
  await signIt();
  expect(sentTo("sign")[1].consentVersion).toBe("8");
});

const NO_FIT =
  "This W-9 can't be signed because your work type was changed. It isn't signed. Ask the office.";
test.each<[Call, string, string]>([
  ["preview", "off", `${OFFICE} Nothing was signed or saved.`],
  ["sign", "off", `${OFFICE} Nothing was signed or saved.`],
  ["preview", "workType", NO_FIT],
  ["sign", "workType", NO_FIT],
  [
    "sign",
    "notOpen",
    "This W-9 is no longer one of your open tasks. Nothing was signed or saved. Ask the office.",
  ],
])("%s: %s ends it and clears everything", async (path, code, words) => {
  server[path] = () => json({ code }, 403);
  await load();
  fillIn();
  await checkIt();
  if (path === "sign") {
    lookAtIt();
    await signIt();
  }
  expect(at("#why").textContent).toBe(words);
  expect(at("#office a")).toHaveAttribute("href", PHONE_TEL);
  NOTHING_LEFT();
});

test.each<[string, Answer]>([
  ["lost", offline],
  ["an error", () => json({ code: "off" }, 500)],
  ["not readable", () => new Response("%PD")],
  ["a code nobody knows", () => json({ code: "other" }, 400)],
])(
  "after an answer that is %s the page asks whether it is signed",
  async (_, answer) => {
    await toSign();
    server.sign = answer;
    await signIt();
    expect(sentTo("status")).toEqual([{ attemptId: "try 1" }]);
    expect(part()).toBe("unsure");
    expect(at("#unsure")).toHaveTextContent(
      "We couldn't confirm your W-9. Check before you sign again.",
    );
    expect(at("main").innerHTML).not.toMatch(/Nothing was signed/);
    expect(status()).toMatch(/still can't tell/);
    // The work type can change afterwards. That says nothing about this one.
    expect(at("#why").textContent).toBe("");
  },
);

test.each([
  ["pending", "unsure", /still can't tell/],
  ["unknown", "unsure", /still can't tell/],
  ["committed", "done", /^$/],
  ["ready", "sign", /isn't signed yet. You can send it again/],
  ["failed", "form", /isn't signed. Check it again/],
  ["expired", "form", /isn't signed. Check it again/],
])("a lost answer that turns out %s", async (now, where, words) => {
  await toSign();
  server.sign = offline;
  await signIt();
  server.status = () => json({ status: now });
  press("#ask");
  await settle();
  expect(part()).toBe(where);
  expect(status()).toMatch(words);
  if (where !== "sign") return;
  server.sign = pdf;
  await signIt();
  expect(sentTo("sign")[1]).toEqual(sentTo("sign")[0]);
});

const NOT_SAVED =
  "You need to sign in again. What you typed here was not saved.";
const WILL_SEE =
  "You need to sign in again. Then you'll see whether your W-9 was signed.";
test.each<[Call, string]>([
  ["state", NOT_SAVED],
  ["preview", NOT_SAVED],
  ["sign", WILL_SEE],
  ["status", WILL_SEE],
])("an ended sign-in found by %s clears everything", async (path, words) => {
  const ended = () => new Response("", { status: 401 });
  if (path === "status") server.sign = offline;
  if (path !== "state") server[path] = ended;
  await load();
  fillIn();
  await checkIt();
  if (path === "state") {
    // Signed out in another window, and back to this one.
    server.state = ended;
    comeBack();
    await settle();
  } else if (path !== "preview") {
    lookAtIt();
    await signIt();
  }
  expect(at("#why").textContent).toBe(words);
  expect(shown("#office")).toBe(false);
  expect(at("#sign-in").getAttribute("href")).toBe("/admin");
  NOTHING_LEFT();
  const before = asked.length;
  comeBack();
  await settle();
  expect(asked).toHaveLength(before);
});

test("a try that is still running blocks another one, also after a reload", async () => {
  server.state = () =>
    stateIs({ attempt: { attemptId: "try 0", status: "pending" } });
  await load();
  expect(part()).toBe("unsure");
  expect(byName("taxNumber")).toBeNull();
  press("#ask");
  await settle();
  expect(sentTo("status")).toEqual([{ attemptId: "try 0" }]);
  server.status = () => json({ status: "failed" });
  server.state = stateIs;
  press("#ask");
  await settle();
  expect(part()).toBe("form");
  expect(status()).toMatch(/isn't signed/);
});

test("somebody who signed can send a new one, and has no old copy here", async () => {
  server.state = () => stateIs({ signed: SIGNED });
  await load();
  expect(part()).toBe("done");
  expect(at("#signed-on")).toHaveTextContent("January 1, 2027");
  expect(shown("#copy")).toBe(false);
  expect(shown("#no-copy")).toBe(true);
  press("#new");
  await settle();
  expect(part()).toBe("form");
  expect(byName("name").value).toBe("");
});

test("somebody who signed still sees it when no new one can be sent", async () => {
  server.state = () =>
    stateIs({ canSign: false, consent: null, signed: SIGNED });
  await load();
  expect(part()).toBe("done");
  expect(shown("#new")).toBe(false);
  expect(at("#no-other a")).toHaveAttribute("href", PHONE_TEL);
  expect(shown("#no-other")).toBe(true);
});

test("a copy that isn't saved isn't thrown away without asking", async () => {
  const sure = vi.fn(() => false);
  vi.stubGlobal("confirm", sure);
  await toSign();
  server.state = () => stateIs({ signed: SIGNED });
  await signIt();
  press("#new");
  await settle();
  expect(part()).toBe("done");
  sure.mockReturnValue(true);
  press("#new");
  await settle();
  expect(part()).toBe("form");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:2");
});

const MINUTE = 60_000;
async function wait(minutes: number) {
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
}
const CLEARED = /cleared after 30 minutes/;

test.each<[string, () => Promise<void>]>([
  ["typed and never checked", async () => {}],
  ["with the number shown", async () => press("#show")],
  [
    "after a refused check",
    async () => {
      server.preview = () => json({ box: "address", message: "No." }, 422);
      await checkNow();
    },
  ],
  [
    "after a failed check",
    async () => {
      server.preview = offline;
      await checkNow();
    },
  ],
  ["after a check", () => checkNow()],
  [
    "after changing the answers",
    async () => {
      await checkNow();
      press("#change");
    },
  ],
  [
    "while signing",
    async () => {
      await checkNow();
      lookAtIt();
      type("password", "made-up password");
    },
  ],
])("an old form asks for the number again: %s", async (_, before) => {
  vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "Date"] });
  await load();
  fillIn();
  await before();
  await wait(29);
  expect(byName("taxNumber").value).toBe(NUMBER);
  await wait(1.1);
  expect(byName("taxNumber").value).toBe("");
  expect(byName("taxNumber")).toHaveClass("dots");
  expect(at("#show").checked).toBe(false);
  expect(byName("password").value).toBe("");
  expect(at("#open")).not.toHaveAttribute("href");
  expect(part()).toBe("form");
  expect(problem("taxNumber")).toMatch(CLEARED);
  expect(byName("name").value).toBe(" Bob Example ");
});
async function checkNow() {
  at<HTMLFormElement>("#form").requestSubmit();
  await vi.advanceTimersByTimeAsync(0);
  await settle();
}

test("typing keeps a form from getting old, and sleep doesn't", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "Date"] });
  await load();
  fillIn();
  await wait(29);
  type("address", "2 Sample St");
  await wait(29);
  expect(byName("taxNumber").value).toBe(NUMBER);
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  comeBack();
  expect(byName("taxNumber").value).toBe("");
});
