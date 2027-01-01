"use client";

import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { NO_SAMPLE, WRONG_FILE } from "../../../convex/lib/paperAnswers";
import { failureText } from "./failure-text";
import { useOpenPdf } from "./use-open-pdf";

type Files = FunctionReturnType<typeof api.paperLook.check>;
type Part = "document" | "sample";
type Seen = Partial<Record<Part, "Opened" | "Downloaded">>;

const FAILED =
  "We couldn't get the files. Check the connection, then try again.";

const NOT_YET = "Not opened yet";

/** What no other try can change: its title, and what comes after whom to tell. */
const FINAL: Record<string, { title: string; next: string }> = {
  [WRONG_FILE]: {
    title: "This isn't the file that was loaded",
    next: "Don't delete anything.",
  },
  [NO_SAMPLE]: {
    title: "We can't make the sample of this document",
    next: "The site can't use this PDF. Print the document to PDF, then choose the new file.",
  },
};

/** Whether trying again can't help, so the file has to be uploaded again. */
export const isFinal = (problem: string) => problem in FINAL;

const PARTS: { part: Part; title: string; open: string; about: string }[] = [
  {
    part: "document",
    title: "The document",
    open: "Open the document",
    about: "This is the exact file people will get.",
  },
  {
    part: "sample",
    title: "A sample of the signed copy",
    open: "Open the sample",
    about:
      "The same document with the signature pages at the end. It is marked SAMPLE, and nobody signed it.",
  },
];

/** Both files of a document, kept while its page is open. The server saves every time
 * it gives them as a look, so they are asked for once: at once, or with `atOnce` off
 * at the first press. */
export function useLook(token: string, sha256: string, atOnce: boolean) {
  const check = useAction(api.paperLook.check);
  const asked = useRef<Promise<Files> | null>(null);
  const [files, setFiles] = useState<Files | null>(null);
  const [problem, setProblem] = useState("");
  const [seen, setSeen] = useState<Seen>({});
  /** What was opened doesn't count any more, and why if the card has to say it. */
  const [again, setAgain] = useState<{ why?: string } | null>(null);

  const get = useCallback(() => {
    asked.current ??= check({ token, sha256 }).catch((err) => {
      asked.current = null;
      throw err;
    });
    return asked.current;
  }, [check, token, sha256]);

  const load = useCallback(async () => {
    setProblem("");
    try {
      setFiles(await get());
    } catch (err) {
      setProblem(failureText(err, FAILED));
    }
  }, [get]);

  useEffect(() => {
    if (atOnce) void load();
  }, [atOnce, load]);

  const drop = (now: { why?: string }) => {
    asked.current = null;
    setFiles(null);
    setSeen({});
    setAgain(now);
  };
  const lookAgain = (why: string) => {
    drop({ why });
    void load();
  };
  /** For a problem that is final: the card says it in place of the files. */
  const giveUp = (final: string) => {
    drop({});
    setProblem(final);
  };

  return {
    ...{ files, get, load, problem, seen, setSeen },
    ...{ again, setAgain, lookAgain, giveUp },
  };
}

export type Look = ReturnType<typeof useLook>;

/** The ID of the row a file is opened from. */
export const fileRow = (part: Part) => `ob-file-${part}`;

/** The card to open both files from. Before publishing it says which ones were opened. */
export function PaperFiles({
  title,
  look,
  published = false,
}: {
  title: string;
  look: Look;
  published?: boolean;
}) {
  const card = useRef<HTMLHeadingElement>(null);
  const waiting = published ? isFinal(look.problem) : !look.files;
  const { again } = look;
  useEffect(() => {
    if (again) card.current?.focus();
  }, [again]);
  return (
    <section className="admin-card">
      <h2 ref={card} tabIndex={-1} className="admin-card__title">
        Look at both files
      </h2>
      {again?.why ? (
        <div className="admin-gate__error" role="alert">
          <strong>Not published</strong>
          <p>{again.why}</p>
        </div>
      ) : null}
      <div className="admin-live" role="status" aria-atomic="false">
        {waiting && !look.problem ? (
          <p className="admin-note">
            Getting the document and the sample…
            <span className="admin-sr-only"> Loading…</span>
          </p>
        ) : null}
        {waiting || published ? null : (
          // Read out when the files are there, and when one is opened or saved.
          <ul className="admin-sr-only">
            {PARTS.map(({ part, title }) => (
              <li key={part}>{`${title}: ${look.seen[part] ?? NOT_YET}`}</li>
            ))}
          </ul>
        )}
      </div>
      {waiting && look.problem ? (
        <>
          <Problem text={look.problem} published={published} />
          {isFinal(look.problem) ? null : (
            <div className="admin-actions admin-actions--flush">
              <Button
                variant="secondary"
                onClick={() => {
                  // The button goes away while the files are on their way.
                  card.current?.focus();
                  void look.load();
                }}
              >
                Try again
              </Button>
            </div>
          )}
        </>
      ) : null}
      {waiting ? null : (
        <Rows title={title} look={look} published={published} />
      )}
    </section>
  );
}

function Rows({
  title,
  look,
  published,
}: {
  title: string;
  look: Look;
  published: boolean;
}) {
  const { open, download, busy, problem } = useOpenPdf();
  /** The words on the button that was pressed last. */
  const [pressed, setPressed] = useState("");
  const [blocked, setBlocked] = useState<Part | null>(null);

  const fileOf = (part: Part) => async () => {
    try {
      const { file, sample } = await look.get();
      return part === "document" ? file : sample;
    } catch (err) {
      const failure = failureText(err, FAILED);
      // Every other press would ask the server again, for the same answer.
      if (isFinal(failure)) look.giveUp(failure);
      throw err;
    }
  };
  const saw = (part: Part, how: "Opened" | "Downloaded") =>
    look.setSeen((seen) => ({ ...seen, [part]: seen[part] ?? how }));
  const press = async (part: Part, button: string) => {
    if (busy) return;
    setPressed(button);
    const done = await open(fileOf(part), {
      blocked: `Your browser blocked the new tab. Press “${button}” again, or download it.`,
      ...{ notYet: FAILED, failed: FAILED },
    });
    setBlocked(done === "blocked" ? part : null);
    if (done === "opened") saw(part, "Opened");
  };
  const toSave = (part: Part) => `Download the ${part}`;
  const save = async (part: Part) => {
    if (busy) return;
    setPressed(toSave(part));
    const name = part === "document" ? title : `${title} (sample)`;
    const words = { name: `${name}.pdf`, notYet: FAILED, failed: FAILED };
    // For a browser that opens no tabs.
    if (await download(fileOf(part), words)) saw(part, "Downloaded");
  };

  return (
    <>
      {problem ? <Problem text={problem} published={published} /> : null}
      <ul className="ob-files">
        {PARTS.map(({ part, title, about, open }) => (
          <li key={part} id={fileRow(part)}>
            <div>
              <strong>{title}</strong>
              <p className="admin-note">
                {about}
                {part === "document" && !published
                  ? " Look at every page."
                  : null}
              </p>
              {published ? null : <Mark seen={look.seen[part]} />}
            </div>
            <Button
              variant="secondary"
              iconLeft={<Icon name="external-link" />}
              ariaBusy={busy && pressed === open}
              onClick={() => press(part, open)}
            >
              {open}
              <span className="admin-sr-only"> (opens a new tab)</span>
            </Button>
          </li>
        ))}
      </ul>
      {blocked ? (
        <div className="admin-actions admin-actions--flush">
          <Button
            variant="secondary"
            ariaBusy={busy && pressed === toSave(blocked)}
            onClick={() => save(blocked)}
          >
            {toSave(blocked)}
          </Button>
        </div>
      ) : null}
      {published ? null : (
        <p className="admin-note">
          Keep a copy of the document in the office. If someone wants to sign on
          paper, you can't print it from here.
        </p>
      )}
    </>
  );
}

function Mark({ seen }: { seen: Seen[Part] }) {
  return (
    <p className={`admin-note ob-state ${seen ? "ob-state--done" : ""}`.trim()}>
      <Icon name={seen ? "circle-check" : "circle-dashed"} size={16} />
      {seen ?? NOT_YET}
    </p>
  );
}

function Problem({
  text,
  published = false,
}: {
  text: string;
  published?: boolean;
}) {
  const final = FINAL[text];
  return (
    <div className="admin-gate__error" role="alert">
      {final ? (
        <>
          <strong>{final.title}</strong>
          <p>
            It can't be opened{published ? "" : " or published"}. Tell whoever
            looks after the site. {final.next}
          </p>
        </>
      ) : (
        text
      )}
    </div>
  );
}
