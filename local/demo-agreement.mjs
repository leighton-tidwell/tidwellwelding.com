import { PDFDocument } from "pdf-lib";
import { agreement } from "../convex/lib/onboardingDefaultLists.ts";

export const words = /** @type {const} */ ({
  title: agreement,
  editionLabel: "DEMO",
  editionDate: "2026-01-01",
  act: "agreed",
  statement: "DEMO only. This is not a real pay agreement.",
  audience: "contractor",
});

/** No timestamps: the same file every time, like the other test papers. */
export async function demoAgreement(original = false) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  if (original) pdf.setTitle("DEMO original");
  pdf
    .addPage([612, 792])
    .drawText(
      `DEMO - ${agreement}\n${words.editionDate}\n\n${words.statement}`,
      { x: 50, y: 720, size: 16, lineHeight: 24 },
    );
  return pdf.save();
}
