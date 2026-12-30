"use client";

import { useAction } from "convex/react";
import { useState } from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { PdfButtons } from "./pdf-buttons";
import type { Task } from "./required-tasks";
import { TaskNote } from "./task-note";
import { usePdf } from "./use-pdf";

const HELP = "Your signature is saved. Try again, or ask HR for a copy.";
const FAILED = {
  open: { title: "Your copy didn't open.", help: HELP },
  download: { title: "Your copy didn't download.", help: HELP },
};

/** The person's own copy of what they signed. The server makes it after the
 * signature, and says only when it is asked whether it is there. */
export function SignedCopy({ token, task }: { token: string; task: Task }) {
  const ask = useAction(api.papers.openSigned);
  const [making, setMaking] = useState(false);
  const pdf = usePdf(
    async () => {
      setMaking(false);
      const copy = await ask({ token, assignmentId: task.assignmentId });
      if (copy.state === "ready") return copy;
      setMaking(true);
      return null;
    },
    { title: task.title, failed: FAILED },
  );
  return (
    <section className="admin-card ob-paper" aria-labelledby="signed-copy">
      <div className="ob-paper__what">
        <Icon name="file-text" />
        <h3 className="ob-paper__title" id="signed-copy">
          Your signed copy
        </h3>
      </div>
      <div role="status">
        {making && (
          <TaskNote title="Your copy is being made.">
            <p>You don't have to wait. Look again in a few minutes.</p>
          </TaskNote>
        )}
      </div>
      {pdf.fault && (
        <TaskNote tone="problem" title={pdf.fault.title}>
          {pdf.fault.help && <p>{pdf.fault.help}</p>}
        </TaskNote>
      )}
      <PdfButtons pdf={pdf} />
    </section>
  );
}
