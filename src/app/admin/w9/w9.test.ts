import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "./route";

const TOKEN = "ab".repeat(32);
const NUMBER = "900-70-0001"; // Made up.

const asked: { path: string; init: RequestInit }[] = [];
let state: Response;
let preview: () => Response | Promise<Response>;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });
const pdf = () =>
  new Response("%PDF-", {
    headers: { "Content-Type": "application/pdf", "W9-Proof": "made up" },
  });
const page = () => GET(new Request("https://shop.example/admin/w9"));

const byName = (name: string) =>
  document.querySelector<HTMLInputElement>(`form [name="${name}"]`)!;
const shown = (part: Element | null) =>
  !!part && !part.closest("[hidden]") && !part.closest("template");
const status = () => document.querySelector("#status")!.textContent;
const problem = (box: string) =>
  document.querySelector(`[data-box="${box}"] .error`)!.textContent;

function type(name: string, value: string) {
  byName(name).value = value;
  byName(name).dispatchEvent(new Event("input", { bubbles: true }));
}
const choose = (name: string, value: string) =>
  document
    .querySelector<HTMLInputElement>(`form [name="${name}"][value="${value}"]`)!
    .click();

async function load() {
  document.documentElement.innerHTML = await page().text();
  vi.resetModules();
  await import("../../../../public/admin/w9.js");
}

function fillIn() {
  choose("usPerson", "yes");
  type("name", " Bob Example ");
  choose("business", "individual");
  type("address", "1 Sample St");
  type("cityStateZip", "Sampletown, TX 00000");
  choose("numberKind", "ssn");
  type("taxNumber", NUMBER);
  choose("crossOutItem2", "no");
}

async function checkIt() {
  document.querySelector("form")!.requestSubmit();
  await vi.waitFor(() => expect(status()).not.toMatch(/Filling/));
}

beforeEach(() => {
  asked.length = 0;
  state = json({ canSign: true, test: false });
  preview = pdf;
  sessionStorage.setItem("tsws_admin_session", TOKEN);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    asked.push({ path, init });
    return path.endsWith("/state") ? state : preview();
  });
  URL.createObjectURL = vi.fn(() => "blob:checked");
  URL.revokeObjectURL = vi.fn();
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none.
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the W-9 page runs its own script and nothing else", async () => {
  const response = page();
  const policy = response.headers.get("Content-Security-Policy");
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("script-src shop.example/admin/w9.js;");
  expect(policy).toContain("connect-src shop.example/admin/w9/;");
  expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
  expect(response.headers.get("Cross-Origin-Opener-Policy")).toBe(
    "same-origin",
  );
  expect((await response.text()).match(/<script[^>]*>/gi)).toEqual([
    '<script type="module" src="/admin/w9.js">',
  ]);
});

test.each([
  ["signing is off", () => json({ canSign: false })],
  ["the server refuses", () => json({ canSign: true, test: false }, 500)],
  ["there is no server for it yet", () => new Response("", { status: 404 })],
  ["it isn't said whether this is a test", () => json({ canSign: true })],
  ["a test comes without people", () => json({ canSign: true, test: true })],
  [
    "a test has nobody in it",
    () => json({ canSign: true, test: true, people: [] }),
  ],
])("no W-9 box is on the page when %s", async (_, answer) => {
  state = answer();
  await load();
  expect(status()).toBe("W-9s can't be signed right now. Tell the owner.");
  expect(shown(document.querySelector("form"))).toBe(false);
  expect(byName("taxNumber")).toBeNull();
});

test("a practice W-9 takes a made-up person and has no box to type in", async () => {
  state = json({
    canSign: true,
    test: true,
    people: [{ id: "sole", label: "Bob Example, sole proprietor" }],
  });
  await load();
  expect(shown(document.querySelector("#test"))).toBe(true);
  expect(document.querySelectorAll("form input")).toHaveLength(0);
  await checkIt();
  expect(asked[1]?.init.body).toBe('{"person":"sole"}');
  expect(shown(document.querySelector("#test"))).toBe(true);
  expect(document.querySelector("dl")).toHaveTextContent("sole proprietor");
});

test.each(["no", "unsure"])(
  "a U.S. person answer of %s stops the W-9",
  async (answer) => {
    await load();
    fillIn();
    choose("usPerson", answer);
    expect(shown(byName("name"))).toBe(false);
    expect(shown(document.querySelector("form button"))).toBe(false);
    expect([...document.querySelectorAll(".stop")].filter(shown)).toHaveLength(
      1,
    );
  },
);

test("the W-9 asks only what goes with the kind of business", async () => {
  await load();
  fillIn();
  expect(shown(byName("business.code"))).toBe(false);
  expect(shown(byName("foreignPartners"))).toBe(false);

  choose("business", "llc");
  choose("business.code", "P");
  choose("foreignPartners", "yes");
  choose("business", "other");
  type("business.text", "Club");
  choose("maySign", "yes");
  await checkIt();
  // What was chosen for the LLC doesn't go along.
  expect(JSON.parse(String(asked[1]?.init.body))).toEqual({
    answers: {
      name: "Bob Example",
      business: { kind: "other", text: "Club" },
      foreignPartners: false,
      address: "1 Sample St",
      cityStateZip: "Sampletown, TX 00000",
      numberKind: "ssn",
      crossOutItem2: false,
    },
    taxNumber: NUMBER,
  });
});

test("every answer goes along to the check", async () => {
  await load();
  fillIn();
  type("businessName", "Sample Works");
  choose("business", "llc");
  choose("business.code", "P");
  choose("foreignPartners", "yes");
  type("exemptPayeeCode", "5");
  type("fatcaCode", "A");
  choose("numberKind", "ein");
  type("taxNumber", "00-0000001");
  choose("crossOutItem2", "yes");
  choose("maySign", "yes");
  await checkIt();
  expect(JSON.parse(String(asked[1]?.init.body))).toEqual({
    answers: {
      name: "Bob Example",
      businessName: "Sample Works",
      business: { kind: "llc", code: "P" },
      foreignPartners: true,
      exemptPayeeCode: "5",
      fatcaCode: "A",
      address: "1 Sample St",
      cityStateZip: "Sampletown, TX 00000",
      numberKind: "ein",
      crossOutItem2: true,
    },
    taxNumber: "00-0000001",
  });
});

test("whether someone may sign is asked again after another name", async () => {
  await load();
  fillIn();
  choose("business", "trustOrEstate");
  expect(document.querySelector('[data-box="maySign"]')).toHaveTextContent(
    "May you sign for this trust or estate?",
  );
  choose("maySign", "no");
  expect(shown(document.querySelector("form button"))).toBe(false);
  choose("maySign", "yes");
  type("name", "Sample Trust");
  await checkIt();
  expect(problem("maySign")).toBe("This one needs an answer.");
  expect(asked).toHaveLength(1);
});

test("a refused answer is shown at its own box", async () => {
  preview = () => json({ box: "address", message: "This is too long." }, 422);
  await load();
  fillIn();
  await checkIt();
  expect(problem("address")).toBe("This is too long.");
  expect(byName("address")).toHaveFocus();
  expect(byName("address")).toHaveAttribute("aria-invalid", "true");
  expect(byName("taxNumber").value).toBe(NUMBER);
});

test("a refusal for a box that isn't shown is said under the button", async () => {
  preview = () => json({ box: "business.code", message: "Choose one." }, 422);
  await load();
  fillIn();
  await checkIt();
  expect(status()).toBe("Choose one.");
  expect(document.querySelector("form button")).toHaveFocus();
});

test.each([
  ["is lost", () => Promise.reject(new Error("offline"))],
  [
    "isn't a PDF",
    () => new Response("<p>Hello</p>", { headers: { "W9-Proof": "made up" } }),
  ],
  [
    "has no proof",
    () =>
      new Response("%PDF-", { headers: { "Content-Type": "application/pdf" } }),
  ],
  ["has no box", () => json({}, 422)],
])("a check whose answer %s can be tried again", async (_, answer) => {
  preview = answer;
  await load();
  fillIn();
  await checkIt();
  expect(status()).toBe("That didn't work. Nothing was saved. Try again.");
  expect(document.querySelector("form button")).toHaveFocus();
  expect(byName("taxNumber").value).toBe(NUMBER);
  preview = pdf;
  await checkIt();
  expect(shown(document.querySelector("#check"))).toBe(true);
});

test("changing an answer throws away the checked W-9", async () => {
  await load();
  fillIn();
  await checkIt();
  const link = document.querySelector<HTMLAnchorElement>("#open")!;
  expect(link.href).toBe("blob:checked");
  // Nothing to change while a checked form is there.
  expect(shown(byName("name"))).toBe(false);

  document.querySelector<HTMLElement>("#change")!.click();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:checked");
  expect(link).not.toHaveAttribute("href");
  expect(shown(document.querySelector("#check"))).toBe(false);
  expect(byName("name").value).toBe(" Bob Example ");
  expect(document.querySelector("dl")).toBeEmptyDOMElement();
});

test("no answer can change while the check runs", async () => {
  let finish = (_: Response) => {};
  preview = () => new Promise((done) => (finish = done));
  await load();
  fillIn();
  document.querySelector("form")!.requestSubmit();
  expect(byName("name")).toBeDisabled();
  expect(document.querySelector("form button")).toBeDisabled();
  expect(document.querySelector("#status")).toHaveFocus();
  finish(pdf());
  await vi.waitFor(() =>
    expect(shown(document.querySelector("#check"))).toBe(true),
  );
});

test("a check is thrown away after 30 minutes, also on a phone that slept", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
  // The time runs from sending, and this answer takes 40 seconds.
  preview = () => {
    vi.setSystemTime(Date.now() + 40_000);
    return pdf();
  };
  await load();
  fillIn();
  const show = document.querySelector<HTMLInputElement>("#show")!;
  show.click();
  expect(byName("taxNumber")).not.toHaveClass("dots");
  document.querySelector("form")!.requestSubmit();
  await vi.advanceTimersByTimeAsync(29 * 60_000);
  expect(shown(document.querySelector("#check"))).toBe(true);
  vi.setSystemTime(Date.now() + 30_000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(shown(document.querySelector("#check"))).toBe(false);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:checked");
  expect(status()).toMatch(/Check your W-9 again/);
  expect(document.querySelector("form button")).toHaveFocus();
  expect(byName("taxNumber").value).toBe(NUMBER);
  // Nobody may be there now to see the number.
  expect(byName("taxNumber")).toHaveClass("dots");
  expect(show.checked).toBe(false);
});

test("a tax number may have spaces, and another kind needs another number", async () => {
  await load();
  fillIn();
  type("taxNumber", " 900 70 000");
  await checkIt();
  expect(problem("taxNumber")).toBe("Type all nine digits.");
  choose("numberKind", "ein");
  expect(problem("taxNumber")).toBe("");
  choose("numberKind", "ssn");
  type("taxNumber", " 900 70 0001 ");
  await checkIt();
  expect(JSON.parse(String(asked[1]?.init.body)).taxNumber).toBe("900700001");

  document.querySelector<HTMLElement>("#change")!.click();
  choose("numberKind", "ein");
  await checkIt();
  expect(problem("taxNumber")).toBe("This one needs an answer.");
  expect(asked).toHaveLength(2);
});

test("the tax number goes only into the body of the check", async () => {
  await load();
  fillIn();
  await checkIt();
  const digits = /900-?70-?0001/;
  expect(String(asked[1]?.init.body)).toMatch(digits);
  expect(asked[1]?.path).toBe("/admin/w9/preview");
  expect(asked.map(({ init }) => init.cache)).toEqual(["no-store", "no-store"]);
  expect(asked[1]?.init.redirect).toBe("error");
  expect(asked[1]?.init.headers).toEqual({
    Authorization: `Bearer ${TOKEN}`,
    "Content-Type": "application/json",
  });
  expect(location.href).not.toMatch(digits);
  expect({ ...sessionStorage }).toEqual({ tsws_admin_session: TOKEN });
  expect({ ...localStorage }).toEqual({});
  expect(document.cookie).toBe("");
  expect(document.querySelector("#check")).toHaveTextContent("Ends in 0001");
  expect(document.querySelector("#check")).not.toHaveTextContent(digits);

  window.dispatchEvent(new Event("pagehide"));
  expect(byName("taxNumber")).toBeNull();
});
