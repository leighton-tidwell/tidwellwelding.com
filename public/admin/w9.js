// @ts-check
/**
 * The only script on /admin/w9 (src/app/admin/w9). Answers and the tax number
 * stay in this page's memory. They leave it only in the body of the check.
 */

/** @type {(selector: string) => any} */
const find = (selector) => document.querySelector(selector);
const form = find("form");
const all = find("#all");
const check = find("#check");
const open = find("#open");
const status = find("#status");

/** The server's proof is good for as long. */
const MINUTES = 30;

/** @param {string} path @param {RequestInit} [init] */
async function call(path, init) {
  // The admin keeps it here, for this tab only (use-admin-session.ts).
  const token = sessionStorage.getItem("tsws_admin_session");
  return await fetch(`/admin/w9/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
}

/** `test: true` is for made-up people only, and only a plain `false` may bring
 * the real form. Anything else counts as off.
 * @returns {Promise<{ test: boolean, people: { id: string, label: string }[] }>} */
async function readState() {
  const response = await call("state");
  const { canSign, test, people = [] } = await response.json();
  // Said first: a test shows it, whatever else is wrong.
  find("#test").hidden = test !== true;
  const known = test === false || (test === true && people.length > 0);
  if (!response.ok || canSign !== true || !known) throw new Error("off");
  return { test, people };
}

/** The filled-in form with the server's proof of what was checked, or why
 * there is none.
 * @param {object} body
 * @returns {Promise<{ file: Blob, proof: string } | { box: string, message: string }>} */
async function askCheck(body) {
  const response = await call("preview", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (response.status === 422) return await response.json();
  const proof = response.headers.get("W9-Proof");
  const file = await response.blob();
  if (!response.ok || !proof || file.type !== "application/pdf") {
    throw new Error("no form");
  }
  return { file, proof };
}

/** Shows only the parts that the answers so far ask for. A part that is hidden
 * is disabled too, which keeps it out of FormData. */
function refresh() {
  for (const part of form.querySelectorAll("[data-when], [data-unless]")) {
    const chosen = [...new FormData(form)].map((pair) => pair.join("="));
    const { when, unless } = part.dataset;
    const rules = (when ?? unless).split(" ");
    const holds = chosen.some((each) => rules.includes(each));
    part.hidden = part.disabled = holds === (when === undefined);
  }
  const now = new FormData(form);
  const legend = find('[data-box="maySign"] legend');
  if (!legend) return;
  legend.textContent =
    now.get("business") === "trustOrEstate"
      ? "May you sign for this trust or estate?"
      : "May you sign for this business?";
  find("[data-business]").textContent =
    String(now.get("name") ?? "").trim() || "the business";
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

/** @param {string} box @param {string} message */
function complain(box, message) {
  status.textContent = "";
  const place = [...form.querySelectorAll("[data-box]")].find(
    (each) => each.dataset.box === box && !each.closest("[hidden]"),
  );
  if (!place) return say(message, form.querySelector("button"));
  const error = place.querySelector(".error");
  error.textContent = message;
  for (const input of place.querySelectorAll("input, select")) {
    input.setAttribute("aria-invalid", "true");
  }
  go(place.querySelector("input, select"), place);
  error.scrollIntoView({ block: "nearest" }); // for a box higher than the screen
}

/** @param {any} place */
function forgive(place) {
  for (const error of place.querySelectorAll(".error")) error.textContent = "";
  for (const input of place.querySelectorAll("[aria-invalid]")) {
    input.removeAttribute("aria-invalid");
  }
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
      businessName: text("businessName"),
      business: {
        kind: text("business"),
        code: text("business.code"),
        text: text("business.text"),
      },
      foreignPartners: now.has("foreignPartners"),
      exemptPayeeCode: text("exemptPayeeCode"),
      fatcaCode: text("fatcaCode"),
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
    if (input.type === "checkbox") answer = "Yes";
    if (input.type === "select-one") answer = input.selectedOptions[0].text;
    if (name === "taxNumber") {
      answer = `Ends in ${answer.replace(/\D/g, "").slice(-4)}. The whole number is in the form.`;
    }
    return element("div", element("dt", question), element("dd", answer));
  });
}

/** The checked form. Signing needs its proof.
 * @type {{ url: string, proof: string, until: number } | null} */
let checked = null;

/** Throws away the checked form. Nothing can be changed before this. The number
 * comes back as dots, as the page may do this with nobody there. */
function discard() {
  if (checked) URL.revokeObjectURL(checked.url);
  checked = null;
  open.removeAttribute("href");
  find("dl").replaceChildren();
  check.hidden = true;
  const show = find("#show");
  if (!show) return;
  show.checked = false;
  find("#taxNumber").classList.add("dots");
}

form.addEventListener("input", (/** @type {any} */ { target }) => {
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
  // Another name or kind is another question.
  if (["name", "business"].includes(target.name)) {
    for (const input of form.querySelectorAll("[name=maySign]")) {
      input.checked = false;
    }
  }
  refresh();
});

form.addEventListener("submit", async (/** @type {Event} */ event) => {
  event.preventDefault();
  forgive(form);
  const wrong = [...form.elements].find(
    (each) => each.name && each.willValidate && !each.validity.valid,
  );
  if (wrong) {
    const digits = wrong.name === "taxNumber" && wrong.value;
    complain(
      wrong.name,
      digits ? "Type all nine digits." : "This one needs an answer.",
    );
    return;
  }
  const person = find("#person");
  const body = person ? { person: person.value } : answers();
  const words = inWords();
  // Nothing can be changed until the answer is there, so it is never about
  // older answers.
  all.disabled = true;
  const until = Date.now() + MINUTES * 60_000;
  say("Filling in your W-9…");
  let refusal = { box: "", message: "" };
  try {
    const result = await askCheck(body);
    if ("file" in result) {
      const url = URL.createObjectURL(result.file);
      checked = { url, proof: result.proof, until };
      open.href = url;
      find("dl").replaceChildren(...words);
      form.hidden = true;
      check.hidden = false;
      status.textContent = "";
      go(check.querySelector("h2"));
      return;
    }
    refusal = result;
  } catch {
    // Said below, without the error itself.
  } finally {
    all.disabled = false;
  }
  complain(
    refusal.box,
    refusal.message || "That didn't work. Nothing was saved. Try again.",
  );
});

function change() {
  discard();
  form.hidden = false;
}
find("#change").addEventListener("click", () => {
  change();
  go(form.querySelector("input, select"));
});

// Looked at again and again, as a phone that sleeps stops every timer.
setInterval(() => {
  if (!checked || Date.now() < checked.until) return;
  change();
  say(
    `This check is more than ${MINUTES} minutes old. Check your W-9 again.`,
    form.querySelector("button"),
  );
}, 1000);

find("#back").addEventListener("click", () => {
  if (history.length > 1) history.back();
  else location.assign("/admin");
});

// A browser can keep a page to show it again on Back or Forward.
addEventListener("pagehide", () => {
  discard();
  all.replaceChildren();
});
addEventListener("pageshow", ({ persisted }) => {
  if (persisted) location.reload();
});

// Where a phone can't show a PDF, it is saved.
if (navigator.pdfViewerEnabled === false) {
  open.download = "W-9 to check.pdf";
  open.textContent = "Save my filled-in W-9";
  find("#after").textContent =
    "The file you save has your whole number in it. Delete it once you have read it.";
}

try {
  const { test, people } = await readState();
  all.append(find(test ? "#practice" : "#real").content.cloneNode(true));
  for (const { id, label } of people) {
    find("#person")?.append(new Option(label, id));
  }
  refresh();
  status.textContent = "";
  form.hidden = false;
} catch {
  status.textContent = "W-9s can't be signed right now. Tell the owner.";
}

// Makes this file a module for the type check, as it is on the page.
export {};
