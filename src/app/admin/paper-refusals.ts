import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";

/** What came of a check. `notRead`: the browser couldn't read the file to send it. */
export type Checked =
  FunctionReturnType<typeof api.paperUpload.upload> | { result: "notRead" };
type Limits = FunctionReturnType<typeof api.paperUpload.limits>["agreed"];
type Problem = Extract<Checked, { result: "refused" }>["problems"][number];
/** The boxes with text that the server can refuse. */
const TEXTS = ["title", "editionLabel", "statement"] as const;

/** What to say, and where: at a box, or above the buttons. */
export type Refusal = {
  at: "file" | (typeof TEXTS)[number] | "form";
  text: string;
};

export const NOT_CHECKED =
  "We couldn't check the file. Nothing was saved. Try again in a few minutes.";
/** For when the answer got lost, and asking what became of it failed too. */
export const NOT_KNOWN =
  "The connection was lost, so we don't know if it was saved. Look under Documents before you try again.";
const UNPRINTABLE =
  "This has a character we can't print, such as an emoji, a tab or a hidden one. Take it out, or type the text again.";
const AGAIN = "save it as a PDF again, then choose the new file.";

export const kilobytes = (bytes: number) => bytes / 1024;

function problemText(problem: Problem, limits: Limits): string {
  const { code, page, found } = problem;
  const where = page ? `Page ${page}` : "This file";
  switch (code) {
    case "picture":
      return `${where} has a picture, such as a logo. Take the pictures out, ${AGAIN}`;
    case "notPdf":
      return "This isn't a PDF. Save it as a PDF, then choose the new file.";
    case "password":
      return "This file is locked with a password. Save it without one, then choose the new file.";
    case "size":
      return `This file is ${found ? `${found} KB` : "too big"}. It can be at most ${problem.most ?? kilobytes(limits.bytes)} KB. Make it smaller, then choose the new file.`;
    case "pages":
      return `This file has ${found ?? "too many"} pages. It can have at most ${problem.most ?? limits.pages}. Make it shorter, then choose the new file.`;
    case "form":
      return "This file has boxes to fill in. Save it without them, then choose the new file.";
    case "hidden":
      return `${where} has something that moves or can't be seen, such as a video, a comment, a button or words cut off at the edge. Take it out, ${AGAIN}`;
    case "seeThrough":
      return `${where} has see-through parts, such as a shadow or a highlight. Take them out, ${AGAIN}`;
    case "font":
      return "The site can't check a font in this PDF. Print the document to PDF, then choose the new file. If that doesn't help, use another font, such as Arial.";
    case "detailed":
      return "This PDF is too detailed for the site. Try a shorter or simpler version.";
    case "unreadable":
      return "The site can't use this PDF. Print the document to PDF, then choose the new file.";
  }
}

/** Why nothing was saved, in words for the page. Empty when it was, or when they
 * stopped it themselves. */
export function refusalsOf(answer: Checked, limits: Limits): Refusal[] {
  switch (answer.result) {
    case "saved":
    case "canceled":
      return [];
    case "refused": {
      // The first says most. The others may be gone with it.
      const [first] = answer.problems;
      return [
        first
          ? { at: "file", text: problemText(first, limits) }
          : { at: "form", text: NOT_CHECKED },
      ];
    }
    case "notRead":
      return [
        {
          at: "file",
          text: "Your browser can't read this file any more. Choose it again.",
        },
      ];
    case "sameFile":
      return [
        {
          at: "file",
          text: `This is the same file as ${answer.title}, edition ${answer.editionLabel}. It can't be added again.`,
        },
      ];
    case "withdrawn":
      return [
        {
          at: "file",
          text: "This file was withdrawn. It can't be used again.",
        },
      ];
    case "titleTaken":
      return [
        {
          at: "title",
          text: `We already have a document called ${answer.title}. Choose another title.`,
        },
      ];
    case "badWords": {
      const wrong = TEXTS.filter((at) => answer.fields.includes(at));
      return wrong.length > 0
        ? wrong.map((at) => ({ at, text: UNPRINTABLE }))
        : [{ at: "form", text: NOT_CHECKED }];
    }
    case "limited":
      return [{ at: "form", text: "Too many uploads. Try again in an hour." }];
    case "changed":
      return [
        {
          at: "form",
          text: "This document was changed after you opened this page, so this wasn't saved. Copy what you typed, then press Cancel and open it again.",
        },
      ];
    case "gone":
      return [
        {
          at: "form",
          text: "This document can't be changed any more. It was published or thrown away. Nothing was saved.",
        },
      ];
    case "notChecked":
      return [{ at: "form", text: NOT_CHECKED }];
  }
}
