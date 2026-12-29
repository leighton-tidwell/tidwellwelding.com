import type { Role } from "./permissions";
import { ROLE_PERMISSIONS, ROLES } from "./permissions";

/**
 * How-to videos, PDFs and links on the Resources screen. Pure: the admin's form
 * and the server read the same rules here.
 */

export const RESOURCE_KINDS = ["video", "pdf", "link"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  video: "Video",
  pdf: "PDF",
  link: "Link",
};

/** The headings on the list, in its order. */
export const RESOURCE_TOPICS = [
  "Time clock",
  "Jobs and quotes",
  "Quote requests",
  "Billing",
  "Jobs and billing",
  "Other",
] as const;
export type ResourceTopic = (typeof RESOURCE_TOPICS)[number];

/** Roles a resource can be shared with. The others look after resources, so
 * they see every one. */
export const SHAREABLE_ROLES: readonly Role[] = ROLES.filter(
  (role) => !ROLE_PERMISSIONS[role].includes("resources.manage"),
);

export const RESOURCE_MAX = {
  name: 120,
  description: 1000,
  credit: 300,
  url: 2000,
} as const;

const MB = 1_000_000;

/** The files a resource can have. `type` is what a browser is told a file is,
 * whatever its upload said, so a file can't open as a web page. */
export const RESOURCE_FILES = {
  video: {
    type: "video/mp4",
    max: 100 * MB,
    accept: ".mp4,video/mp4",
    wrong: "Choose an MP4 video.",
  },
  pdf: {
    type: "application/pdf",
    max: 25 * MB,
    accept: ".pdf,application/pdf",
    wrong: "Choose a PDF.",
  },
  captions: {
    type: "text/vtt; charset=utf-8",
    max: MB,
    accept: ".vtt,text/vtt",
    wrong: "Choose a captions file that ends in .vtt.",
  },
  cover: {
    type: "image/jpeg",
    max: 2 * MB,
    accept: ".jpg,.jpeg,image/jpeg",
    wrong: "Choose a JPG picture.",
  },
} as const;
export type ResourceFile = keyof typeof RESOURCE_FILES;

/** The site's server holds a whole request in memory, so a file goes to it in
 * parts. The bucket takes none smaller than 5 MiB but the last. */
export const PART_BYTES = 8 * 1024 * 1024;

/** The most of a file that one read ticket is good for. */
export const READ_BYTES = 8 * 1024 * 1024;

/** Why a file can't be used, or null. */
export function fileRefusal(
  what: ResourceFile,
  file: { size: number; type: string },
): string | null {
  const rule = RESOURCE_FILES[what];
  if (file.type.split(";")[0] !== rule.type.split(";")[0]) return rule.wrong;
  if (file.size === 0) return "This file is empty.";
  if (file.size > rule.max) {
    return `This file is ${Math.ceil(file.size / MB)} MB. The limit is ${rule.max / MB} MB.`;
  }
  return null;
}

/** A web address as it is stored, or null when it is not a safe one to open.
 * "example.com" is taken as https://example.com. */
export function webAddress(text: string): string | null {
  const typed = text.trim();
  const full = /^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full);
  const safe =
    url.protocol === "https:" &&
    url.hostname.includes(".") &&
    !url.username &&
    !url.password;
  return safe ? url.href : null;
}

/** A name without what a keyboard may change in it: a phone types curly quotes
 * and long dashes, and an accent can be stored in two ways. */
const plain = (name: string) =>
  name
    .replace(/[\u2018\u2019\u201b\u2032`\u00b4]/g, "'")
    .replace(/[\u201c-\u201f\u2033]/g, '"')
    .replace(/[-\u2010-\u2015\u2212]+/g, "-")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Text for the search, which also passes over accents. */
export const searchable = (text: string) =>
  plain(text).normalize("NFD").replace(/\p{M}/gu, "");

/** Whether the name typed to delete a resource is its name. It may be longer
 * than a stored one: one letter can be typed as up to four characters, and
 * spaces and dashes can repeat. */
export function isTypedName(typed: string, name: string): boolean {
  if (typed.length > RESOURCE_MAX.name * 4) return false;
  return plain(typed) === plain(name);
}
