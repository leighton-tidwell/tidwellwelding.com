/** One box of the form. A control's name is also the name of its answer, so
 * the script can put a refusal at the right box. */
const text = (name: string, label: string, hint = "", more = "required") => `
<div class="box" data-box="${name}">
  <label for="${name}">${label}</label>
  <p class="hint" id="${name}-hint">${hint}</p>
  <input id="${name}" name="${name}" aria-describedby="${name}-hint ${name}-error"
    maxlength="500" autocomplete="off" ${more}>
  <p class="error" id="${name}-error"></p>
</div>`;

const choice = (name: string, legend: string, options: object, hint = "") => `
<fieldset class="box" data-box="${name}" aria-describedby="${name}-hint ${name}-error">
  <legend>${legend}</legend>
  <p class="hint" id="${name}-hint">${hint}</p>
  ${Object.entries(options)
    .map(
      ([value, label]) =>
        `<label class="option"><input type="radio" name="${name}" value="${value}" required>${label}</label>`,
    )
    .join("")}
  <p class="error" id="${name}-error"></p>
</fieldset>`;

/** Shown, and part of the answers, only while one of the answers in `rule` is
 * chosen. */
const when = (rule: string, inside: string) =>
  `<fieldset data-when="${rule}">${inside}</fieldset>`;

const stop = (rule: string, words: string) =>
  when(rule, `<p class="stop" role="alert">${words}</p>`);

const YES_NO = { yes: "Yes", no: "No" };

const FORM = `
<p>Leaving this page loses what you typed. Nothing is saved until you sign. Answer every question that doesn't say you can leave it empty.</p>
<p>These are the questions on the official form. The IRS explains each line in
<a href="https://www.irs.gov/instructions/iw9" target="_blank" rel="noopener noreferrer">its instructions (new tab)</a>.</p>
${choice(
  "usPerson",
  "Are you a U.S. person?",
  { ...YES_NO, unsure: "Not sure" },
  "The form means a U.S. citizen or U.S. resident alien, a company or partnership formed in the United States or under its laws, an estate that isn't foreign, or a domestic trust.",
)}
${stop("usPerson=no usPerson=unsure", "This form is only for U.S. persons. Stop here and ask the owner. Nothing was saved.")}
${when(
  "usPerson=yes",
  `
<h2>Name and business</h2>
${text("name", "Line 1. Name", "As on your tax return. If one person owns the business and it isn't taxed on its own (a “disregarded entity”), the owner's name goes here and the business name on line 2.", 'required pattern=".*\\S.*"')}
${text("businessName", "Line 2. Business name, if different from line 1", "Leave it empty if there is none.", "")}
${choice(
  "business",
  "Line 3a. Federal tax classification",
  {
    individual: "Individual/sole proprietor",
    cCorporation: "C corporation",
    sCorporation: "S corporation",
    partnership: "Partnership",
    trustOrEstate: "Trust/estate",
    llc: "LLC",
    other: "Other",
  },
  "How the name on line 1 is taxed. If the business has one owner and isn't taxed on its own, choose what the owner is.",
)}
${when("business=llc", choice("business.code", "How is the LLC taxed?", { C: "C corporation", S: "S corporation", P: "Partnership" }, "If the LLC has one owner and isn't taxed on its own, go back to line 3a and choose what the owner is. If the owner is a person, choose “Individual/sole proprietor”. The owner's name goes on line 1 and the LLC's name on line 2."))}
${when("business=other", text("business.text", "What kind is it?", "", 'required pattern=".*\\S.*"'))}
${when(
  "business=partnership business=trustOrEstate business.code=P",
  `<div class="box" data-box="foreignPartners">
  <p id="foreignPartners-hint">Line 3b. The form asks this only if you own a share of the partnership, trust or estate that you give this form to.</p>
  <label class="option"><input type="checkbox" name="foreignPartners" value="yes" aria-describedby="foreignPartners-hint foreignPartners-error">I have foreign partners, owners or beneficiaries</label>
  <p class="error" id="foreignPartners-error"></p>
</div>`,
)}
<h2>Exemptions</h2>
${text("exemptPayeeCode", "Line 4. Exempt payee code, if any", "Most people leave this empty.", "")}
${text("fatcaCode", "Line 4. Exemption from FATCA reporting code, if any", "Most people leave this empty.", "")}
<h2>Address</h2>
${text("address", "Line 5. Address", "Number, street, and apartment or suite.", 'required pattern=".*\\S.*"')}
${text("cityStateZip", "Line 6. City, state and ZIP code", "", 'required pattern=".*\\S.*"')}
<h2>Taxpayer Identification Number</h2>
${choice("numberKind", "Part I. Which number do you give?", { ssn: "Social Security number, or an ITIN", ein: "Employer identification number", none: "I don't have a number yet" }, "If your LLC has one owner and isn't taxed on its own, give the owner's number, not the LLC's. An ITIN is a number the IRS gives to people who can't get a Social Security number.")}
${stop("numberKind=none", "This form needs a number. Stop here and ask the owner. Nothing was saved.")}
${when(
  "numberKind=ssn numberKind=ein",
  `${text("taxNumber", "Your tax number", "Nine digits. The dashes are optional.", 'required class="dots" inputmode="numeric" pattern="\\s*(\\d[\\s\\-]*){9}" autocorrect="off" spellcheck="false"')}
<label class="option"><input type="checkbox" id="show">Show the number</label>`,
)}
<h2>Backup withholding</h2>
${choice("crossOutItem2", "Part II, item 2. Has the IRS told you that you are currently subject to backup withholding because you didn't report all your interest and dividends?", YES_NO, "“Yes” crosses out item 2 on the form, as the form asks.")}
${when(
  "business=cCorporation business=sCorporation business=partnership business=trustOrEstate business=llc business=other",
  choice(
    "maySign",
    "",
    YES_NO,
    "Only someone who may sign for <span data-business></span> can sign this form. You sign with your own name.",
  ),
)}
${stop("maySign=no", "Stop here and ask the owner who should sign. Nothing was saved.")}
<fieldset data-unless="maySign=no numberKind=none"><button>Check my W-9</button></fieldset>`,
)}`;

const PRACTICE = `
<div class="box" data-box="person">
  <label for="person">Made-up person</label>
  <select id="person" name="person" aria-describedby="person-error"></select>
  <p class="error" id="person-error"></p>
</div>
<button>Check my W-9</button>`;

/** No answer and nothing about anybody is in it. Which of the two forms is put
 * on the page is up to the script, once the server has said so. */
export const HTML = `<!doctype html>
<html lang="en-US">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>Form W-9</title>
<link rel="stylesheet" href="/admin/w9.css">
<script type="module" src="/admin/w9.js"></script>
</head>
<body>
<p id="test" hidden><strong>TEST</strong> Practice form. Don't type a real number.</p>
<main>
<button type="button" id="back" class="second">Back</button>
<h1>Form W-9</h1>
<noscript>This form needs JavaScript.</noscript>
<form autocomplete="off" novalidate hidden><fieldset id="all"></fieldset></form>
<p id="status" role="status" tabindex="-1">Opening the form…</p>
<section id="check" hidden>
<h2 tabindex="-1">Check your W-9</h2>
<p>Open the form and read it. It isn't signed and nobody has it yet. Leaving this page loses your answers.</p>
<a id="open" class="button" target="_blank" rel="noopener">Open my filled-in W-9</a>
<p id="after">It opens in a new tab and has your whole number in it. Close that tab once you have read it.</p>
<dl></dl>
<button type="button" id="change" class="second">Change my answers</button>
</section>
</main>
<template id="real">${FORM}</template>
<template id="practice">${PRACTICE}</template>
</body>
</html>`;
