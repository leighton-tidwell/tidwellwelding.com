import { ConvexError } from "convex/values";
import { expect, test } from "vitest";
import { failureText } from "./failure-text";

test("a refusal reads the same with or without the box it is about", () => {
  const message = "Enter a 10-digit number.";
  expect(failureText(new ConvexError({ field: "phone", message }))).toBe(
    message,
  );
  expect(failureText(new ConvexError(message))).toBe(message);
  // A fault carries no words for the person at the screen.
  expect(failureText(new Error(message), "Not saved.")).toBe("Not saved.");
});

test.each([{ field: "phone" }, { message: 7 }, { message: "" }, null])(
  "a refusal without words for people gives the usual ones: %j",
  (data) =>
    expect(failureText(new ConvexError(data), "Not saved.")).toBe("Not saved."),
);
