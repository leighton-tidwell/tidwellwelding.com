import type { ContactFields, JobFields } from "./quote-flow";

export type Answers = {
  job: JobFields;
  contact: ContactFields;
  uploads: File[];
  compUpload: File | null;
};

/**
 * What a visitor typed in the quote form, so a look at another page does not
 * lose it. In memory only: a reload or a closed tab forgets it, which keeps
 * names and phone numbers off a shared computer.
 */
let kept: Answers | null = null;

export const keptAnswers = () => kept;

export function keepAnswers(answers: Answers | null) {
  kept = answers;
}
