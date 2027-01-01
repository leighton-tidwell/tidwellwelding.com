// @ts-check
/**
 * The only script on /admin/w9 (src/app/admin/w9). Answers, the tax number and
 * the password stay in this page's memory. They leave it only in the body of
 * the check and of the signing.
 */

/** @type {(selector: string) => any} */
const find = (selector) => document.querySelector(selector);
const form = find("#form");
const all = find("#all");
const signing = find("#signing");
const signer = find("#signer");
const open = find("#open");
const item2 = find("#item2");
const ITEM_2 = item2.textContent;
const status = find("#status");

/** How long a form and its check count. */
const MINUTES = 30;
const TRY_AGAIN = "That didn't work. Nothing was saved. Try again.";
const OFFICE =
  "You can't finish this task yourself. Call the office and they will sort it out.";
const NOTHING = "Nothing was signed or saved.";

/** @typedef {{
 *   canSign: boolean,
 *   consent: { version: string, text: string } | null,
 *   signed: { signedAt: number } | null,
 *   attempt: { attemptId: string, status: string } | null,
 * }} State */

/** The checked form. What is signed is `body`, exactly as it was checked.
 * @type {{
 *   url: string, body: ReturnType<typeof answers>, proof: string,
 *   opened: boolean, seen: boolean,
 * } | null} */
let checked = null;
/** @type {State["consent"]} */
let consent = null;
/** The try at signing that the server knows. */
let attemptId = "";
/** The signed copy, until the page goes. */
let copy = "";
let saved = true;
/** A call that the person waits for is running. */
let busy = false;
/** When the number goes. */
let until = Infinity;
/** Something was sent to be signed, and the answer isn't known. */
let sent = false;
/** Nothing may be shown or sent any more. */
let over = false;
const gone = new AbortController();

/** @param {string} path @param {object} [body] @param {boolean} [quiet] */
async function call(path, body, quiet) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 60_000);
  gone.signal.addEventListener("abort", () => stop.abort(), { once: true });
  try {
    const response = await fetch(`/admin/w9/${path}`, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      headers: {
        // The admin keeps it here, for this tab only (use-admin-session.ts).
        Authorization: `Bearer ${sessionStorage.getItem("tsws_admin_session")}`,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      redirect: "error",
      signal: stop.signal,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (over) throw new Error("over");
    if (response.status === 401 && !quiet) {
      finish(
        `You need to sign in again. ${sent ? "Then you'll see whether your W-9 was signed." : "What you typed here was not saved."}`,
        true,
      );
      throw new Error("signed out");
    }
    const isPdf =
      response.status === 200 &&
      new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
    return {
      headers: response.headers,
      file: isPdf ? new Blob([bytes], { type: "application/pdf" }) : null,
      /** Anything the server didn't mean to say is no answer.
       * @returns {any} */
      said() {
        const value =
          response.status < 500 && JSON.parse(new TextDecoder().decode(bytes));
        if (!value || typeof value !== "object") throw new Error("no answer");
        return value;
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/** @param {boolean} [quiet] @returns {Promise<State>} */
async function readState(quiet) {
  const state = (await call("state", undefined, quiet)).said();
  const { canSign, consent: words } = state;
  if (canSign !== false && !(canSign === true && words?.text && words.version))
    throw new Error("no state");
  return state;
}

/** Shows only the parts that the answers so far ask for. A part that is hidden
 * is disabled too, which keeps it out of FormData. */
function refresh() {
  for (const part of form.querySelectorAll("[data-when]")) {
    const chosen = [...new FormData(form)].map((pair) => pair.join("="));
    const rules = part.dataset.when.split(" ");
    part.hidden = part.disabled = !chosen.some((each) => rules.includes(each));
  }
}

/** Takes the person to `target`. WebKit doesn't always scroll on focus alone.
 * @param {any} target @param {any} [around] what has to be in view with it */
function go(target, around = target) {
  target.focus({ preventScroll: true });
  around.scrollIntoView({ block: "center" });
}

/** @param {string} message @param {any} [target] */
function say(message, target = status) {
  status.textContent = message;
  go(target, status);
}

/** Only one part of the page is there at a time. @param {string} id */
function show(id) {
  for (const part of document.querySelectorAll(".part")) {
    part.toggleAttribute("hidden", part.id !== id);
  }
  find("#retry").hidden = true;
  status.textContent = "";
  sent = id === "unsure";
  hideNumber();
  const heading = find(`.part:not([hidden]) > h2`);
  if (heading) go(heading);
}

/** @param {string} box @param {string} message @param {any} [within] */
function complain(box, message, within = form) {
  status.textContent = "";
  const place = [...within.querySelectorAll("[data-box]")].find(
    ({ dataset, parentElement }) =>
      !parentElement.closest("[hidden]") &&
      // Line 2 has a box of its own for an LLC.
      (dataset.box === box ||
        (dataset.box === "llcName" && box === "businessName")),
  );
  if (!place) return say(message, within.querySelector("button"));
  const error = place.querySelector(".error");
  error.textContent = message;
  for (const input of place.querySelectorAll("input")) {
    input.setAttribute("aria-invalid", "true");
  }
  go(place.querySelector("input"), place);
  error.scrollIntoView({ block: "nearest" }); // for a box higher than the screen
}

/** @param {any} place */
function forgive(place) {
  for (const error of place.querySelectorAll(".error")) error.textContent = "";
  for (const input of place.querySelectorAll("[aria-invalid]")) {
    input.removeAttribute("aria-invalid");
  }
}

/** What is wrong with the number as it is typed. Which numbers can exist is for
 * the server to say. @param {string} kind @param {string} number */
function numberFault(kind, number) {
  if (!number) return "";
  if (/[\u2010-\u2015\u2212]/.test(number)) {
    return "Use the short dash of the keyboard (-), or leave the dashes out.";
  }
  if (!/^[\d-]*$/.test(number) || number.replaceAll("-", "").length !== 9) {
    return "Type all nine digits.";
  }
  if (kind === "ein") {
    return /^\d\d-?\d{7}$/.test(number)
      ? ""
      : "An employer number has one dash, after the second digit: 00-0000000. You can also leave it out.";
  }
  return /^\d{3}-?\d\d-?\d{4}$/.test(number)
    ? ""
    : "The dashes go like this: 000-00-0000. You can also leave them out.";
}

/** Goes to the first box that isn't right, if there is one.
 * @param {any} within @param {Record<string, string>} [words] */
function stopsAt(within, words = {}) {
  forgive(within);
  const wrong = [...within.elements].find(
    (each) => each.name && each.willValidate && !each.validity.valid,
  );
  if (!wrong) return false;
  complain(
    wrong.name,
    wrong.validity.customError
      ? wrong.validationMessage
      : (words[wrong.name] ?? "This one needs an answer."),
    within,
  );
  return true;
}

/** What the check is asked for: `W9Answers` in tax/w9-form.ts and the number.
 * JSON leaves out what is undefined. */
function answers() {
  const now = new FormData(form);
  /** @param {string} name */
  const text = (name) => String(now.get(name) ?? "").trim() || undefined;
  return {
    answers: {
      name: text("name"),
      businessName: text("businessName") ?? text("llcName"),
      business: { kind: "individual" },
      address: text("address"),
      cityStateZip: text("cityStateZip"),
      numberKind: text("numberKind"),
      crossOutItem2: text("crossOutItem2") === "yes",
    },
    taxNumber: text("taxNumber")?.replace(/\s/g, ""),
  };
}

/** @param {string} tag @param {(string | Node)[]} inside */
function element(tag, ...inside) {
  const made = document.createElement(tag);
  made.append(...inside);
  return made;
}

/** The number of the checked form, hidden until the person asks.
 * @param {string} number */
function numberToShow(number) {
  const ending = `Ends in ${number.replace(/\D/g, "").slice(-4)}`;
  const words = element("span", ending);
  const box = Object.assign(document.createElement("input"), {
    type: "checkbox",
    id: "show-checked",
  });
  box.addEventListener("change", () => {
    words.textContent = box.checked ? number : ending;
    if (box.checked && checked) checked.seen = true;
  });
  const label = element("label", box, "Show the number");
  label.className = "option";
  return [words, label];
}

/** The answers as text, each under its own question. */
function inWords() {
  return [...new FormData(form)].flatMap(([name, value]) => {
    let answer = String(value).trim();
    if (!answer) return [];
    const input = [...form.elements].find(
      (each) =>
        each.name === name && (each.type !== "radio" || each.value === value),
    );
    let question = input.labels[0].textContent;
    if (input.type === "radio") {
      answer = question;
      question = input.closest("fieldset").firstElementChild.textContent;
    }
    const shown = name === "taxNumber" ? numberToShow(answer) : [answer];
    return element("div", element("dt", question), element("dd", ...shown));
  });
}

/** Both boxes that show the number go back to dots. */
function hideNumber() {
  for (const box of [find("#show"), find("#show-checked")]) {
    if (box) box.checked = false;
    box?.dispatchEvent(new Event("change"));
  }
  find("#taxNumber")?.classList.add("dots");
}

/** Throws away the checked form and what was typed to sign it. Nothing can be
 * changed before this. */
function discard() {
  hideNumber();
  if (checked) URL.revokeObjectURL(checked.url);
  checked = null;
  open.removeAttribute("href");
  find("#keep").removeAttribute("href");
  find("dl").replaceChildren();
  signing.reset();
  forgive(signing);
}

/** Leaves nothing of what was typed or made. */
function wipe() {
  discard();
  all.replaceChildren();
  if (copy) URL.revokeObjectURL(copy);
  copy = attemptId = "";
  find("#save").removeAttribute("href");
  consent = null;
  saved = true;
  until = Infinity;
}

/** The end of this page: no more calls, and a late answer changes nothing.
 * @param {string} why @param {boolean} [signIn] */
function finish(why, signIn = false) {
  over = true;
  gone.abort();
  wipe();
  show("end");
  find("#office").hidden = signIn;
  find("#sign-in").hidden = !signIn;
  find("#why").textContent = why;
  go(find("#why"));
}

/** Back to the questions, with every answer still there. */
function change() {
  discard();
  if (!all.childElementCount) {
    all.append(find("#questions").content.cloneNode(true));
    refresh();
  }
  show("form");
}

/** @param {{ canSign: boolean, signed: State["signed"] }} state */
function dated({ canSign, signed }) {
  const at = new Date(signed?.signedAt ?? NaN);
  const place = find("#signed-on");
  place.textContent = Number.isNaN(at.getTime())
    ? ""
    : `Signed on ${at.toLocaleDateString("en-US", { dateStyle: "long", timeZone: place.dataset.zone })}.`;
  find("#another").hidden = !canSign;
  find("#no-other").hidden = canSign;
}

/** It is signed. The copy comes only once. @param {Blob | null} file */
async function done(file) {
  wipe();
  if (file) {
    copy = URL.createObjectURL(file);
    find("#save").href = copy;
    saved = false;
  }
  find("#copy").hidden = !file;
  find("#no-copy").hidden = !!file;
  dated({ canSign: true, signed: null });
  show("done");
  // Without an answer only the date is missing. The copy has to stay.
  try {
    const state = await readState(true);
    if (!find("#done").hidden) dated(state);
  } catch {}
}

/** Where the person is, by what the server knows.
 * @param {boolean} [again] for a new W-9 after a signed one */
async function begin(again = false) {
  if (!again) {
    show("");
    status.textContent = "Opening the form…";
  }
  let state;
  try {
    state = await readState();
  } catch {
    if (over) return;
    if (again) {
      return say(
        "That didn't work. Your signed W-9 is still there. Try again.",
      );
    }
    find("#retry").hidden = false;
    return say(TRY_AGAIN, find("#retry"));
  }
  consent = state.consent;
  if (state.attempt?.status === "pending") {
    attemptId = state.attempt.attemptId;
    return show("unsure");
  }
  if (state.signed && !(again && state.canSign)) {
    if (!copy) {
      find("#copy").hidden = true;
      find("#no-copy").hidden = false;
    }
    dated(state);
    return show("done");
  }
  if (!state.canSign) return finish(OFFICE);
  if (again) {
    wipe();
    consent = state.consent;
  }
  change();
}

form.addEventListener("input", (/** @type {any} */ { target }) => {
  until = Date.now() + MINUTES * 60_000;
  const place = target.closest("[data-box]");
  if (place) forgive(place);
  if (target.id === "show") {
    find("#taxNumber").classList.toggle("dots", !target.checked);
  }
  // A number of one kind is no number of the other.
  if (target.name === "numberKind") {
    find("#taxNumber").value = "";
    forgive(find('[data-box="taxNumber"]'));
  }
  refresh();
});

form.addEventListener("submit", async (/** @type {Event} */ event) => {
  event.preventDefault();
  if (busy) return;
  const body = answers();
  find("#taxNumber").setCustomValidity(
    numberFault(body.answers.numberKind ?? "", body.taxNumber ?? ""),
  );
  if (stopsAt(form)) return;
  const words = inWords();
  // Nothing can be changed until the answer is there, so it is never about
  // older answers.
  busy = all.disabled = true;
  until = Date.now() + MINUTES * 60_000;
  say("Filling in your W-9…");
  /** @type {any} */
  let said = {};
  try {
    const answer = await call("preview", body);
    const { file, headers } = answer;
    const proof = headers.get("W9-Proof");
    const attempt = headers.get("W9-Attempt");
    if (file && proof && attempt) {
      const url = URL.createObjectURL(file);
      checked = { url, body, proof, opened: false, seen: false };
      attemptId = attempt;
      open.href = find("#keep").href = url;
      find("dl").replaceChildren(...words);
      return show("check");
    }
    if (!file) said = answer.said();
  } catch {
    if (over) return;
  } finally {
    busy = all.disabled = false;
  }
  if (refused(said.code)) return;
  if (said.code === "pending") return begin();
  complain(
    said.box,
    said.code === "limited"
      ? "That was too often. Nothing was saved. Try again in 15 minutes, or tomorrow if you have signed three W-9s today."
      : (said.box && said.message) || TRY_AGAIN,
  );
});

/** A refusal that ends it here: nothing is signed, and trying again is no use.
 * @param {string} code */
function refused(code) {
  /** @type {Record<string, string>} */
  const ends = {
    off: `${OFFICE} ${NOTHING}`,
    workType:
      "This W-9 can't be signed because your work type was changed. It isn't signed. Ask the office.",
    notOpen: `This W-9 is no longer one of your open tasks. ${NOTHING} Ask the office.`,
  };
  if (ends[code]) finish(ends[code]);
  return !!ends[code];
}

find("#change").addEventListener("click", () => {
  change();
  go(form.querySelector("input"));
});

open.addEventListener("click", () => {
  if (checked) checked.opened = true;
});

find("#next").addEventListener("click", () => {
  if (!checked) return;
  if (!checked.opened) {
    return say("First open your filled-in W-9 and read it.", open);
  }
  if (!checked.seen) {
    return say(
      "First choose “Show the number” and see that it is right.",
      find("#show-checked"),
    );
  }
  sign();
});

/** The signing of the checked form. @param {string} [message] */
function sign(message) {
  signing.reset();
  forgive(signing);
  find("#consent").textContent = consent?.text ?? "";
  const crossed = element("span", "Crossed out: ");
  crossed.className = "unseen";
  item2.replaceChildren(
    ...(checked?.body.answers.crossOutItem2
      ? [crossed, element("s", ITEM_2)]
      : [ITEM_2]),
  );
  show("sign");
  if (message) say(message);
}

find("#recheck").addEventListener("click", () => {
  signing.reset();
  show("check");
});

signing.addEventListener("input", (/** @type {any} */ { target }) => {
  forgive(target.closest("[data-box]"));
});

signing.addEventListener("submit", async (/** @type {Event} */ event) => {
  event.preventDefault();
  if (busy || !checked || !consent) return;
  const words = {
    agree: "Tick this box to sign here.",
    typedName: "Type your full name.",
    password: "Type your password.",
  };
  if (stopsAt(signing, words)) return;
  const password = find("#password");
  const body = {
    ...checked.body,
    attemptId,
    proof: checked.proof,
    typedName: find("#typedName").value.trim().replace(/\s+/g, " "),
    password: password.value,
    consentVersion: consent.version,
  };
  password.value = "";
  busy = signer.disabled = find("#recheck").disabled = true;
  say("Signing and sending your W-9…");
  sent = true;
  /** @type {any} */
  let said = {};
  try {
    const answer = await call("sign", body);
    if (answer.file) return void done(answer.file);
    said = answer.said();
    sent = false;
  } catch {
    if (over) return;
  } finally {
    busy = signer.disabled = find("#recheck").disabled = false;
  }
  if (refused(said.code)) return;
  switch (said.code ?? (said.box && "box")) {
    case "wrongPassword":
      return complain(
        "password",
        "That isn't your password. Your W-9 isn't signed yet. Try again.",
        signing,
      );
    case "name":
      return complain(
        "typedName",
        "Type your full name yourself, without pasting it, in 100 characters at most. Your W-9 isn't signed yet.",
        signing,
      );
    case "limited":
      return say(
        "That was too often. Your W-9 isn't signed. Try again in 15 minutes, or tomorrow if you have signed three W-9s today.",
      );
    case "consentChanged":
      return consentAgain();
    case "reviewAgain":
      change();
      return say(
        `Your W-9 has to be checked again before you sign it. ${NOTHING}`,
        form.querySelector("button"),
      );
    case "box":
      change();
      return complain(
        said.box,
        `${said.message ?? "Look at this answer again."} ${NOTHING}`,
      );
    case "committed":
      return void done(null);
    case "pending":
      return show("unsure");
    default:
      // It can be signed or not.
      show("unsure");
      return ask();
  }
});

async function consentAgain() {
  try {
    const state = await readState();
    if (!state.canSign) return finish(`${OFFICE} ${NOTHING}`);
    consent = state.consent;
  } catch {
    if (over) return;
    return say("That didn't work. Your W-9 isn't signed. Try again.");
  }
  sign(
    "The text about signing electronically has changed. Read it again. Your W-9 isn't signed yet.",
  );
}

/** Whether the last try at signing was saved. */
async function ask() {
  if (busy) return;
  const button = find("#ask");
  busy = button.disabled = true;
  status.textContent = "Checking…";
  let now = "";
  try {
    now = (await call("status", { attemptId })).said().status;
  } catch {
    if (over) return;
  } finally {
    busy = button.disabled = false;
  }
  if (now === "committed") return void done(null);
  if (now === "ready" && checked) {
    return sign("Your W-9 isn't signed yet. You can send it again.");
  }
  if (now === "failed" || now === "expired" || now === "ready") {
    if (!all.childElementCount) {
      await begin();
      if (!form.hidden) say(`Your W-9 isn't signed. ${NOTHING}`);
      if (!find("#done").hidden) {
        say("Your new W-9 isn't signed. The one from before still counts.");
      }
      return;
    }
    change();
    return say(
      `Your W-9 isn't signed. Check it again, then sign. ${NOTHING}`,
      form.querySelector("button"),
    );
  }
  say("We still can't tell. Wait a minute, then check again.", button);
}
find("#ask").addEventListener("click", ask);

find("#save").addEventListener("click", () => {
  saved = true;
});
find("#new").addEventListener("click", () => {
  if (
    saved ||
    confirm("Go on without saving your copy? The site won't show it again.")
  ) {
    begin(true);
  }
});
find("#retry").addEventListener("click", () => begin());

// Looked at again and again, as a phone that sleeps stops every timer.
function look() {
  if (over || busy || Date.now() < until) return;
  until = Infinity;
  const number = find("#taxNumber");
  const had = checked || number?.value;
  if (number) number.value = "";
  const unsure = !find("#unsure").hidden;
  if (unsure || !had) return discard();
  change();
  complain(
    "taxNumber",
    `Your number was cleared after ${MINUTES} minutes. Type it again, then check your W-9.`,
  );
}
setInterval(look, 1000);

// The sign-in can have ended in another window.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  look();
  if (!over && !busy && find("#done").hidden) readState().catch(() => {});
});

find("#back").addEventListener("click", () => {
  if (history.length > 1) history.back();
  else location.assign("/admin");
});

addEventListener("beforeunload", (event) => {
  if (!saved) event.preventDefault();
});
// A browser can keep a page to show it again on Back or Forward.
addEventListener("pagehide", () => {
  over = true;
  gone.abort();
  wipe();
});
addEventListener("pageshow", ({ persisted }) => {
  if (persisted) location.reload();
});

// Where a phone can't show a PDF, it is saved.
if (navigator.pdfViewerEnabled === false) {
  open.download = find("#keep").download;
  open.textContent = "Save my filled-in W-9, not signed";
  find("#keep").hidden = true;
  find("#after").textContent =
    "Open the file you saved and read it. You can print it from there. It has your whole number in it, so delete it once you have read it.";
}

await begin();

// Makes this file a module for the type check, as it is on the page.
export {};
