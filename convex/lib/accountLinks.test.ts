import { expect, test } from "vitest";
import { HOUR, inHowLong, nextLinkAt } from "./accountLinks";

const NOW = Date.UTC(2027, 2, 15, 12);
const MINUTE = 60 * 1000;
const ago = (...minutes: number[]) => minutes.map((m) => NOW - m * MINUTE);

test("one person gets a link every 15 minutes", () => {
  expect(nextLinkAt([], [], NOW)).toBeNull();
  expect(nextLinkAt(ago(14), [], NOW)).toBe(NOW + MINUTE);
  expect(nextLinkAt(ago(15), [], NOW)).toBeNull();
  // The newest counts, wherever it is in the list.
  expect(nextLinkAt(ago(1, 200), [], NOW)).toBe(NOW + 14 * MINUTE);
  expect(nextLinkAt(ago(200, 1), [], NOW)).toBe(NOW + 14 * MINUTE);
  expect(nextLinkAt(ago(1), [], NOW, { gap: false })).toBeNull();
});

test("one person gets 5 links in 24 hours, without the wait too", () => {
  const four = ago(100, 200, 300, 400);
  expect(nextLinkAt(four, [], NOW)).toBeNull();
  const five = [...four, ...ago(60 * 20)];
  for (const gap of [true, false]) {
    expect(nextLinkAt(five, [], NOW, { gap })).toBe(NOW + 4 * HOUR);
  }
  // A sixth, sent all the same: the fifth newest is what counts.
  expect(nextLinkAt([...ago(50), ...five], [], NOW)).toBe(
    NOW + 24 * HOUR - 400 * MINUTE,
  );
  expect(nextLinkAt([...four, ...ago(60 * 24)], [], NOW)).toBeNull();
});

test("one sender sends 20 links in 24 hours, to anyone", () => {
  const sent = (count: number) =>
    ago(...Array.from({ length: count }, (_, i) => 60 + i));
  expect(nextLinkAt([], sent(19), NOW)).toBeNull();
  for (const gap of [true, false]) {
    expect(nextLinkAt([], sent(20), NOW, { gap })).toBe(
      NOW + 24 * HOUR - 79 * MINUTE,
    );
  }
});

test("the longest wait counts", () => {
  const twenty = ago(...Array.from({ length: 20 }, () => 23 * 60));
  expect(nextLinkAt(ago(1), twenty, NOW)).toBe(NOW + HOUR);
  expect(nextLinkAt(ago(1), [], NOW)).toBe(NOW + 14 * MINUTE);
});

test("how long is rounded up", () => {
  expect(inHowLong(NOW + 1, NOW)).toBe("in 1 minute");
  expect(inHowLong(NOW + 11 * MINUTE + 1, NOW)).toBe("in 12 minutes");
  expect(inHowLong(NOW + 59 * MINUTE, NOW)).toBe("in 59 minutes");
  expect(inHowLong(NOW + HOUR, NOW)).toBe("in 1 hour");
  expect(inHowLong(NOW + HOUR + 1, NOW)).toBe("in 2 hours");
});
