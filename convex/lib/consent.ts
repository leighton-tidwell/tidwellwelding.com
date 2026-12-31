import { ConvexError } from "convex/values";
import { sha256Hex } from "../auth";

/**
 * What people agree to before they sign on a screen. It is a draft until
 * `CHECKED` below is filled in.
 */

type Text = { version: string; wording: string };
type Wording = Text & { sha256: string };

/** That a wording was checked: which one, on which day and by whom. */
type Mark = {
  version: string;
  date: string;
  sha256: string;
  checkedBy: string;
};

/** Never change the wording of a version: new wording gets a new version. "1" was
 * a draft that nothing was signed with, and is never used again. Once a
 * document is published, change neither: nothing can approve it again with other
 * wording yet, and it can be given, opened and signed only with this one. */
const CURRENT: Text = {
  version: "2",
  wording:
    "I agree to receive this document electronically, and to sign it, or a receipt for it, electronically. My typed name and pressing Sign will count as my signature. I can ask for a paper copy or sign on paper instead by telling the office. Choosing paper costs me nothing and is not held against me. I can stop using electronic signing for future documents at any time by telling the office. That does not undo what I already signed. I need a phone or computer that can open PDF files. I can open, save and print this document before I sign. After I sign, I can save a copy of what I signed. If I signed a receipt, I can also save the document it names. I can also get free copies of these from the office, even after I stop working with the company.",
};

/** Empty, so `CURRENT` is a draft. Nothing else can stand in for it: no setting,
 * environment value, role or argument. */
const CHECKED: Mark | null = null;

const withSha256 = async ({ version, wording }: Text): Promise<Wording> => ({
  version,
  wording,
  sha256: await sha256Hex(wording),
});

/** The current wording, also while it is a draft. To show it, not to sign. */
export async function currentWording(): Promise<Wording> {
  return await withSha256(CURRENT);
}

/**
 * The current wording, or an error while it is a draft. A signature may use only
 * this one. Neither `signing.currentConsent` nor a saved consent row proves that
 * a wording was checked.
 */
export async function checkedWording(): Promise<Wording> {
  return await refuseDraft(CURRENT, CHECKED);
}

/** The rule behind `checkedWording`. Exported only for its test, so that the
 * test needs no way to change the real wording or mark. */
export async function refuseDraft(
  text: Text,
  mark: Partial<Mark> | null,
): Promise<Wording> {
  const current = await withSha256(text);
  if (
    !mark?.version?.trim() ||
    !mark.date?.trim() ||
    !mark.checkedBy?.trim() ||
    mark.version !== current.version ||
    mark.sha256 !== current.sha256
  ) {
    throw new ConvexError(
      "The wording to agree to before signing is still a draft. Ask the office for paper.",
    );
  }
  return current;
}
