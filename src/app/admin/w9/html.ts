import { PHONE_DISPLAY, PHONE_TEL } from "@/lib/business";
import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";

const OFFICE = `<a href="${PHONE_TEL}">${PHONE_DISPLAY}</a>`;

/** One box of the form. A control's name is also the name of its answer, so
 * the script can put a refusal at the right box. */
const text = (name: string, label: string, hint = "", more = "required") => `
<div class="box" data-box="${name}">
  <label for="${name}">${label}</label>
  <p class="hint" id="${name}-hint">${hint}</p>
  <input id="${name}" name="${name}" aria-describedby="${name}-hint ${name}-error"
    maxlength="500" autocomplete="off" ${more}>
  <p class="error" id="${name}-error" role="alert"></p>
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
  <p class="error" id="${name}-error" role="alert"></p>
</fieldset>`;

/** Shown, and part of the answers, only while one of the answers in `rule` is
 * chosen. */
const when = (rule: string, inside: string) =>
  `<fieldset data-when="${rule}">${inside}</fieldset>`;

const stop = (rule: string, words: string) =>
  when(
    rule,
    `<p class="stop" role="alert">${words} Nothing was saved. The office: ${OFFICE}</p>`,
  );

const YES_NO = { yes: "Yes", no: "No" };
const NOT_BLANK = 'required pattern=".*\\S.*"';

const FORM = `
<p>Leaving this page loses what you typed. Nothing is saved until you sign. Answer every question that doesn't say you can leave it empty.</p>
<p>These are the questions on the official form. The IRS explains each line in
<a href="https://www.irs.gov/instructions/iw9" target="_blank" rel="noopener noreferrer">its instructions (new tab)</a>.</p>
${choice(
  "usPerson",
  "Are you a U.S. person?",
  { ...YES_NO, unsure: "Not sure" },
  "The form means a U.S. citizen or a U.S. resident alien.",
)}
${stop("usPerson=no usPerson=unsure", "This form is only for U.S. persons. Stop here and call the office.")}
${when(
  "usPerson=yes",
  choice("who", "Who is this W-9 for?", {
    self: "Myself, or my business that isn't a company (sole proprietor)",
    llc: "My LLC: I'm the only owner and it's taxed as part of my own taxes",
    other: "Something else, such as a corporation, a partnership or a trust",
  }),
)}
${stop("who=other", "The office does this W-9 with you outside the site. Call them.")}
${when(
  "who=self who=llc",
  `
<h2>Name and address</h2>
${text("name", "Line 1. Your name", "Your own name, as on your tax return.", NOT_BLANK)}
${when("who=self", text("businessName", "Line 2. Business name, if different from line 1", "Leave it empty if there is none.", ""))}
${when("who=llc", text("llcName", "Line 2. Your LLC's name", "", NOT_BLANK))}
${text("address", "Line 5. Address", "Number, street, and apartment or suite.", NOT_BLANK)}
${text("cityStateZip", "Line 6. City, state and ZIP code", "", NOT_BLANK)}
<h2>Taxpayer Identification Number</h2>
${choice("numberKind", "Part I. Which number do you give?", { ssn: "Social Security number, or an ITIN", ein: "Employer identification number", none: "I don't have a number yet" }, "For an LLC, give your own number, not the LLC's. An ITIN is a number the IRS gives to people who can't get a Social Security number.")}
${stop("numberKind=none", "This form needs a number. Stop here and call the office.")}
${when(
  "numberKind=ssn numberKind=ein",
  `${text("taxNumber", "Your tax number", "Nine digits. You can leave the dashes out. A Social Security number or ITIN has them like 000-00-0000, an employer number like 00-0000000.", 'required class="dots" inputmode="numeric" autocorrect="off" spellcheck="false"')}
<label class="option"><input type="checkbox" id="show">Show the number</label>
<h2>Backup withholding</h2>
${choice("crossOutItem2", "Part II, item 2. Has the IRS told you that you are currently subject to backup withholding because you didn't report all your interest and dividends?", YES_NO, "“Yes” crosses out item 2 on the form, as the form asks.")}
<button>Check my W-9</button>`,
)}`,
)}`;

/** Part II of the official form, word for word. Nothing else may come between
 * it and the name. */
const CERTIFICATION = `
<h3>Certification</h3>
<p>Under penalties of perjury, I certify that:</p>
<ol>
<li>The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and</li>
<li id="item2">I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and</li>
<li>I am a U.S. citizen or other U.S. person (defined below); and</li>
<li>The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.</li>
</ol>
<p><strong>Certification instructions.</strong> You must cross out item 2 above if you have been notified by the IRS that you are currently subject to backup withholding because you have failed to report all interest and dividends on your tax return. For real estate transactions, item 2 does not apply. For mortgage interest paid, acquisition or abandonment of secured property, cancellation of debt, contributions to an individual retirement arrangement (IRA), and, generally, payments other than interest and dividends, you are not required to sign the certification, but you must provide your correct TIN. See the instructions for Part II, later.</p>
<p><strong>By typing your name and pressing "Sign and send my W-9", you sign this form and make the certification above under penalties of perjury.</strong></p>`;

/** No answer and nothing about anybody is in it. The script shows one part of
 * `main` at a time. */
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
<main>
<button type="button" id="back" class="second">Back</button>
<h1>Form W-9</h1>
<noscript>This form needs JavaScript.</noscript>

<form id="form" class="part" autocomplete="off" novalidate hidden><fieldset id="all"></fieldset></form>

<section id="check" class="part" hidden>
<h2 tabindex="-1">Check your W-9</h2>
<p>This is the official form with your answers. It isn't signed and nobody has it yet. Open it and read it. Leaving this page loses your answers.</p>
<div class="buttons">
<a id="open" class="button" target="_blank" rel="noopener">Open my filled-in W-9</a>
<a id="keep" class="button second" download="W-9 not signed.pdf">Save it, not signed</a>
</div>
<p id="after">It opens in a new tab, where you can print it too. It has your whole number in it, so close that tab once you have read it.</p>
<dl></dl>
<div class="buttons">
<button type="button" id="next">Go on to sign</button>
<button type="button" id="change" class="second">Change my answers</button>
</div>
</section>

<section id="sign" class="part" hidden>
<h2 tabindex="-1">Sign your W-9</h2>
<form id="signing" novalidate><fieldset id="signer">
<h3>Agree to sign electronically</h3>
<div class="box" data-box="agree">
  <p id="consent"></p>
  <label class="option"><input type="checkbox" name="agree" required aria-describedby="agree-error">I agree</label>
  <p class="error" id="agree-error" role="alert"></p>
</div>
<p>Your number is hidden here. To see it again, go back to the check. Once you have signed, this page gives you your copy one time only, so stay here until you have saved it.</p>
${CERTIFICATION}
${text("typedName", "Type your full name", "Your own name, as on your account.", NOT_BLANK)}
${text("password", "Your password", "The one you sign in with here.", 'required type="password" autocomplete="current-password"').replace('autocomplete="off" ', "")}
<button>Sign and send my W-9</button>
</fieldset></form>
<button type="button" id="recheck" class="second">Back to the check</button>
</section>

<section id="unsure" class="part" hidden>
<h2 tabindex="-1">Is your W-9 signed?</h2>
<p>We couldn't confirm your W-9. Check before you sign again.</p>
<button type="button" id="ask">Check now</button>
</section>

<section id="done" class="part" hidden>
<h2 tabindex="-1">Your W-9 is signed</h2>
<p id="signed-on" data-zone="${SHOP_TIME_ZONE}"></p>
<div id="copy">
<a id="save" class="button" download="W-9 signed.pdf">Save my copy</a>
<p>The site won't show this copy again, so save it now. It has your whole number in it, so keep it somewhere private.</p>
</div>
<p id="no-copy">This page can't show a copy of it. Do you need one? Ask the office: ${OFFICE}</p>
<div id="another">
<p>Is something wrong in it, or do you have no copy? Then send a new one. It takes the place of this one.</p>
<button type="button" id="new" class="second">Send a new W-9</button>
</div>
<p id="no-other">You can't send a new W-9 here right now. Call the office and they will sort it out: ${OFFICE}</p>
</section>

<section id="end" class="part" hidden>
<p id="why" tabindex="-1" role="alert"></p>
<p id="office">The office: ${OFFICE}</p>
<a id="sign-in" class="button" href="/admin">Sign in</a>
</section>

<p id="status" role="status" tabindex="-1">Opening the form…</p>
<button type="button" id="retry" hidden>Try again</button>
</main>
<template id="questions">${FORM}</template>
</body>
</html>`;
