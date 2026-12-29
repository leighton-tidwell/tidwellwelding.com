import { type Infer, v } from "convex/values";
import { PHONE_DISPLAY } from "../src/lib/business";
import type { Estimate } from "./estimate";
import { LINK_HOURS, type LinkPurpose } from "./lib/accountLinks";
import { SHOP_TIME_ZONE } from "./lib/timesheet";

/** HTML-escape user-supplied text before it goes into an email body. */
export function esc(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Invisible marks that change text direction, so text can read as something
 * other than what was typed. */
export const DIRECTION_MARKS =
  /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Strip control characters, line breaks and direction marks so user text is
 * safe in a subject. */
export function headerSafe(input: string, max = 80): string {
  return (
    input
      .replace(DIRECTION_MARKS, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
      .trim()
      .slice(0, max)
  );
}

/** Text on one line, each line break as " / ", so that nothing typed into the
 * quote form can pass for a line of its own in a plain-text email. Blank lines,
 * also at the start and end, are left out. */
const oneLine = (input: string): string =>
  input
    .split(/[\r\n\v\f\u0085\u2028\u2029]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" / ");

export function isEmail(input: string): boolean {
  return input.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input);
}

/** An extension at the end of a phone number: "ext 12", "extension 12", "x12",
 * "#12", ", 12" or ";12". */
const EXTENSION = /(?:ext(?:ension|n)?|[x#,;])[\s.:=]*\d+\D*$/i;

/** A number with a country code other than 1: "+52 55 1234 5678". */
const FOREIGN = /^[^\d+]*\+\D*[02-9]/;

/** The phone without its extension, or as given when it has none. Too few
 * digits before the mark is not a number on its own ("817x555x0142"): fewer
 * than 7 after any leading US 1, or 9 with another country's code. */
function withoutExtension(phone: string): string {
  const number = phone.replace(EXTENSION, "");
  const digits = number.replace(/\D/g, "").replace(/^1/, "");
  return digits.length < (FOREIGN.test(phone) ? 9 : 7) ? phone : number;
}

/** A whole US number at the start of the text, in its groups of 3, 3 and 4, and
 * nothing more of a number run into it. Digits after a gap are an extension.
 *
 * A "+" with no 1 after it is a slip only for the North Texas area codes below,
 * and only with ten digits. It is a list because grouping cannot tell: "+604 261
 * 1234" is in Malaysia. 469 and 254 are left out, as ten digits after a "+" that
 * start with them can be a real number in Sweden or Kenya. */
const US_NUMBER =
  /^[^\d+]*(?:(?:\+\D*)?1\D*|\+\D*(?=(?:214|682|817|940|945|972)\D*[2-9](?:\D*\d){6}\D*$))?([2-9]\d{2})\D*(\d{3})\D*(\d{4})(?!\d)/;

/** Only digits and the marks people put between them, "817x555x0142" too. */
const ONLY_NUMBER = /^(?:\dx(?=\d)|[\d\s()+.,/\u2010-\u2015\u2212-])*$/i;

/** The digits to dial, without an extension or a leading US 1. Another
 * country's number keeps its "+", which it cannot be dialed without, and loses
 * the "(0)" that is only dialed inside that country. */
export function phoneDigits(phone: string): string {
  // As in `formatPhone`, so the number shown is the one dialed.
  const typed = phone.replace(DIRECTION_MARKS, "");
  const number = withoutExtension(typed);
  const us = US_NUMBER.exec(number);
  if (us) return us.slice(1).join("");
  if (FOREIGN.test(typed)) {
    return `+${number.replace(/\(\s*0\s*\)/, "").replace(/\D/g, "")}`;
  }
  const digits = number.replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("1")
    ? digits.slice(1)
    : digits;
}

/** The line a phone reaches: the number `phoneDigits` dials, and the digits typed
 * after it, which are its extension. Those stay apart where they were typed
 * apart, so "x1 after 2" is not extension 12. Null when the text does not start
 * with a whole number, so that two phones are never taken for one on a guess: a
 * US number needs its area code, another country's its "+" and nine digits. */
export function phoneLine(
  phone: string,
): { number: string; extension: string } | null {
  const typed = phone.replace(DIRECTION_MARKS, "");
  const rest = withoutExtension(typed);
  const us = US_NUMBER.exec(rest)?.[0];
  // An extension still there follows too few digits: "+49 5551 ext 12345".
  if (!us && (!FOREIGN.test(rest) || EXTENSION.test(rest))) return null;
  const whole = us ?? rest;
  const number = phoneDigits(phone);
  // Any mark may stand between the digits, but a word, "#", "," or ";" there can
  // start an extension of a number cut short: "817-555 ext 1234".
  const between = whole.replace(/^[^\d+]*/, "").replace(/(\d)x(?=\d)/gi, "$1");
  if (number.length < 10 || /[\p{L}#,;]/u.test(between)) return null;
  const after = typed.slice(whole.length).match(/\d+/g) ?? [];
  return { number, extension: after.join(" ") };
}

/** A `tel:` link that dials the number. An extension is left out, since phone
 * apps differ in how they take one; `formatPhone` still shows it. */
export function telHref(phone: string): string {
  return `tel:${phoneDigits(phone)}`;
}

/** The phone as printed. Only a US number with nothing else typed is laid out;
 * any other text stays as it was typed, less marks that could make it read as
 * another number. */
export function formatPhone(phone: string): string {
  const typed = phone.replace(DIRECTION_MARKS, "");
  const us = US_NUMBER.exec(typed);
  return us && us[0] === typed.trimEnd() && ONLY_NUMBER.test(typed)
    ? `(${us[1]}) ${us[2]}-${us[3]}`
    : typed;
}

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

export type QuotePayload = {
  requestId: string;
  name: string;
  company?: string;
  phone: string;
  email?: string;
  job: {
    type: string;
    material?: string;
    desc: string;
    dims?: string;
    thickness?: string;
    quantity?: string;
    timeline?: string;
    location?: string;
    compQuote?: string;
    photoNames?: string[];
  };
  estimate?: Estimate;
  // Download links for uploaded CNC files. Owner email only.
  files?: { name: string; url: string }[];
  // Download link for the other shop's quote. Owner email only.
  competitorFile?: { name: string; url: string };
  slot: string;
};

const DISCLAIMER =
  "An AI drafted these numbers from your description. They are not the final quote and can change once Eric sees the job. He confirms every number before work starts.";

type Field = { label: string; value: string; href?: string };

function contactFields(q: QuotePayload): Field[] {
  const out: Field[] = [{ label: "Name", value: q.name }];
  if (q.company) out.push({ label: "Company", value: q.company });
  out.push({ label: "Phone", value: formatPhone(q.phone) });
  if (q.email) out.push({ label: "Email", value: q.email });
  return out;
}

/** Job lines. The owner copy adds the competitor quote download link. */
function jobFields(q: QuotePayload, owner = false): Field[] {
  const j = q.job;
  const out: Field[] = [{ label: "Job type", value: j.type }];
  if (j.material) out.push({ label: "Material", value: j.material });
  out.push({ label: "Description", value: j.desc });
  if (j.dims) out.push({ label: "Dimensions", value: j.dims });
  if (j.thickness) out.push({ label: "Thickness", value: j.thickness });
  if (j.quantity) out.push({ label: "Quantity", value: j.quantity });
  if (j.timeline) out.push({ label: "Timeline", value: j.timeline });
  if (j.location) out.push({ label: "Location", value: j.location });
  if (j.compQuote)
    out.push({ label: "Quote they got", value: `$${j.compQuote}` });
  if (owner && q.competitorFile) {
    out.push({
      label: "Competitor quote",
      value: q.competitorFile.name,
      href: q.competitorFile.url,
    });
  }
  if (j.photoNames?.length) {
    out.push({
      label: "Photos named",
      value: `${j.photoNames.join(", ")} (names only, files not uploaded)`,
    });
  }
  out.push({ label: "Callback slot", value: q.slot });
  return out;
}

/** Uploaded files as download links, for Eric's copy only. */
function fileFields(q: QuotePayload): Field[] {
  return (q.files ?? []).map((f) => ({
    label: "File",
    value: f.name,
    href: f.url,
  }));
}

function fieldsHtml(fields: Field[]): string {
  return (
    `<table cellpadding="0" cellspacing="0" style="border-collapse: collapse; width: 100%;">` +
    fields
      .map(
        (f) =>
          `<tr>` +
          `<td style="padding: 6px 12px 6px 0; font-size: 13px; color: #555555; white-space: nowrap; vertical-align: top;">${esc(f.label)}</td>` +
          `<td style="padding: 6px 0; font-size: 14px; color: #000000; vertical-align: top; word-break: break-word;">${f.href ? `<a href="${esc(f.href)}" style="color: #c90314;">${esc(f.value)}</a>` : esc(f.value)}</td>` +
          `</tr>`,
      )
      .join("") +
    `</table>`
  );
}

function fieldsText(fields: Field[]): string {
  return fields
    .map(
      (f) => `${f.label}: ${oneLine(f.value)}${f.href ? ` <${f.href}>` : ""}`,
    )
    .join("\n");
}

function estimateHtml(est: Estimate, showDollars = true): string {
  const rows = est.line_items
    .map(
      (li) =>
        `<tr>` +
        `<td style="padding: 6px 8px; border-bottom: 1px solid #e5e5e5; font-size: 14px; color: #000000;">${esc(li.task)}</td>` +
        `<td style="padding: 6px 8px; border-bottom: 1px solid #e5e5e5; font-size: 14px; color: #000000; text-align: right;">${li.crew}</td>` +
        `<td style="padding: 6px 8px; border-bottom: 1px solid #e5e5e5; font-size: 14px; color: #000000; text-align: right;">${li.hours}</td>` +
        `</tr>`,
    )
    .join("");
  const questions = est.questions.length
    ? `<p style="font-size: 13px; color: #555555; margin: 10px 0 0;">Eric will ask about: ${esc(est.questions.join("; "))}</p>`
    : "";
  return (
    `<h3 style="font-size: 15px; color: #000000; margin: 0 0 4px;">${esc(est.title)}</h3>` +
    `<p style="font-size: 14px; color: #000000; margin: 0 0 10px;">${esc(est.summary)}</p>` +
    `<table cellpadding="0" cellspacing="0" style="border-collapse: collapse; width: 100%; border: 1px solid #e5e5e5;">` +
    `<tr>` +
    `<th style="padding: 6px 8px; border-bottom: 2px solid #c90314; font-size: 12px; color: #555555; text-align: left;">Task</th>` +
    `<th style="padding: 6px 8px; border-bottom: 2px solid #c90314; font-size: 12px; color: #555555; text-align: right;">Crew</th>` +
    `<th style="padding: 6px 8px; border-bottom: 2px solid #c90314; font-size: 12px; color: #555555; text-align: right;">Hours</th>` +
    `</tr>` +
    rows +
    `<tr>` +
    `<td style="padding: 8px; font-size: 13px; color: #555555;">Total man-hours ${est.hours_low}–${est.hours_high}</td>` +
    (showDollars
      ? `<td colspan="2" style="padding: 8px; font-size: 16px; color: #c90314; font-weight: bold; text-align: right;">${money(est.dollars_low)} – ${money(est.dollars_high)}</td>`
      : `<td colspan="2" style="padding: 8px; font-size: 13px; color: #555555; text-align: right;">Eric sets the number on the call.</td>`) +
    `</tr>` +
    `</table>` +
    questions
  );
}

function estimateText(est: Estimate, showDollars = true): string {
  const rows = est.line_items
    .map((li) => `- ${oneLine(li.task)} | crew ${li.crew} | ${li.hours} h`)
    .join("\n");
  const questions = est.questions.length
    ? `\nEric will ask about: ${oneLine(est.questions.join("; "))}`
    : "";
  const totals = showDollars
    ? `Total man-hours ${est.hours_low}-${est.hours_high} | ${money(est.dollars_low)} - ${money(est.dollars_high)}`
    : `Total man-hours ${est.hours_low}-${est.hours_high} | Eric sets the number on the call.`;
  return `${oneLine(est.title)}\n${oneLine(est.summary)}\n${rows}\n${totals}${questions}`;
}

const sectionLabel = (label: string) =>
  `<p style="font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #c90314; margin: 22px 0 6px; font-weight: bold;">${label}</p>`;

function wrap(inner: string): string {
  return (
    `<div style="background: #ffffff; color: #000000; padding: 24px 16px;">` +
    `<div style="max-width: 620px; margin: 0 auto; font-family: Arial, Helvetica, sans-serif;">` +
    `<img src="https://tidwellwelding.com/logo-badge.png" alt="Tidwell Specialty Welding" height="46" style="display: block; height: 46px; width: auto; margin: 0 0 14px;" />` +
    `<div style="border-top: 4px solid #c90314; padding-top: 18px;">` +
    inner +
    `</div></div></div>`
  );
}

export function buildOwnerEmail(q: QuotePayload): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Quote request ${q.requestId} — ${headerSafe(q.job.type, 40)} — ${headerSafe(q.name, 40)}`;
  const digits = phoneDigits(q.phone);
  // A number without a country code is called as a US one, if it is whole.
  const dial = /^\d{10}$/.test(digits) ? `+1${digits}` : digits;
  const telHtml = dial.startsWith("+")
    ? `<p style="margin: 10px 0 0; word-break: break-word;"><a href="tel:${dial}" style="color: #c90314; font-size: 16px; font-weight: bold; text-decoration: none;">Call ${esc(q.name)}: ${esc(formatPhone(q.phone))}</a></p>`
    : "";
  const html = wrap(
    `<h2 style="font-size: 20px; margin: 0; color: #000000;">Quote request ${esc(q.requestId)}</h2>` +
      `<p style="font-size: 14px; margin: 6px 0 0; color: #000000;">Callback slot: <strong>${esc(q.slot)}</strong></p>` +
      telHtml +
      sectionLabel("Contact") +
      fieldsHtml(contactFields(q)) +
      sectionLabel("The job") +
      fieldsHtml([...jobFields(q, true), ...fileFields(q)]) +
      (q.estimate
        ? sectionLabel("AI draft estimate") +
          estimateHtml(q.estimate) +
          `<p style="font-size: 12px; color: #555555; margin: 8px 0 0;">AI draft, confidence ${esc((q.estimate.confidence ?? "medium").toUpperCase())}.${q.estimate.confidence === "low" ? " The customer saw hours only, no dollars." : ""} Confirm every number before quoting.</p>`
        : ""),
  );
  const text =
    `Quote request ${q.requestId}\n` +
    `Callback slot: ${oneLine(q.slot)}\n\n` +
    `CONTACT\n${fieldsText(contactFields(q))}\n\n` +
    `THE JOB\n${fieldsText([...jobFields(q, true), ...fileFields(q)])}\n` +
    (q.estimate
      ? `\nAI DRAFT ESTIMATE\n${estimateText(q.estimate)}\nAI draft, confidence ${(q.estimate.confidence ?? "medium").toUpperCase()}.${q.estimate.confidence === "low" ? " The customer saw hours only, no dollars." : ""} Confirm every number before quoting.\n`
      : "");
  return { subject, html, text };
}

export function buildCustomerEmail(input: QuotePayload): {
  subject: string;
  html: string;
  text: string;
} {
  // The customer copy goes to a submitter-supplied address. Truncate the
  // description so the form cannot relay long arbitrary text to third parties.
  const shortDesc =
    input.job.desc.length > 300
      ? `${input.job.desc.slice(0, 300).trimEnd()}…`
      : input.job.desc;
  const q: QuotePayload = {
    ...input,
    job: { ...input.job, desc: shortDesc },
  };
  const subject = `Request ${q.requestId} received — Tidwell Specialty Welding`;
  const html = wrap(
    `<h2 style="font-size: 20px; margin: 0; color: #000000;">Request sent.</h2>` +
      `<p style="font-size: 15px; margin: 8px 0 0; color: #000000;">Eric will call you back at your slot: <strong>${esc(q.slot)}</strong>. Your reference is <strong style="color: #c90314;">${esc(q.requestId)}</strong>.</p>` +
      sectionLabel("What you sent") +
      fieldsHtml([...contactFields(q), ...jobFields(q)]) +
      (q.estimate
        ? sectionLabel("The AI draft you saw") +
          estimateHtml(q.estimate, q.estimate.confidence !== "low") +
          (q.estimate.confidence === "low"
            ? `<p style="font-size: 13px; color: #000000; margin: 10px 0 0;">We estimate ${q.estimate.hours_low}–${q.estimate.hours_high} hours of work. We need more details before we put a number on it. Eric will firm it up on the call.</p>`
            : "")
        : "") +
      `<p style="font-size: 13px; color: #555555; border: 1px solid #e5e5e5; padding: 10px 12px; margin: 18px 0 0;">${DISCLAIMER}</p>` +
      `<p style="font-size: 13px; color: #000000; margin: 22px 0 0; border-top: 1px solid #e5e5e5; padding-top: 12px;">(817) 894-6357 &middot; eric@tidwellwelding.com</p>`,
  );
  const text =
    `Request sent. Eric will call you back at your slot: ${oneLine(q.slot)}.\n` +
    `Your reference is ${q.requestId}.\n\n` +
    `WHAT YOU SENT\n${fieldsText([...contactFields(q), ...jobFields(q)])}\n` +
    (q.estimate
      ? `\nTHE AI DRAFT YOU SAW\n${estimateText(q.estimate, q.estimate.confidence !== "low")}\n` +
        (q.estimate.confidence === "low"
          ? `We estimate ${q.estimate.hours_low}-${q.estimate.hours_high} hours of work. We need more details before we put a number on it. Eric will firm it up on the call.\n`
          : "")
      : "") +
    `\n${DISCLAIMER}\n\n(817) 894-6357 · eric@tidwellwelding.com`;
  return { subject, html, text };
}

const p = (inner: string) =>
  `<p style="font-size: 14px; line-height: 1.5; margin: 0 0 14px; color: #000000;">${inner}</p>`;
const small = (inner: string) =>
  `<p style="font-size: 13px; line-height: 1.5; margin: 0 0 8px; color: #555555;">${inner}</p>`;
/** `link` and `label` are already escaped, here and in address. */
const button = (link: string, label: string) =>
  `<p style="margin: 20px 0;"><a href="${link}" style="display: inline-block; padding: 14px 22px; background: #c90314; color: #ffffff; font-size: 16px; line-height: 1.2; font-weight: bold; text-decoration: none; border-radius: 6px;">${label}</a></p>`;
const address = (link: string) =>
  `If the button doesn’t work, copy this address into your browser:<br><a href="${link}" style="color: #c90314; word-break: break-all;">${link}</a>`;

export const SIGN_IN_LINK_SUBJECT = "Your TSWS admin sign-in link";

export function buildSignInLinkEmail(to: { name: string; link: string }): {
  html: string;
  text: string;
} {
  const name = esc(to.name);
  const link = esc(to.link);
  const html = wrap(
    `<div style="display: none; max-height: 0; overflow: hidden;">Keep this email. The link works for 12 hours, and you still need your password.</div>` +
      `<h2 style="font-size: 20px; margin: 0 0 14px; color: #000000;">Your sign-in link</h2>` +
      p(`Hi ${name},`) +
      p(
        "This link opens the TSWS admin sign-in form with a few more tries. It doesn’t sign you in: you still need your password.",
      ) +
      button(link, "Open the sign-in form") +
      p(
        "<strong>Keep this email, even if you didn’t ask for it.</strong> If the sign-in form says there were too many attempts, open this link and sign in there. It works for 12 hours after we sent it, as often as you need.",
      ) +
      `<div style="border-top: 1px solid #dddddd; margin-top: 20px; padding-top: 14px;">` +
      small(
        "Didn’t ask for it? Nothing about your account has changed. Please don’t mark this email as spam, or the next one may not reach you.",
      ) +
      small(
        "The link is only for you, so please don’t forward this email. It stops working if your password is reset or your role changes.",
      ) +
      small(address(link)) +
      `</div>`,
  );
  const text = `Hi ${to.name},

This link opens the TSWS admin sign-in form with a few more tries. It doesn't sign you in: you still need your password.

Open the sign-in form:
${to.link}

Keep this email, even if you didn't ask for it. If the sign-in form says there were too many attempts, open this link and sign in there. It works for 12 hours after we sent it, as often as you need.

Didn't ask for it? Nothing about your account has changed. Please don't mark this email as spam, or the next one may not reach you.

The link is only for you, so please don't forward this email. It stops working if your password is reset or your role changes.`;
  return { html, text };
}

/** The email with a link that sets a password. */
export function buildSetPasswordEmail(to: {
  name: string;
  link: string;
  purpose: LinkPurpose;
  /** Whether the account has a password that still works. */
  hasPassword: boolean;
  /** Who sent it. */
  askedBy: string;
}): { subject: string; html: string; text: string } {
  const invite = to.purpose === "invite";
  const title = invite ? "Set up your account" : "Choose a new password";
  const lead = invite
    ? `${to.askedBy} gave you an account on the TSWS admin console. Choose a password to start using it.`
    : `${to.askedBy} sent you a link to choose a new password for the TSWS admin console.`;
  const now = to.hasPassword
    ? "Until you use the link, nothing changes. When you choose a new password, it replaces your old one and signs you out on every device."
    : invite
      ? ""
      : "Your old password no longer works. You can sign in again once you have chosen a new one.";
  const ends = `The link works once, for ${LINK_HOURS[to.purpose]} hours after we sent it.`;
  const unexpected = `If you didn’t expect this, don’t use the link and tell the office: ${PHONE_DISPLAY}.`;
  const forward =
    "The link is only for you, so please don’t forward this email.";

  const link = esc(to.link);
  const html = wrap(
    `<h2 style="font-size: 20px; margin: 0 0 14px; color: #000000;">${title}</h2>` +
      p(`Hi ${esc(to.name)},`) +
      p(esc(lead)) +
      (now && p(now)) +
      button(link, "Choose a password") +
      p(ends) +
      p(`<strong>${unexpected}</strong>`) +
      `<div style="border-top: 1px solid #dddddd; margin-top: 20px; padding-top: 14px;">` +
      small(forward) +
      small(address(link)) +
      `</div>`,
  );
  const text = [
    `Hi ${to.name},`,
    lead,
    ...(now ? [now] : []),
    `Choose a password:\n${to.link}`,
    ends,
    unexpected,
    forward,
  ]
    .join("\n\n")
    .replaceAll("’", "'");
  return {
    subject: invite
      ? "Set up your TSWS admin account"
      : "Reset your TSWS admin password",
    html,
    text,
  };
}

/** "password": somebody used a link to set a new one. */
export const accountEvent = v.union(
  v.literal("password"),
  v.literal("off"),
  v.literal("on"),
);
export type AccountEvent = Infer<typeof accountEvent>;

const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: SHOP_TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
});

/** Says what happened to an account and whom to call. It has no link, so nobody
 * learns to trust one in an email like this. */
export function buildAccountNoticeEmail(notice: {
  /** The reader's name. */
  to: string;
  /** Whether it is the reader's own account. */
  own: boolean;
  /** The account's name and email. */
  account: string;
  event: AccountEvent;
  at: number;
}): { subject: string; html: string; text: string } {
  const whose = notice.own ? "your account" : "this account";
  const [subject, what] = {
    password: [
      "New password on a TSWS admin account",
      `Somebody used an emailed link to set a new password for ${whose}.`,
    ],
    off: [
      "TSWS admin account turned off",
      `Somebody turned ${whose} off. Nobody can sign in to it now.`,
    ],
    on: [
      "TSWS admin account turned on",
      `Somebody turned ${whose} on again. It needs a new password before anybody can sign in.`,
    ],
  }[notice.event] as [string, string];
  const facts = [
    `Account: ${headerSafe(notice.account, 320)}`,
    `When: ${WHEN.format(notice.at)}, Texas time`,
  ];
  const call = `If this isn’t right, call the office now: ${PHONE_DISPLAY}.`;
  const html = wrap(
    `<h2 style="font-size: 20px; margin: 0 0 14px; color: #000000;">${subject}</h2>` +
      p(`Hi ${esc(notice.to)},`) +
      p(what) +
      p(facts.map(esc).join("<br>")) +
      p(`<strong>${call}</strong>`),
  );
  const text = [`Hi ${notice.to},`, what, facts.join("\n"), call]
    .join("\n\n")
    .replaceAll("’", "'");
  return { subject, html, text };
}
