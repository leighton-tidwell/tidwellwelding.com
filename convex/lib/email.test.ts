import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { components } from "../_generated/api";
import { emailSdk, ResendLog } from "./email";

// The real SDK and component run here; only the network is replaced.
const fetchMock = vi.fn();
const LOCAL = "http://127.0.0.1:3210";
const LIVE = "https://some-deployment.convex.cloud";
const FAKE = "http://fakes:4010";
const message = {
  from: "a@example.com",
  to: "b@example.com",
  subject: "Hi",
  text: "Hello",
  headers: { "Idempotency-Key": "id" },
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => Response.json({ id: "sent" }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test.each([
  ["no address", LOCAL, undefined],
  ["an empty address", LOCAL, ""],
  ["the real service", LOCAL, "https://api.resend.com"],
  ["a longer name", LOCAL, `${FAKE}.example.com`],
  ["no address, and none for the backend", undefined, undefined],
])("a local backend refuses to send with %s", (_name, backend, address) => {
  vi.stubEnv("CONVEX_CLOUD_URL", backend);
  vi.stubEnv("RESEND_BASE_URL", address);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(emailSdk("test emails")).toBeNull();
  expect(log).toHaveBeenCalledExactlyOnceWith(
    `A local backend only sends email to the local fake, and RESEND_BASE_URL isn't ${FAKE}. Skipping test emails.`,
  );
});

test.each([
  ["a local backend sends to the fake", LOCAL, FAKE, `${FAKE}/emails`],
  [
    "the live site needs no address to send",
    LIVE,
    undefined,
    "https://api.resend.com/emails",
  ],
  [
    "a backend with a domain of its own sends too",
    "https://api.example.com",
    undefined,
    "https://api.resend.com/emails",
  ],
])("%s", async (_name, backend, address, target) => {
  vi.stubEnv("CONVEX_CLOUD_URL", backend);
  vi.stubEnv("RESEND_BASE_URL", address);
  const result = await emailSdk("test emails")?.emails.send(message);
  expect(result?.data).toEqual({ id: "sent" });
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, request] = fetchMock.mock.calls[0]!;
  expect(url).toBe(target);
  expect(new Headers(request.headers).get("authorization")).toBe(
    "Bearer test-key-not-real",
  );
  expect(JSON.parse(request.body)).toMatchObject({
    to: message.to,
    subject: message.subject,
    text: message.text,
  });
});

test("the component's queue takes no email", async () => {
  const runMutation = vi.fn();
  const log = new ResendLog(components.resend, { testMode: false });
  const send: (ctx: never, email: typeof message) => Promise<unknown> =
    log.sendEmail.bind(log);
  await expect(send({ runMutation } as never, message)).rejects.toThrow(
    "The Resend queue ignores RESEND_BASE_URL.",
  );
  expect(runMutation).not.toHaveBeenCalled();
});
