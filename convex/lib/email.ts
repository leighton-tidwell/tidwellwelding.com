import { Resend as ResendComponent } from "@convex-dev/resend";
import { Resend } from "resend";

/** The only file that may import Resend (biome.jsonc), so that no email leaves a
 * local backend for the real service. */

/** The stand-in for Resend on the local stack: local/fakes.mjs. */
const LOCAL_FAKE = "http://fakes:4010";

/** Convex gives every backend its own address: https in the cloud, http on
 * somebody's computer. A backend without one counts as local. */
const isLocal = () => !process.env.CONVEX_CLOUD_URL?.startsWith("https://");

/** What sends an email, or null, with the reason in the log, when none may go
 * out. `emails` says which ones are skipped then. */
export function emailSdk(emails: string): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn(`RESEND_API_KEY is unset. Skipping ${emails}.`);
    return null;
  }
  // Without an address the SDK would use the real service.
  if (isLocal() && process.env.RESEND_BASE_URL !== LOCAL_FAKE) {
    console.error(
      `A local backend only sends email to the local fake, and RESEND_BASE_URL isn't ${LOCAL_FAKE}. Skipping ${emails}.`,
    );
    return null;
  }
  return new Resend(key);
}

/** The component without its queue, which calls the real service whatever
 * RESEND_BASE_URL says. */
export class ResendLog extends ResendComponent {
  override async sendEmail(): Promise<never> {
    throw new Error(
      "The Resend queue ignores RESEND_BASE_URL. Send with emailSdk() inside sendEmailManually().",
    );
  }
}
