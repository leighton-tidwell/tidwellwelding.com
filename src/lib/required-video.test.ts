import { describe, expect, test } from "vitest";
import { type Event, open, step } from "./required-video";
import { type Call, fakePage, TICK_MS } from "./required-video.testing";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Sent to the furthest point, the video starts this far before it. */
const LEAD = 250;

type Page = ReturnType<typeof watch>;
type Answer = Extract<Event, { type: "reported" }>["answer"];
/** What the server says to a report, or null for no answer. */
type Server = (report: Extract<Call, { do: "report" }>) => Answer | null;

/** A page whose calls are answered at the next tick. */
function watch({
  furthestMs = 0,
  lengthMs = MINUTE,
  fileMs,
  landsOffMs,
}: {
  furthestMs?: number;
  lengthMs?: number | null;
  fileMs?: number;
  landsOffMs?: number;
} = {}) {
  const got = { play: 0, furthestMs, lengthMs };
  const page = fakePage(got, fileMs, landsOffMs);
  let savedMs = furthestMs;
  let answered = 0;
  const saves: Server = ({ positionMs }) => {
    savedMs = Math.max(savedMs, positionMs);
    const finished = lengthMs !== null && savedMs >= lengthMs - SECOND;
    return { state: "saved", finished, furthestMs: savedMs, lengthMs };
  };
  const it = {
    ...page,
    saves,
    server: saves,
    /** An answer that changes nothing. */
    says: (state: "repeat" | "elsewhere"): Server => {
      return () => ({ state, furthestMs: savedMs, lengthMs });
    },
    ahead: (limitMs: number): Server => {
      return () => ({ state: "ahead", limitMs, furthestMs: savedMs, lengthMs });
    },
    answer() {
      // Not the calls that these answers lead to.
      const waiting = page.calls.length;
      for (; answered < waiting; answered++) {
        const sent = page.calls[answered];
        if (sent?.do === "start") {
          const answer = { play: sent.call, furthestMs: savedMs, lengthMs };
          page.emit({ type: "started", call: sent.call, answer });
        } else if (sent) {
          const answer = it.server(sent);
          if (answer) page.emit({ type: "reported", call: sent.call, answer });
        }
      }
    },
    pass(ms: number) {
      for (let gone = 0; gone < ms; gone += TICK_MS) {
        page.tick();
        it.answer();
      }
    },
    places: () => page.reports().map((report) => report.positionMs),
    /** The places sent since the last look. */
    since(from: number) {
      return it.places().slice(from);
    },
  };
  return it;
}

/** A page with a server that takes time to hear and to answer, and that takes
 * a place only when enough time went by for it. `oneWay` is how long it takes
 * for what is sent at that time. */
function farAway(oneWay: (now: number) => number) {
  const lengthMs = 10 * MINUTE;
  const page = fakePage({ play: 0, furthestMs: 0, lengthMs });
  const server = { atMs: 0, furthestMs: 0, heardAt: 0 };
  const coming: { at: number; run: () => void }[] = [];
  let now = 0;
  let sent = 0;
  let gone = false;
  /** Busy: what comes in has to wait, and it tells nothing. */
  let busy = false;
  const waiting: Event[] = [];
  /** One way of the line: everything on it arrives in the order it was sent. */
  const line = () => {
    let at = 0;
    return (run: () => void) => {
      at = Math.max(at, now + oneWay(now));
      coming.push({ at, run });
    };
  };
  const toServer = line();
  const toPage = line();
  function hear(call: Call) {
    const paidMs = Math.min(now - server.heardAt, 30 * SECOND);
    const limitMs = Math.max(server.furthestMs, server.atMs + paidMs);
    const { furthestMs } = server;
    if (call.do === "start") {
      Object.assign(server, { atMs: furthestMs, heardAt: now });
      const answer = { play: call.call, furthestMs, lengthMs };
      return toPage(() =>
        answered({ type: "started", call: call.call, answer }),
      );
    }
    let answer: Answer = { state: "ahead", limitMs, furthestMs, lengthMs };
    if (call.positionMs <= limitMs + 5 * SECOND) {
      server.atMs = Math.min(call.positionMs, limitMs);
      server.furthestMs = Math.max(furthestMs, server.atMs);
      server.heardAt = now;
      const saved = { finished: false, furthestMs: server.furthestMs };
      answer = { state: "saved", ...saved, lengthMs };
    }
    toPage(() => answered({ type: "reported", call: call.call, answer }));
  }
  function answered(event: Event) {
    if (busy) waiting.push(event);
    else if (!gone) page.emit(event);
  }
  function send() {
    for (; sent < page.calls.length; sent++) {
      const call = page.calls[sent] as Call;
      toServer(() => hear(call));
    }
  }
  return {
    ...page,
    pass(ms: number) {
      for (const end = now + ms; now < end; ) {
        send();
        page.unheard(50);
        now += 50;
        for (const next of coming.filter(({ at }) => at <= now)) {
          coming.splice(coming.indexOf(next), 1);
          next.run();
        }
        if (now % TICK_MS === 0 && !gone && !busy) {
          page.tell();
          page.early();
        }
      }
    },
    busy(ms: number) {
      busy = true;
      this.pass(ms);
      busy = false;
      for (const event of waiting.splice(0)) page.emit(event);
      page.tell();
    },
    /** What was sent still gets there. No answer does. */
    leave() {
      page.emit({ type: "hidden" });
      gone = true;
      this.pass(10 * SECOND);
      return server.furthestMs;
    },
  };
}

describe("skipping", () => {
  test("a jump ahead goes back to the furthest point and says so", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.moveTo(40 * SECOND);
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
    expect(page.shown()).toMatchObject({
      phase: "playing",
      blocked: true,
      furthestMs: 5 * SECOND,
    });
    page.pass(5 * SECOND);
    expect(page.shown().blocked).toBe(false);
  });

  test("going back, and forward up to the furthest point, is free", () => {
    const page = watch({ furthestMs: 30 * SECOND });
    page.play();
    page.pass(SECOND);
    for (const to of [3 * SECOND, 20 * SECOND, 30.7 * SECOND]) {
      page.moveTo(to);
      page.pass(SECOND);
      expect(page.video.atMs).toBeCloseTo(to + SECOND);
      expect(page.shown().blocked).toBe(false);
    }
  });

  test.each([-200, 40, 240])(
    "a browser that lands %i ms off goes on from the furthest point",
    (landsOffMs) => {
      const page = watch({ furthestMs: 30 * SECOND, landsOffMs });
      const landed = 30 * SECOND - LEAD + landsOffMs;
      expect(page.video.atMs).toBe(landed);
      expect(page.shown().blocked).toBe(false);
      page.play();
      page.pass(2 * SECOND);
      expect(page.shown().furthestMs).toBe(landed + 2 * SECOND);
    },
  );

  test.each([
    ["2 ms", 2, false],
    ["300 ms", 300, false],
    ["1.5 seconds", 1500, true],
  ])(
    "going back and then to %s past the furthest point stops there",
    (_, pastMs, blocked) => {
      const page = watch();
      page.play();
      page.pass(9 * SECOND);
      page.pause();
      page.moveTo(2 * SECOND);
      page.pass(SECOND);
      page.moveTo(9 * SECOND + pastMs);
      expect(page.video.atMs).toBe(9 * SECOND - LEAD);
      expect(page.shown()).toMatchObject({ blocked, furthestMs: 9 * SECOND });
    },
  );

  test("time that stood still, or was paused, does not pay for a jump", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    // Waiting for the file, and no event says so.
    page.video.paused = true;
    page.pass(20 * SECOND);
    page.video.paused = false;
    page.moveTo(12 * SECOND);
    expect(page.shown()).toMatchObject({
      blocked: true,
      furthestMs: 5 * SECOND,
    });
    page.pause();
    page.pass(20 * SECOND);
    expect(page.shown().blocked).toBe(false);
    page.video.atMs = 12 * SECOND;
    page.tell();
    expect(page.shown()).toMatchObject({
      blocked: true,
      furthestMs: 5 * SECOND,
    });
  });

  test("leaving the page many times does not look like a jump ahead", () => {
    const page = watch({ lengthMs: 10 * MINUTE });
    for (let i = 0; i < 20; i++) {
      page.play();
      page.pass(SECOND);
      page.unheard(200);
      page.emit({ type: "hidden" });
      page.pass(SECOND);
    }
    expect(page.shown()).toMatchObject({ phase: "paused", blocked: false });
    expect(page.video.atMs).toBe(24 * SECOND);
  });

  test("many pauses, each noticed a little late, are not a jump ahead", () => {
    const page = watch({ lengthMs: 10 * MINUTE });
    for (let i = 0; i < 100; i++) {
      page.play();
      page.pass(2 * TICK_MS);
      page.unheard(13);
      page.pause();
      expect(page.shown().blocked).toBe(false);
    }
    expect(page.video.atMs).toBeCloseTo(51.3 * SECOND);
  });

  test("a page that was busy while it began to play keeps that time", () => {
    const page = watch();
    page.pass(20 * SECOND);
    page.video.paused = false;
    page.unheard(1.6 * SECOND);
    page.early();
    page.pause();
    expect(page.video.atMs).toBe(1.6 * SECOND);
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: 1.6 * SECOND,
    });
    // Also after a slow seek, however many ticks that took.
    for (let ticks = 0; ticks < 8; ticks++) {
      const slow = watch({ furthestMs: 20 * SECOND });
      slow.play();
      slow.answer();
      slow.stall(true);
      for (let i = 0; i < ticks; i++) {
        slow.unheard(TICK_MS);
        slow.early(true);
      }
      slow.stall(false);
      slow.unheard(SECOND);
      slow.behind(SECOND);
      slow.early();
      slow.behind(0);
      slow.tell();
      expect(slow.video.atMs).toBe(21 * SECOND - LEAD);
    }
  });

  test("all it played while no event came counts", () => {
    const page = watch();
    page.play();
    for (let i = 0; i < 20; i++) {
      page.unheard(TICK_MS);
      page.early();
    }
    page.tell();
    expect(page.shown()).toMatchObject({
      phase: "playing",
      furthestMs: 5 * SECOND,
    });
  });

  test.each(
    [0.1, 0.3, 0.5].flatMap((backS) =>
      [1.5, 2.5].map((busyS) => [backS, busyS] as const),
    ),
  )(
    "a page that was busy after going back %f s keeps the %f s it played",
    (backS, busyS) => {
      const page = watch();
      page.play();
      page.pass(3 * SECOND);
      page.video.atMs -= backS * SECOND;
      page.unheard(busyS * SECOND);
      // Both events come late.
      page.tell(true);
      page.tell();
      const at = (3 - backS + busyS) * SECOND;
      expect(page.video.atMs).toBe(at);
      expect(page.shown()).toMatchObject({ blocked: false, furthestMs: at });
    },
  );

  test("after a jump it goes on from the last place the page saw", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.unheard(2 * SECOND);
    page.moveTo(SECOND);
    page.pass(TICK_MS);
    expect(page.places()).toEqual([3 * SECOND, SECOND + TICK_MS]);
  });

  test("playing further on does not count until the part before is played", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.video.atMs = 8 * SECOND;
    page.unheard(2 * SECOND);
    page.tell();
    expect(page.video.atMs).toBe(3 * SECOND - LEAD);
    expect(page.shown()).toMatchObject({
      blocked: true,
      furthestMs: 3 * SECOND,
    });
    page.pass(5 * SECOND);
    expect(page.shown().furthestMs).toBe(8 * SECOND - LEAD);
    // It follows the place of the video.
    page.pass(SECOND);
    expect(page.shown().furthestMs).toBe(9 * SECOND - LEAD);
  });

  test.each([33, 3.1])(
    "a jump that the browser has as played earns nothing: now at %f s",
    (atS) => {
      const page = watch();
      page.play();
      page.pass(3 * SECOND);
      page.pause();
      // The wait doesn't pay for it.
      page.pass(MINUTE);
      const sent = page.places().length;
      // Playing and jumping, all before the page hears of it.
      page.video.paused = false;
      page.unheard(100);
      page.record(0, 33 * SECOND);
      page.video.atMs = atS * SECOND;
      page.tell();
      expect(page.shown()).toMatchObject({
        phase: "paused",
        blocked: atS === 33,
        furthestMs: 3 * SECOND,
      });
      page.pass(TICK_MS);
      expect(page.video.atMs).toBe(3 * SECOND - LEAD);
      page.play();
      page.pass(2 * SECOND);
      expect(page.shown().furthestMs).toBe(5 * SECOND - LEAD);
      expect(page.since(sent)[0]).toBe(3 * SECOND);
      expect(Math.max(...page.places())).toBe(3 * SECOND);
    },
  );

  test.each([0.3, 1.6, 4])(
    "a tick before the pause is heard doesn't take %f s for a jump",
    (busyS) => {
      const page = watch();
      page.play();
      page.pass(3 * SECOND);
      page.unheard(busyS * SECOND);
      page.behind(busyS * SECOND);
      page.video.paused = true;
      page.early();
      page.behind(0);
      page.tell();
      expect(page.shown().blocked).toBe(false);
      expect(page.shown().furthestMs).toBe((3 + busyS) * SECOND);
      expect(page.video.atMs).toBe((3 + busyS) * SECOND);
    },
  );

  test.each([true, false])(
    "nor what it played before anybody heard that it plays (paused again: %s)",
    (paused) => {
      const page = watch();
      page.play();
      page.pass(3 * SECOND);
      page.pause();
      page.video.paused = false;
      page.unheard(1.6 * SECOND);
      page.behind(1.6 * SECOND);
      page.video.paused = paused;
      page.early();
      page.behind(0);
      page.tell();
      expect(page.shown().blocked).toBe(false);
      expect(page.video.atMs).toBe(4.6 * SECOND);
    },
  );

  test.each([
    ["going back", 2 * SECOND, true, 5],
    ["going back, already there", 2 * SECOND, false, 5],
    ["going back to the last place it knew", 5 * SECOND, true, 5],
    ["going a little further on in a watched part", 6 * SECOND, true, 6],
    ["a quick pause", 7.5 * SECOND, false, 7.5],
  ])("nor one before %s is heard", (_, toMs, seeking, furthestS) => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.unheard(2.5 * SECOND);
    page.behind(2.5 * SECOND);
    page.video.atMs = toMs;
    page.early(seeking);
    page.behind(0);
    page.tell();
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: furthestS * SECOND,
    });
    expect(page.video).toMatchObject({ atMs: toMs, paused: false });
  });

  test("nor one before a step further on in the middle of what is watched", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.moveTo(4 * SECOND);
    page.unheard(4 * SECOND);
    page.behind(3 * SECOND);
    page.video.atMs = 4.5 * SECOND;
    page.early(true);
    page.behind(0);
    page.tell();
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: 5 * SECOND,
    });
  });

  test("nor one before a step to another part that was played", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    const answer = { play: 1, furthestMs: 20 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    page.pass(5 * SECOND);
    page.moveTo(2 * SECOND);
    // It plays on to 8 s, and only its events bring that into the record.
    page.stall(true);
    page.unheard(6 * SECOND);
    page.video.atMs = 21 * SECOND;
    page.early();
    page.record(2 * SECOND, 8 * SECOND);
    page.tell();
    expect(page.video.atMs).toBe(21 * SECOND);
  });

  test.each([0, 0.6])(
    "the first tick after the page stood still sends the place it is at (%f ms past)",
    (pastMs) => {
      const page = watch();
      page.play();
      page.pass(8 * SECOND);
      page.unheard(4 * SECOND);
      page.behind(pastMs);
      page.early();
      expect(page.places().at(-1)).toBe(12 * SECOND - Math.ceil(pastMs));
    },
  );

  test("nor does the time it waits after a seek, with nothing played there yet", () => {
    const page = watch({ furthestMs: 20 * SECOND });
    page.play();
    page.stall(true);
    page.pass(30 * SECOND);
    page.record(20 * SECOND - LEAD, 45 * SECOND);
    page.video.atMs = 45 * SECOND;
    page.tell();
    expect(page.shown().furthestMs).toBe(20 * SECOND);
  });

  test("a pause doesn't pay for a jump", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.pause();
    page.pass(MINUTE);
    page.record(0, 33 * SECOND);
    page.video.atMs = 33 * SECOND;
    page.tell();
    expect(page.shown().furthestMs).toBe(3 * SECOND);
    // Nor a wait in which a step back never landed.
    for (const [paused, ms] of [
      [true, 4 * SECOND],
      [false, 6 * SECOND],
      [true, 60 * MINUTE],
      [false, 60 * MINUTE],
    ] as const) {
      const slept = watch();
      slept.play();
      slept.pass(20 * SECOND);
      if (paused) slept.pause();
      slept.stall(true);
      slept.video.atMs = 19 * SECOND;
      slept.tell(true);
      slept.unheard(ms);
      slept.early(true);
      slept.record(0, 23 * SECOND);
      slept.video.atMs = 23 * SECOND;
      slept.tell();
      expect(slept.shown().furthestMs).toBe(20 * SECOND);
    }
  });

  test("small jumps that the browser has as played don't add up", () => {
    const page = watch();
    for (let i = 1; i <= 30; i++) {
      page.play();
      page.pass(2 * TICK_MS);
      const from = page.video.atMs;
      page.video.atMs += 600;
      page.record(from, page.video.atMs);
      page.tell();
      const most = i * 2 * TICK_MS + 2 * SECOND;
      expect(page.shown().furthestMs).toBeLessThan(most);
      page.pass(TICK_MS);
    }
  });

  test("a video that plays a little faster than the clock is not a jump", () => {
    const page = watch({ lengthMs: 20 * MINUTE });
    page.play();
    for (let i = 0; i < 2400; i++) {
      page.video.rate = 1.03;
      page.unheard(TICK_MS);
      page.video.rate = 1;
      page.tell();
      page.early();
      page.answer();
    }
    expect(page.shown().phase).toBe("playing");
    expect(page.shown().furthestMs).toBeCloseTo(10.3 * MINUTE);
  });

  test("a record that keeps growing faster than the clock is not believed", () => {
    const page = watch({ lengthMs: 20 * MINUTE });
    page.play();
    for (let i = 0; i < 240; i++) {
      page.video.rate = 1.15;
      page.unheard(TICK_MS);
      page.video.rate = 1;
      page.tell();
      page.early();
      page.answer();
    }
    expect(page.shown().phase).toBe("paused");
    expect(page.shown().furthestMs).toBeLessThan(15 * SECOND);
  });

  test("the time a video stood still doesn't pay for a jump", () => {
    const page = watch();
    page.play();
    page.pass(10 * SECOND);
    page.stall(true);
    page.pass(20 * SECOND);
    expect(page.shown()).toMatchObject({
      phase: "playing",
      furthestMs: 10 * SECOND,
    });
    // The browser has the jump as played.
    page.record(0, 30 * SECOND);
    page.video.atMs = 30 * SECOND;
    page.tell();
    expect(page.shown().furthestMs).toBe(10 * SECOND);
    expect(Math.max(...page.places())).toBe(10 * SECOND);
    // Nor does a long wait for a step back to land.
    const hung = watch();
    hung.play();
    hung.pass(20 * SECOND);
    hung.stall(true);
    hung.video.atMs = 18 * SECOND;
    hung.tell(true);
    for (let i = 0; i < 100; i++) {
      hung.unheard(TICK_MS);
      hung.early(true);
      hung.answer();
    }
    hung.record(0, 45 * SECOND);
    hung.video.atMs = 45 * SECOND;
    hung.tell();
    expect(hung.shown().furthestMs).toBe(20 * SECOND);
  });

  test.each([
    ["paused", 95, 200],
    ["paused", 500, 200],
    ["playing", 50, 10],
    ["playing", 95, 40],
    ["playing", 240, 0],
  ])(
    "small jumps ahead, over and over, earn nothing: %s, %i ms",
    (how, byMs, waitMs) => {
      const page = watch();
      page.play();
      page.pass(SECOND);
      for (let i = 0; i < 100; i++) {
        if (how === "paused") page.pause();
        page.moveTo(page.shown().furthestMs + byMs / 2);
        page.unheard(waitMs);
        page.moveTo(page.shown().furthestMs + byMs);
        page.early();
        page.unheard(waitMs);
        page.play();
        page.unheard(10);
        // No event says that this is a jump.
        page.video.atMs += byMs;
        page.tell();
        expect(page.shown().furthestMs).toBeLessThanOrEqual(page.played());
      }
      expect(page.played()).toBeLessThan((how === "paused" ? 2 : 10) * SECOND);
    },
  );

  test("a jump that no event tells about is stopped, playing or paused", () => {
    const page = watch();
    page.play();
    page.unheard(200);
    page.early();
    page.unheard(200);
    page.pause();
    expect(page.shown().furthestMs).toBe(400);
    page.unheard(50);
    page.video.atMs = 900;
    page.play();
    expect(page.shown().furthestMs).toBe(400);
    expect(page.video.atMs).toBe(400 - LEAD);
  });

  test("a place rounded to just past what was played is not sent", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.pause();
    page.moveTo(3 * SECOND + 1);
    const sent = page.places().length;
    page.moveTo(SECOND);
    page.pass(2 * TICK_MS);
    expect(page.since(sent)).toEqual([3 * SECOND, SECOND]);
  });

  test("5 ms past the furthest point goes back", () => {
    const page = watch({ furthestMs: 5 * SECOND });
    page.moveTo(5005);
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
  });

  test("a place rounded to just past what was played is not a jump", () => {
    const page = watch({ furthestMs: 5 * SECOND, lengthMs: 9 * SECOND });
    page.moveTo(5000.6);
    // Rounding alone doesn't send it back.
    expect(page.video.atMs).toBe(5000.6);
    page.play();
    page.tick();
    // On purpose 5000 now, and not 5250.6: only parts that join move it. It
    // plays on from just before, and nobody did anything wrong.
    expect(page.shown()).toMatchObject({ furthestMs: 5000, blocked: false });
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
    page.pass(2 * TICK_MS);
    expect(page.shown().furthestMs).toBe(5250);
    page.pass(5 * SECOND);
    expect(page.shown().phase).toBe("finished");
  });

  test("playing on from there is not a jump with one late look either", () => {
    const page = watch({ furthestMs: 5 * SECOND, lengthMs: 9 * SECOND });
    page.moveTo(5000.6);
    page.play();
    page.unheard(2 * SECOND);
    page.tell();
    expect(page.shown()).toMatchObject({ furthestMs: 5000, blocked: false });
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
  });

  test("playing from 0.96 ms goes on from there, and finishes", () => {
    const page = watch({ lengthMs: 9 * SECOND });
    page.moveTo(0.9635022096335888);
    page.play();
    page.tick();
    expect(page.shown().blocked).toBe(false);
    expect(page.shown().furthestMs).toBeCloseTo(TICK_MS + 0.96);
    expect(page.video.atMs).toBeCloseTo(TICK_MS + 0.96);
    page.pass(9 * SECOND);
    expect(page.shown().phase).toBe("finished");
  });

  test("the furthest point is what played, also in parts of a millisecond", () => {
    let seed = 1;
    /** Between 0 and 1, the same ones on every run. */
    const next = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    let unplayedMs = 0;
    for (let session = 0; session < 200; session++) {
      const page = watch({ furthestMs: next() < 0.5 ? 0 : next() * 9000 });
      for (let i = 0; i < 12; i++) {
        const { furthestMs } = page.shown();
        const to = next() < 0.7 ? furthestMs + next() * 1.5 : next() * 9000;
        page.moveTo(to);
        if (next() < 0.7) page.play();
        else page.pause();
        for (let ticks = next() * 8; ticks > 0; ticks--) {
          page.tick(next() * TICK_MS);
          page.answer();
          const { furthestMs: nowMs } = page.shown();
          // Only the very start may begin that late.
          const playedMs = page.played(LEAD);
          unplayedMs = Math.max(unplayedMs, nowMs - playedMs);
        }
      }
    }
    expect(unplayedMs).toBe(0);
  });

  test("moving on bit by bit while paused earns nothing", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.pause();
    for (let i = 0; i < 40; i++) {
      page.unheard(TICK_MS);
      page.video.atMs += 200;
      page.tell();
      page.early();
    }
    expect(page.shown().furthestMs).toBe(5 * SECOND);
  });

  test("pressing play somewhere further on does not count the pause", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.pause();
    page.pass(20 * SECOND);
    page.video.atMs = 12 * SECOND;
    page.play();
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
    expect(page.shown()).toMatchObject({
      blocked: true,
      furthestMs: 5 * SECOND,
    });
  });

  test("a jump that only ticks tell about is stopped at the fourth", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.stall(true);
    page.video.atMs = 20 * SECOND;
    for (let i = 0; i < 3; i++) {
      page.unheard(TICK_MS);
      page.early();
      expect(page.video.atMs).toBe(20 * SECOND);
    }
    page.early();
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
    expect(page.places()).toEqual([5 * SECOND]);
  });

  test("nor does a long wait for an event that doesn't come", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.stall(true);
    page.video.atMs = 2 * SECOND;
    for (let i = 0; i < 120; i++) {
      page.unheard(TICK_MS);
      page.early(true);
    }
    page.record(0, 25 * SECOND);
    page.video.atMs = 25 * SECOND;
    page.tell();
    expect(page.shown().furthestMs).toBe(5 * SECOND);
    // Nor with ticks so far apart that the second one is a full look.
    const slow = watch();
    slow.play();
    slow.pass(20 * SECOND);
    slow.stall(true);
    slow.video.atMs = 18 * SECOND;
    slow.tell(true);
    for (let i = 0; i < 2; i++) {
      slow.unheard(4.9 * SECOND);
      slow.early(true);
    }
    slow.record(0, 28 * SECOND);
    slow.video.atMs = 28 * SECOND;
    slow.tell();
    expect(slow.shown().furthestMs).toBe(20 * SECOND);
  });

  test.each([1, 2])(
    "a record that is wrong is not kept until later: %i ticks",
    (ticks) => {
      const wait = (record: boolean) => {
        const page = watch({ lengthMs: 2 * MINUTE });
        page.play();
        page.pass(10 * SECOND);
        page.stall(true);
        page.moveTo(35 * SECOND);
        expect(page.video.atMs).toBe(10 * SECOND - LEAD);
        if (record) page.record(10 * SECOND, 35 * SECOND);
        for (let i = 0; i < ticks; i++) {
          page.unheard(TICK_MS);
          page.early(true);
        }
        page.unheard(MINUTE);
        page.early(true);
        return page;
      };
      const page = wait(true);
      page.tick();
      page.moveTo(10 * SECOND);
      expect(page.shown().furthestMs).toBe(10 * SECOND);
      // A right one waits as before, and the video stays as it is.
      const right = wait(false);
      expect(right.video).toMatchObject({
        atMs: 10 * SECOND - LEAD,
        paused: false,
      });
      right.stall(false);
      right.pass(5 * SECOND);
      expect(right.shown().furthestMs).toBe(15 * SECOND - LEAD);
    },
  );

  test("a record that is wrong at another place is not kept until later", () => {
    const page = watch({ lengthMs: 2 * MINUTE });
    page.play();
    page.pass(10 * SECOND);
    page.video.atMs = 5 * SECOND;
    page.record(5 * SECOND, 35 * SECOND);
    page.early();
    page.unheard(MINUTE);
    page.tell();
    page.tick();
    expect(page.shown().furthestMs).toBe(10 * SECOND);
  });

  /** Everywhere somebody can be when they jump. */
  const states: Record<string, () => Page> = {
    opened: () => watch(),
    starting: () => {
      const page = watch();
      page.play();
      return page;
    },
    playing: () => {
      const page = watch();
      page.play();
      page.pass(12 * SECOND);
      return page;
    },
    paused: () => {
      const page = watch();
      page.play();
      page.pass(12 * SECOND);
      page.pause();
      page.pass(SECOND);
      return page;
    },
    resumed: () => {
      const page = watch({ furthestMs: 20 * SECOND });
      page.play();
      page.pass(3 * SECOND);
      return page;
    },
    "waiting at the end": () => {
      const page = watch({ furthestMs: 50 * SECOND });
      page.server = page.says("repeat");
      page.play();
      page.pass(12 * SECOND);
      return page;
    },
    'told "ahead"': () => {
      const page = watch();
      page.play();
      page.pass(9 * SECOND);
      page.server = page.ahead(2 * SECOND);
      page.pass(2 * SECOND);
      page.server = page.saves;
      return page;
    },
    "waiting for an answer": () => {
      const page = watch();
      page.play();
      page.pass(9 * SECOND);
      page.server = () => null;
      page.pass(2 * SECOND);
      return page;
    },
    "taken over": () => {
      const page = watch();
      page.play();
      page.server = page.says("elsewhere");
      page.pass(12 * SECOND);
      return page;
    },
  };
  const jumps: Record<string, (page: Page) => void> = {
    "one big jump": (page) => page.moveTo(55 * SECOND),
    "to the very end": (page) => page.moveTo(MINUTE),
    "many small jumps": (page) => {
      for (let i = 0; i < 500; i++) page.moveTo(page.video.atMs + 90);
    },
    "many small jumps while time goes by": (page) => {
      for (let i = 0; i < 100; i++) {
        page.moveTo(page.video.atMs + 400);
        page.pass(TICK_MS);
      }
    },
    "a small jump now and then": (page) => {
      for (let i = 0; i < 10; i++) {
        page.moveTo(page.video.atMs + 90);
        page.pass(SECOND);
      }
    },
    "back, then far ahead": (page) => {
      page.moveTo(SECOND);
      page.pass(SECOND);
      page.moveTo(50 * SECOND);
    },
    "without the browser saying it is a jump": (page) => {
      page.video.atMs = 45 * SECOND;
      page.tell();
    },
  };
  test.each(
    Object.keys(states).flatMap((state) =>
      Object.keys(jumps).map((jump) => [state, jump] as const),
    ),
  )("%s, %s: no jumped-over place is ever sent", (state, jump) => {
    const page = states[state]?.() as Page;
    let checked = 0;
    const check = () => {
      for (; checked < page.places().length; checked++) {
        expect(page.places()[checked]).toBeLessThanOrEqual(page.played());
      }
      expect(page.video.atMs).toBeLessThanOrEqual(page.played() + SECOND);
    };
    check();
    jumps[jump]?.(page);
    check();
    page.play();
    for (let i = 0; i < 100; i++) {
      page.pass(TICK_MS);
      check();
    }
    page.pause();
    page.emit({ type: "again" });
    page.pass(SECOND);
    page.play();
    page.pass(12 * SECOND);
    check();
    expect(checked).toBeGreaterThan(0);
  });
});

describe("following the place of the video", () => {
  /** Plays for so long, and then a look comes. */
  const played = (ms: number, lengthMs = MINUTE) => {
    const page = watch({ lengthMs });
    page.play();
    page.pass(ms);
    return page;
  };

  test("while it loads, the furthest point stays with the video", () => {
    const page = played(5 * SECOND);
    page.stall(true);
    for (let i = 1; i <= 8; i++) {
      page.record(5 * SECOND, 5 * SECOND + i * TICK_MS);
      page.pass(TICK_MS);
    }
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: 5 * SECOND,
    });
  });

  test.each([-0.3, 0, 0.2, 0.7, 5])(
    "the phone's own slider, %f s from the furthest point: it goes on from just before it",
    (byS) => {
      const page = played(5 * SECOND);
      page.movedTo((5 + byS) * SECOND);
      expect(page.video).toMatchObject({ atMs: 4.5 * SECOND, paused: false });
      page.record(4 * SECOND, (5 + Math.min(byS, 0.7)) * SECOND);
      page.tell();
      expect(page.shown().furthestMs).toBe(5 * SECOND);
      page.pass(TICK_MS);
      expect(page.shown()).toMatchObject({
        blocked: byS === 5,
        furthestMs: 5 * SECOND,
      });
      page.pass(2 * SECOND - TICK_MS);
      expect(page.shown().furthestMs).toBe(6.5 * SECOND);
    },
  );

  test("back with the phone's own slider, it plays on from there", () => {
    const page = played(8 * SECOND);
    page.movedTo(3 * SECOND);
    page.pass(6 * SECOND);
    expect(page.video.atMs).toBe(9 * SECOND);
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: 9 * SECOND,
    });
  });

  test("a control that is held: it goes on normally after it", () => {
    const page = played(5 * SECOND);
    for (let i = 0; i < 12; i++) {
      page.video.rate = 2;
      page.emit({ type: "outside" });
      page.unheard(60);
      page.tell();
      page.unheard(140);
    }
    expect(page.shown().furthestMs).toBe(5 * SECOND);
    page.pass(TICK_MS);
    expect(page.video).toMatchObject({ atMs: 4.5 * SECOND, rate: 1 });
    page.pass(3 * SECOND);
    expect(page.shown().furthestMs).toBe(7.5 * SECOND);
  });

  test("a look while it is on its way: it goes on normally after it", () => {
    const page = played(5 * SECOND);
    page.video.atMs = 5.2 * SECOND;
    page.record(0, 5.2 * SECOND);
    page.tell(true, "tick", true);
    page.tell();
    expect(page.shown().furthestMs).toBe(5 * SECOND);
    page.pass(TICK_MS);
    expect(page.video.atMs).toBe(4.5 * SECOND);
  });

  test("a second move right after the first: it goes on normally after both", () => {
    const page = played(5 * SECOND);
    page.movedTo(6 * SECOND);
    expect(page.video.atMs).toBe(4.5 * SECOND);
    page.pass(TICK_MS);
    page.movedTo(5.4 * SECOND);
    expect(page.video.atMs).toBe(4.5 * SECOND);
    page.record(4.5 * SECOND, 5.4 * SECOND);
    page.tell();
    expect(page.shown().furthestMs).toBe(5 * SECOND);
    page.pass(SECOND);
    expect(page.shown().furthestMs).toBe(5.5 * SECOND);
  });

  /** The rules alone, with 5 s watched. */
  const rules = () => {
    const got = { play: 0, furthestMs: 5 * SECOND, lengthMs: MINUTE };
    const it = {
      state: open(got, 0),
      tell(event: Event, now: number) {
        const next = step(it.state, event, now);
        it.state = next.state;
        return next.commands;
      },
      look(atMs: number, now: number, more = {}) {
        const video = { atMs, played: [], paused: true, ended: false, rate: 1 };
        const event = { type: "video", ...video, seeking: false } as const;
        return it.tell({ ...event, ...more }, now);
      },
      /** Other controls moved it to there. */
      moved: (toMs: number, now: number, more = {}) =>
        it.tell({ type: "outside", toMs, ...more }, now),
    };
    return it;
  };
  const BACK = [{ do: "seek", toMs: 4.5 * SECOND }];
  const BACK_AT_ONCE = [{ do: "seek", toMs: 4.5 * SECOND, atOnce: true }];

  test("goes on once it is loaded and has settled", () => {
    const it = rules();
    it.tell({ type: "outside" }, 0);
    expect(it.look(6 * SECOND, 200)).toEqual([]);
    expect(it.look(6 * SECOND, 250, { pending: true })).toEqual([]);
    // It may never get there, so it goes back all the same.
    expect(it.look(6 * SECOND, 250, { seeking: true })).toEqual(BACK);
    expect(it.look(6 * SECOND, 250, { rate: 2 })).toEqual([
      { do: "normalSpeed" },
    ]);
    expect(it.look(6 * SECOND, 500)).toEqual(BACK);
    expect(it.look(5.1 * SECOND, 600)).toEqual(BACK);
    expect(it.look(4.7 * SECOND, 690, { seeking: true })).toEqual([]);
    expect(it.state.held).not.toBeNull();
    expect(it.look(4.7 * SECOND, 700)).toEqual([]);
    expect(it.state.held).toBeNull();
  });

  test("moved past just before the furthest point, it goes back at once", () => {
    const it = rules();
    expect(it.moved(4.5 * SECOND, 0)).toEqual([]);
    expect(it.moved(4.5 * SECOND + 1, 10)).toEqual(BACK_AT_ONCE);
    expect(it.state.blockedAt).toBeNull();
    // Each time, also while it still settles.
    expect(it.moved(40 * SECOND, 100)).toEqual(BACK_AT_ONCE);
    expect(it.state.blockedAt).toBe(100);
    expect(it.moved(5.2 * SECOND, 200)).toEqual(BACK_AT_ONCE);
    // The last one counts for how long it settles.
    expect(it.look(4.6 * SECOND, 449)).toEqual([]);
    expect(it.state.held).not.toBeNull();
    it.look(4.6 * SECOND, 450);
    expect(it.state).toMatchObject({ held: null, reachedMs: 5 * SECOND });
  });

  test("the page's own move that is told late doesn't go back at once", () => {
    expect(rules().moved(5.1 * SECOND, 0)).toEqual(BACK_AT_ONCE);
    const it = rules();
    expect(it.moved(5.1 * SECOND, 0, { late: true })).toEqual([]);
    expect(it.look(5.1 * SECOND, 249)).toEqual([]);
    // It never went back since, so nothing says that it played on from there.
    expect(it.look(5.1 * SECOND, 250)).toEqual(BACK);
  });

  test("a step back that is told late: only what playing on explains goes on", () => {
    for (const [atMs, back] of [
      [5.5 * SECOND, []],
      [5.5 * SECOND + 1, BACK],
    ] as const) {
      const it = rules();
      expect(it.moved(9 * SECOND, 0)).toEqual(BACK_AT_ONCE);
      expect(it.moved(5 * SECOND, 500, { late: true })).toEqual([]);
      // 0.75 s after the step back, and 0.25 s more.
      expect(it.look(atMs, 750)).toEqual(back);
      expect(it.state.held === null).toBe(back.length === 0);
      expect(it.state.reachedMs).toBe(5 * SECOND);
    }
  });

  test("moved again after the step back, it can't have played on from there", () => {
    const it = rules();
    expect(it.moved(9 * SECOND, 0)).toEqual(BACK_AT_ONCE);
    expect(it.moved(3 * SECOND, 100)).toEqual([]);
    expect(it.look(4.8 * SECOND, 350)).toEqual(BACK);
  });

  test("while it settles, a look on its way doesn't make it wait longer, and a new move does", () => {
    const it = rules();
    const onItsWay = { seeking: true, strayed: true };
    it.moved(6 * SECOND, 0);
    it.look(4.5 * SECOND, 200, onItsWay);
    it.look(4.5 * SECOND, 250);
    expect(it.state.held).toBeNull();
    it.moved(3 * SECOND, 1000);
    it.moved(3 * SECOND, 1200);
    it.look(3 * SECOND, 1449);
    expect(it.state.held).not.toBeNull();
    it.look(3 * SECOND, 1450);
    expect(it.state.held).toBeNull();
  });

  test.each([
    ["it played, so it plays on", false],
    ["it was paused, so it waits for the person", true],
  ])("moved to the end and back before any look: %s", (_, paused) => {
    const it = rules();
    it.look(4 * SECOND, 0, { paused: false });
    if (paused) it.look(4 * SECOND, 100);
    expect(it.moved(MINUTE, 200, { ended: true })).toEqual(BACK_AT_ONCE);
    it.look(4.5 * SECOND, 300);
    expect(it.state.playOn).toBe(false);
    it.look(4.5 * SECOND, 450);
    expect(it.state).toMatchObject({ held: null, playOn: !paused });
  });

  test.each([150, 240])("a landing %i ms late still finishes", (landsOffMs) => {
    for (const everyMs of [TICK_MS, 600]) {
      const lengthMs = 40 * SECOND;
      const page = watch({ furthestMs: 5 * SECOND, lengthMs, landsOffMs });
      page.play();
      page.pass(5 * SECOND);
      page.movedTo(20 * SECOND);
      page.pass(4 * SECOND);
      page.speed(2);
      // A look comes only this often.
      for (let gone = 0; gone < 45 * SECOND; gone += everyMs) {
        page.tick(everyMs);
        page.answer();
      }
      expect(page.shown().phase).toBe("finished");
    }
  });

  /** Back to the start after 0.1 s, on a browser that lands this late. */
  const backAtTheStart = (landsOffMs: number) => {
    const page = watch({ lengthMs: 40 * SECOND, landsOffMs });
    page.play();
    page.tick(100);
    page.moveTo(landsOffMs);
    return page;
  };

  test.each([150, 240])(
    "back in the first moment, landing %i ms late, still finishes",
    (landsOffMs) => {
      const page = backAtTheStart(landsOffMs);
      page.pass(2 * SECOND);
      expect(page.shown().furthestMs).toBe(landsOffMs + 2 * SECOND);
      page.pass(40 * SECOND);
      expect(page.shown().phase).toBe("finished");
    },
  );

  test("a part that begins more than 0.25 s in doesn't join the start", () => {
    const page = backAtTheStart(LEAD + 1);
    page.pass(5 * SECOND);
    expect(page.shown().furthestMs).toBe(100);
  });

  test.each([
    [true, 39.6],
    [true, 60],
    [false, 60],
  ])(
    "a move in the last half second still finishes (played: %s, to %f s)",
    (playing, toS) => {
      const page = played(39.5 * SECOND, 40 * SECOND);
      page.server = page.says("repeat");
      if (!playing) page.pause();
      page.movedTo(toS * SECOND);
      page.server = page.saves;
      page.pass(0.75 * SECOND);
      // Paused before the move, so it waits for the person.
      expect(page.video.paused).toBe(!playing);
      if (!playing) page.play();
      page.pass(2 * SECOND);
      expect(page.shown().phase).toBe("finished");
    },
  );

  test.each(["paused", "hidden"])(
    "%s meanwhile, it waits for the person",
    (how) => {
      const page = played(5 * SECOND, 40 * SECOND);
      page.movedTo(40 * SECOND);
      if (how === "hidden") page.emit({ type: "hidden" });
      else {
        page.movedTo(20 * SECOND);
        page.pause();
        page.movedTo(40 * SECOND);
      }
      page.pass(2 * SECOND);
      expect(page.video).toMatchObject({ atMs: 4.5 * SECOND, paused: true });
      page.play();
      page.pass(SECOND);
      expect(page.shown().furthestMs).toBe(5.5 * SECOND);
    },
  );

  test("in any order, it finishes with all of it played", () => {
    let seed = 7;
    /** Between 0 and 1, the same ones on every run. */
    const next = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    let unplayedMs = 0;
    for (let session = 0; session < 300; session++) {
      const page = watch({ lengthMs: 40 * SECOND });
      page.play();
      for (let i = 0; i < 30; i++) {
        const { furthestMs } = page.shown();
        const kind = next();
        if (kind < 0.4) page.movedTo(furthestMs + (next() - 0.4) * 1500);
        else if (kind < 0.6) page.moveTo(Math.max(0, furthestMs - 250));
        else if (kind < 0.8) page.speed(4);
        else page.pause();
        if (next() < 0.5) page.record(furthestMs - 100, page.video.atMs);
        page.tell();
        if (next() < 0.8) page.play();
        for (let ticks = next() * 5; ticks > 0; ticks--) {
          page.tick(next() * TICK_MS);
          page.answer();
          const { furthestMs: nowMs } = page.shown();
          unplayedMs = Math.max(unplayedMs, nowMs - page.played());
        }
      }
      page.play();
      page.pass(45 * SECOND);
      expect(page.shown().phase).toBe("finished");
    }
    expect(unplayedMs).toBe(0);
  });
});

describe("speed and starting", () => {
  test("any other speed goes back to 1", () => {
    const page = watch();
    page.play();
    page.speed(2);
    expect(page.video.rate).toBe(1);
    page.speed(0.5);
    expect(page.video.rate).toBe(1);
    // Changed, and no event says so.
    page.pass(2 * SECOND);
    page.video.rate = 2;
    page.tick();
    expect(page.video.rate).toBe(1);
  });

  test("also before it ever played", () => {
    const page = watch();
    page.speed(2);
    expect(page.video.rate).toBe(1);
  });

  test("opens at the furthest point, and only a person starts it", () => {
    const page = watch({ furthestMs: 20 * SECOND });
    expect(page.video.atMs).toBe(20 * SECOND - LEAD);
    expect(page.shown().furthestMs).toBe(20 * SECOND);
    page.pass(MINUTE);
    expect(page.calls).toEqual([]);
    expect(page.video.paused).toBe(true);
    expect(page.shown().phase).toBe("ready");
    page.video.atMs = 40 * SECOND;
    page.tell();
    expect(page.video.atMs).toBe(20 * SECOND - LEAD);
    page.play();
    expect(page.calls).toEqual([{ do: "start", call: 1 }]);
    expect(page.shown().phase).toBe("playing");
  });

  test("a video that nobody watched yet opens at 0", () => {
    const state = open({ play: 0, furthestMs: 0, lengthMs: MINUTE }, 0);
    const { commands } = step(state, { type: "loaded" }, 0);
    expect(commands).toEqual([{ do: "seek", toMs: 0 }]);
  });

  const further = { furthestMs: 35 * SECOND, lengthMs: MINUTE };
  test.each<[string, (page: ReturnType<typeof watch>) => void]>([
    [
      "before it starts",
      (page) => page.emit({ type: "got", answer: { play: 0, ...further } }),
    ],
    [
      "while it starts",
      (page) => {
        page.play();
        page.emit({ type: "got", answer: { play: 1, ...further } });
      },
    ],
    [
      "in the answer to its start",
      (page) => {
        page.play();
        const answer = { play: 1, ...further };
        page.emit({ type: "started", call: 1, answer });
      },
    ],
  ])("goes to where another device got: %s", (_, hear) => {
    const page = watch({ furthestMs: 20 * SECOND });
    hear(page);
    expect(page.video.atMs).toBe(35 * SECOND - LEAD);
    expect(page.shown()).toMatchObject({ ...further, blocked: false });
  });

  test("while it plays, news of its own reports doesn't move it", () => {
    const page = watch();
    page.play();
    page.pass(12 * SECOND);
    const answer = { play: 1, furthestMs: 11 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    expect(page.video.atMs).toBe(12 * SECOND);
    expect(page.shown()).toMatchObject({
      phase: "playing",
      savedMs: 11 * SECOND,
    });
  });

  test("played before the file was ready: says where it goes on from", () => {
    const page = watch({ furthestMs: 20 * SECOND });
    page.play();
    page.video.atMs = 0;
    page.tell();
    page.pass(3 * SECOND);
    page.emit({ type: "loaded" });
    expect(page.video.atMs).toBe(20 * SECOND - LEAD);
    page.pass(SECOND);
    expect(page.places().at(-1)).toBe(20 * SECOND - LEAD);
  });

  test("a file that loads again goes on from the place played here", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    expect(page.shown().savedMs).toBe(0);
    page.load();
    page.pass(TICK_MS);
    expect(page.video.atMs).toBe(5 * SECOND - LEAD);
    expect(page.shown()).toMatchObject({
      blocked: false,
      furthestMs: 5 * SECOND,
    });
    page.play();
    page.pass(3 * SECOND);
    expect(page.shown().furthestMs).toBe(8 * SECOND - LEAD);
  });

  test("a start answered late keeps what was played here meanwhile", () => {
    const page = watch();
    page.play();
    for (let i = 0; i < 40; i++) page.tick();
    page.moveTo(2 * SECOND);
    const answer = { play: 1, furthestMs: 4 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "started", call: 1, answer });
    expect(page.video.atMs).toBe(2 * SECOND);
    expect(page.places()).toEqual([10 * SECOND]);
  });

  test("late news of an earlier player does not stop this one", () => {
    const page = watch();
    page.play();
    const answer = { furthestMs: 0, lengthMs: MINUTE };
    page.emit({ type: "started", call: 1, answer: { play: 3, ...answer } });
    page.emit({ type: "got", answer: { play: 2, ...answer } });
    expect(page.shown().phase).toBe("playing");
  });

  test("a late answer to a start that was given up does nothing", () => {
    const page = watch();
    page.play();
    for (let i = 0; i < 125; i++) page.tick();
    expect(page.shown().phase).toBe("lost");
    page.emit({ type: "again" });
    page.play();
    const answer = { play: 1, furthestMs: 0, lengthMs: MINUTE };
    page.emit({ type: "started", call: 1, answer });
    page.tick(11 * SECOND);
    expect(page.reports()).toEqual([]);
  });

  test("a newer player, heard of before its own start is answered, stops it", () => {
    const page = watch();
    page.play();
    const answer = { furthestMs: 4 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "got", answer: { play: 2, ...answer } });
    // Then none counts here, because another video plays.
    page.emit({ type: "got", answer: { play: 0, ...answer } });
    page.emit({ type: "started", call: 1, answer: { play: 1, ...answer } });
    expect(page.shown()).toMatchObject({
      phase: "elsewhere",
      savedMs: 4 * SECOND,
    });
    expect(page.video.paused).toBe(true);
    // "Watch it here" makes this the newest one, whatever comes late.
    page.emit({ type: "again" });
    page.play();
    page.emit({ type: "got", answer: { play: 2, ...answer } });
    page.emit({ type: "started", call: 2, answer: { play: 3, ...answer } });
    page.emit({ type: "got", answer: { play: 2, ...answer } });
    expect(page.shown().phase).toBe("playing");
  });

  test("asking again while it plays does nothing", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.emit({ type: "again" });
    expect(page.calls).toHaveLength(1);
    expect(page.video.atMs).toBe(3 * SECOND);
  });
});

describe("reports", () => {
  test("numbers them from 1, about every 10 seconds, in whole ms", () => {
    const page = watch({ furthestMs: 0 });
    page.play();
    page.answer();
    page.tick(33.7);
    page.pass(31 * SECOND);
    const reports = page.reports();
    expect(reports.map((report) => report.report)).toEqual([1, 2, 3]);
    for (const [i, { positionMs, play }] of reports.entries()) {
      expect(play).toBe(1);
      expect(Number.isInteger(positionMs)).toBe(true);
      expect(Math.abs(positionMs - (i + 1) * 10 * SECOND)).toBeLessThan(SECOND);
    }
  });

  test("counts the 10 seconds from when the start is answered", () => {
    const page = watch();
    page.play();
    for (let i = 0; i < 32; i++) page.tick();
    page.answer();
    page.pass(9 * SECOND);
    expect(page.places()).toEqual([]);
    page.pass(SECOND + TICK_MS);
    expect(page.places()).toHaveLength(1);
  });

  test("on a pause and before playing on, and not while paused", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.pause();
    page.pass(MINUTE);
    expect(page.places()).toEqual([4 * SECOND]);
    page.play();
    page.pass(SECOND);
    expect(page.places()).toEqual([4 * SECOND, 4 * SECOND]);
    page.pause();
    page.pass(MINUTE);
    // Played and paused again, and only a tick that waits saw it play.
    const sent = page.places().length;
    page.video.paused = false;
    page.unheard(4 * SECOND);
    page.behind(4 * SECOND);
    page.early();
    page.behind(0);
    page.pause();
    page.pass(SECOND);
    expect(page.since(sent)).toEqual([9 * SECOND]);
  });

  test.each<[string, (page: ReturnType<typeof watch>) => void]>([
    ["an answer", (page) => page.answer()],
    ["leaving the page", (page) => page.emit({ type: "hidden" })],
  ])("%s right after a tick that waits sends no older place", (_, next) => {
    const page = watch();
    page.play();
    page.pass(10 * SECOND);
    page.tick();
    const sent = page.places();
    expect(sent).toEqual([10 * SECOND + TICK_MS]);
    page.unheard(10 * SECOND);
    page.behind(10 * SECOND);
    page.early();
    // The record is there, and no event told so yet.
    page.behind(0);
    next(page);
    page.tell();
    page.answer();
    expect(page.places()).toEqual([...sent, 20 * SECOND + TICK_MS]);
  });

  test("a step while paused is told before playing on", () => {
    const page = watch();
    page.play();
    page.pass(5 * SECOND);
    page.pause();
    page.pass(SECOND);
    page.moveTo(4.9 * SECOND);
    const sent = page.places().length;
    page.play();
    page.pass(TICK_MS);
    expect(page.since(sent)).toEqual([4.9 * SECOND]);
  });

  test("playing an earlier part first sends what the server doesn't have", () => {
    const page = watch();
    page.play();
    page.pass(8 * SECOND);
    page.server = page.says("repeat");
    page.pause();
    page.pass(MINUTE);
    let sent = page.places().length;
    page.play();
    page.pass(TICK_MS);
    expect(page.since(sent)).toEqual([8 * SECOND]);
    page.pause();
    page.moveTo(2 * SECOND);
    page.pass(MINUTE);
    sent = page.places().length;
    page.server = page.saves;
    page.play();
    page.pass(TICK_MS);
    expect(page.since(sent)).toEqual([
      8 * SECOND + TICK_MS,
      2 * SECOND + TICK_MS,
    ]);
  });

  test("part of a millisecond is not sent", () => {
    const page = watch();
    page.play();
    page.unheard(1234.7);
    page.pause();
    page.pass(TICK_MS);
    expect(page.places()).toEqual([1234]);
  });

  test("a jump sends the place it leaves, and the new one once saved", () => {
    const page = watch();
    page.play();
    page.pass(8 * SECOND);
    const { server } = page;
    page.server = () => null;
    page.moveTo(2 * SECOND);
    page.pass(SECOND);
    expect(page.places()).toEqual([8 * SECOND]);
    page.server = server;
    const answer = server(page.reports()[0] as never) as Answer;
    page.emit({ type: "reported", call: 2, answer });
    expect(page.places()).toEqual([8 * SECOND, 3 * SECOND]);
    // Forward again, to where it was before.
    page.answer();
    page.moveTo(7 * SECOND);
    page.pass(TICK_MS);
    expect(page.places().slice(2)).toEqual([7 * SECOND]);
    // A pause meanwhile doesn't send the place it left once more.
    const paused = watch();
    paused.play();
    paused.pass(8 * SECOND);
    paused.moveTo(2 * SECOND);
    paused.pause();
    paused.play();
    paused.pass(TICK_MS);
    expect(paused.places()).toEqual([8 * SECOND, 2 * SECOND + TICK_MS]);
  });

  test("a place it left stays out while the server is close, not further on", () => {
    // It leaves 10.35 while 10.25 is on its way, and plays on from 9.
    const page = (seconds: number) => {
      const near = watch();
      near.play();
      near.pass(10 * SECOND);
      near.server = () => null;
      near.pass(TICK_MS);
      near.unheard(100);
      near.tell();
      near.moveTo(9 * SECOND);
      near.pass(seconds * SECOND);
      return near;
    };
    const answer = (near: Page, says: Server) => {
      const asked = near.reports().at(-1);
      const said = says(asked as never) as Answer;
      const call = asked?.call as number;
      near.emit({ type: "reported", call, answer: said });
    };
    const close = page(2.25);
    answer(close, close.saves);
    expect(close.places()).toEqual([10_250, 11_250]);
    const further = page(2.5);
    answer(further, further.saves);
    expect(further.places()).toEqual([10_250, 10_350]);
    // Sent, and not taken: it goes out again.
    answer(further, further.ahead(8 * SECOND));
    expect(further.places().slice(2)).toEqual([10_350]);
  });

  test("a jump on a busy page sends the place it leaves too", () => {
    const page = watch();
    page.server = page.says("repeat");
    page.play();
    page.pass(10 * SECOND);
    page.moveTo(2 * SECOND);
    page.pass(SECOND);
    const sent = page.places().length;
    page.video.atMs = 8 * SECOND;
    page.unheard(SECOND);
    // The jump is over by the time the page hears of it.
    page.tell();
    page.pass(2 * TICK_MS);
    expect(page.since(sent)).toEqual([3 * SECOND, 9 * SECOND + TICK_MS]);
  });

  test.each([60, 150])(
    "a slider dragged slowly sends the place it leaves: a step every %i ms",
    (everyMs) => {
      const page = watch();
      const drag = (toMs: number, stepMs: number) => {
        const steps = (toMs - page.video.atMs) / (stepMs + everyMs);
        for (let i = 0; i < steps; i++) {
          page.unheard(everyMs);
          page.moveTo(page.video.atMs + stepMs);
        }
      };
      page.play();
      page.pass(8 * SECOND);
      drag(SECOND, -everyMs - 90);
      page.pass(SECOND);
      expect(page.places()[0]).toBe(8 * SECOND);
      expect(page.places().at(-1)).toBeLessThan(3 * SECOND);
      page.pass(4 * SECOND);
      const sent = page.places().length;
      const from = page.video.atMs;
      drag(7.5 * SECOND, 90);
      page.pass(2 * TICK_MS);
      const [left, now] = page.since(sent);
      expect(left).toBeGreaterThanOrEqual(from);
      expect(left).toBeLessThan(from + SECOND);
      expect(now).toBeGreaterThan(7 * SECOND);
    },
  );

  test("a step of less than 250 ms is not a jump", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.moveTo(8.8 * SECOND);
    page.pass(TICK_MS);
    page.moveTo(8.85 * SECOND);
    page.moveTo(9 * SECOND);
    page.pass(TICK_MS);
    expect(page.places()).toEqual([]);
  });

  test("playing a part again on a busy page is not a jump", () => {
    const page = watch({ furthestMs: 30 * SECOND });
    page.play();
    page.moveTo(5 * SECOND);
    page.pass(SECOND);
    const sent = page.places().length;
    for (let i = 0; i < 8; i++) {
      page.unheard(SECOND);
      page.tell();
      page.answer();
    }
    expect(page.since(sent)).toEqual([]);
  });

  test('settles an "ahead" for the place it left before the new place', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = page.ahead(2 * SECOND);
    page.moveTo(SECOND);
    page.tick();
    const asked = page.reports()[0]?.call as number;
    const answer = page.server(page.reports()[0] as never) as Answer;
    page.emit({ type: "reported", call: asked, answer });
    page.server = page.saves;
    page.pass(SECOND);
    expect(page.places().slice(0, 2)).toEqual([9 * SECOND, 7 * SECOND]);
    expect(page.places()[2]).toBeLessThan(3 * SECOND);
  });

  test("of two jumps before an answer, the furthest place left goes", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(3 * SECOND);
    page.moveTo(5 * SECOND);
    page.pass(SECOND);
    page.moveTo(SECOND);
    const [first] = page.reports();
    const answer = page.saves(first as never) as Answer;
    page.emit({ type: "reported", call: first?.call as number, answer });
    expect(page.places()[1]).toBe(12 * SECOND);
  });

  test("also when the furthest place was left last", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.moveTo(SECOND);
    page.pass(2 * SECOND);
    page.server = () => null;
    page.pause();
    page.moveTo(8 * SECOND);
    page.moveTo(5 * SECOND);
    page.server = page.saves;
    const asked = page.reports().at(-1);
    const sent = page.places().length;
    const answer = page.saves(asked as never) as Answer;
    page.emit({ type: "reported", call: asked?.call as number, answer });
    expect(page.since(sent)).toEqual([8 * SECOND]);
  });

  test("a place the server has stays out once the video is past it", () => {
    const page = watch();
    page.play();
    page.pass(8 * SECOND);
    page.moveTo(2 * SECOND);
    page.pass(SECOND);
    page.moveTo(6 * SECOND);
    page.pass(TICK_MS);
    const [left, ...rest] = page.places();
    expect(left).toBe(8 * SECOND);
    expect(rest).toHaveLength(2);
    expect(rest[1]).toBe(6 * SECOND);
    // Each part: from where, for how long.
    const kept = (roundTrip: number, ...parts: [number, number][]) => {
      const far = farAway(() => (roundTrip * SECOND) / 2);
      far.play();
      for (const [from, seconds] of parts) {
        if (from > 0) far.moveTo(from * SECOND);
        far.pass(seconds * SECOND);
      }
      return far.leave() / SECOND;
    };
    expect(kept(2, [0, 12], [10, 5], [12, 2.5])).toBe(15);
    const four = kept(4, [0, 19], [9, 4.5], [19, 20.5], [10, 7.5]);
    // Also not after a step back. The server gives time from there, so here
    // that costs 2 seconds of the 38 it could keep: over all the ways to jump
    // around, the trip it saves is worth more.
    expect(four).toBe(36);
    const back = [
      [0, 15],
      [10, 8],
      [8, 7],
      [5, 5.5],
    ] as [number, number][];
    expect(kept(10, ...back, [18, 5.5], [13.5, 1.5])).toBe(22.5);
    // The same after a pause between two milliseconds: whole ones go out.
    const paused = farAway(() => 3 * SECOND);
    paused.play();
    paused.pass(6 * SECOND);
    paused.unheard(0.73);
    paused.pause();
    paused.moveTo(5668);
    paused.play();
    paused.pass(6 * SECOND);
    expect(paused.played()).toBeCloseTo(11_668, 6);
    expect(paused.leave()).toBe(11_418);
  });

  test("two jumps back to the start, and then a busy page, keep the most", () => {
    const page = farAway(() => 500);
    page.play();
    page.pass(SECOND);
    page.moveTo(0);
    page.pass(SECOND);
    page.moveTo(0);
    page.busy(4 * SECOND);
    page.pass(SECOND);
    expect(page.played()).toBe(5 * SECOND);
    expect(page.leave()).toBe(5 * SECOND);
  });

  test("a slow line that gets faster: a jump back costs little", () => {
    const page = farAway((now) => {
      if (now < 18.5 * SECOND) return 4500;
      if (now < 20.5 * SECOND) return 2200;
      return now < 28 * SECOND ? 1950 : 400;
    });
    page.play();
    page.pass(18.5 * SECOND);
    page.moveTo(14.5 * SECOND);
    page.pass(2 * SECOND);
    page.moveTo(18.5 * SECOND);
    page.pass(14.5 * SECOND);
    expect(page.played()).toBe(33 * SECOND);
    // The place it left was sent before. Once more would leave only 20.4.
    expect(page.leave()).toBe(30.9 * SECOND);
  });

  test("little is lost by pauses and short steps back", () => {
    // How long a trip to the server and back takes, and how long it plays on.
    for (const [roundTrip, seconds] of [
      [2, 16],
      [4, 12],
      [6, 24],
    ] as const) {
      const page = farAway(() => (roundTrip * SECOND) / 2);
      page.play();
      page.pass(10 * SECOND);
      for (let i = 0; i < 2; i++) {
        page.pause();
        page.pass(SECOND / 2);
        page.moveTo(page.video.atMs - 300);
        page.play();
        page.pass(seconds * SECOND);
      }
      expect(page.leave()).toBe(page.played() - LEAD);
    }

    // It closes with a report on its way, past every place it left. This part
    // passed before `needless` left more out, too: it guards against sending an
    // older place last.
    const page = watch();
    const stepBack = (ticks: number) => {
      page.pause();
      page.pass(2 * TICK_MS);
      page.moveTo(page.video.atMs - 900);
      page.play();
      page.pass(ticks * TICK_MS);
    };
    page.play();
    page.pass(TICK_MS);
    page.server = () => null;
    page.pass(32 * TICK_MS);
    stepBack(6);
    stepBack(5);
    const [first] = page.reports();
    const answer = page.saves(first as never) as Answer;
    page.emit({ type: "reported", call: first?.call as number, answer });
    page.pass(TICK_MS);
    stepBack(6);
    page.emit({ type: "hidden" });
    expect(page.played()).toBe(10_050);
    expect(page.places().at(-1)).toBe(10_050);
  });

  test("little is lost by short steps back, five times", () => {
    const page = farAway(() => 150);
    page.play();
    page.pass(20 * SECOND);
    for (let i = 0; i < 5; i++) {
      page.moveTo(page.video.atMs - 10 * SECOND);
      page.pass(500);
      page.moveTo(page.video.atMs + 9.5 * SECOND);
      page.pass(2 * SECOND);
    }
    expect(page.leave()).toBeGreaterThan(page.played() - SECOND);
  });

  test("a pause just before the furthest point is not a step back", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(2 * SECOND);
    // As in Safari: played a little past the place it says.
    page.record(0, page.video.atMs + 100);
    page.pause();
    page.play();
    page.pass(4 * SECOND);
    const sent = page.places().length;
    const [first] = page.reports();
    const answer = page.saves(first as never) as Answer;
    page.emit({ type: "reported", call: first?.call as number, answer });
    expect(page.since(sent)).toEqual([15 * SECOND]);
  });

  test("an answer on a busy page sends no place from before it", () => {
    const page = watch();
    page.play();
    page.pass(10 * SECOND);
    page.tick();
    const sent = page.places().length;
    page.unheard(10 * SECOND);
    page.answer();
    expect(page.since(sent)).toEqual([]);
    page.tell();
    expect(page.since(sent)).toEqual([20 * SECOND + TICK_MS]);
    // Also when it was busy for a moment only.
    const short = watch();
    short.play();
    short.pass(9 * SECOND);
    short.server = () => null;
    short.pass(1.5 * SECOND);
    short.pause();
    short.play();
    short.unheard(SECOND);
    const [asked] = short.reports();
    const said = short.saves(asked as never) as Answer;
    short.emit({ type: "reported", call: asked?.call as number, answer: said });
    expect(short.places()).toHaveLength(1);
    short.tell();
    expect(short.places()[1]).toBe(11.5 * SECOND);
    // Leaving can't wait for that look, and paused the place stays the same.
    const busy = (paused: boolean) => {
      const other = watch();
      other.play();
      other.pass(9 * SECOND);
      other.server = () => null;
      other.pass(2 * SECOND);
      if (paused) other.pause();
      other.unheard(10 * SECOND);
      return other;
    };
    const left = busy(false);
    left.video.paused = true;
    left.emit({ type: "hidden" });
    expect(left.places()[1]).toBe(11 * SECOND);
    const paused = busy(true);
    const [first] = paused.reports();
    const answer = paused.saves(first as never) as Answer;
    paused.emit({ type: "reported", call: first?.call as number, answer });
    expect(paused.places()[1]).toBe(11 * SECOND);
  });

  test("a busy page does send the place a jump left, at once", () => {
    const page = watch();
    page.server = page.says("repeat");
    page.play();
    page.pass(10 * SECOND);
    page.tick();
    page.moveTo(5 * SECOND);
    const sent = page.places().length;
    page.unheard(3 * SECOND);
    page.answer();
    expect(page.since(sent)).toEqual([10 * SECOND + TICK_MS]);
    page.unheard(TICK_MS);
    page.answer();
    expect(page.since(sent)).toHaveLength(1);
  });

  test("a new start sends the whole place, whatever was said before", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(2 * SECOND);
    const [first] = page.reports();
    page.video.atMs = 8 * SECOND;
    page.early(true);
    const answer = page.ahead(5 * SECOND)(first as never) as Answer;
    page.emit({ type: "reported", call: first?.call as number, answer });
    const got = { play: 0, furthestMs: 20 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "got", answer: got });
    expect(page.shown().phase).toBe("elsewhere");
    page.emit({ type: "again" });
    page.tick();
    page.play();
    const sent = page.places().length;
    page.server = page.saves;
    page.pass(11 * SECOND);
    expect(page.since(sent)[0]).toBe(20 * SECOND);
  });

  test("a place from before the length was known is not past it", () => {
    const page = watch({ lengthMs: null, fileMs: 2 * MINUTE });
    page.play();
    page.pass(65 * SECOND);
    page.server = () => null;
    page.pause();
    page.pass(SECOND);
    page.play();
    page.pass(3 * SECOND);
    page.moveTo(SECOND);
    const answer = { play: 1, furthestMs: MINUTE, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    const { call } = page.calls.at(-1) as Call;
    const sent = page.places().length;
    page.emit({
      type: "reported",
      call,
      answer: { ...answer, state: "saved", finished: false },
    });
    expect(page.since(sent)).toEqual([MINUTE]);
  });

  test("is never past the length, also when the file is a bit longer", () => {
    const page = watch({ furthestMs: 55 * SECOND, fileMs: MINUTE + 700 });
    page.server = page.says("repeat");
    page.play();
    page.pass(10 * SECOND);
    expect(Math.max(...page.places())).toBe(MINUTE);
  });
});

describe("answers", () => {
  test('"repeat" changes nothing', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = page.says("repeat");
    page.pass(3 * SECOND);
    expect(page.places()).toHaveLength(1);
    expect(page.shown()).toMatchObject({ phase: "playing", savedMs: 0 });
    expect(page.video.atMs).toBe(12 * SECOND);
  });

  test('"ahead" after playing: 5 seconds past the limit at once', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = (report) => {
      page.server = page.saves;
      return page.ahead(3 * SECOND)(report);
    };
    page.pass(SECOND + TICK_MS);
    const [first = 0, second] = page.places();
    expect(first).toBeGreaterThanOrEqual(10 * SECOND);
    expect(second).toBe(8 * SECOND);
    expect(page.shown()).toMatchObject({ phase: "playing", blocked: false });
    // Then the real place again, in its own time.
    page.pass(9 * SECOND);
    expect(page.places()).toHaveLength(2);
    page.pass(2 * SECOND);
    expect(page.places()).toHaveLength(3);
    expect(page.places()[2]).toBeGreaterThanOrEqual(20 * SECOND);
  });

  test('"ahead" is never answered with more than the real place', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = (report) => {
      page.server = page.saves;
      return page.ahead(9 * SECOND)(report);
    };
    page.pass(SECOND + TICK_MS);
    const [first = 0, second = 0] = page.places();
    expect(second).toBeGreaterThanOrEqual(first);
    expect(second).toBeLessThanOrEqual(page.played());
  });

  test('"ahead" after going forward to a watched place: plays on', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = page.says("repeat");
    page.moveTo(0);
    page.pass(SECOND);
    page.moveTo(8 * SECOND);
    page.server = (report) => {
      const isNew = report.positionMs >= 8 * SECOND;
      return (isNew ? page.ahead(2 * SECOND) : page.says("repeat"))(report);
    };
    page.pass(2 * SECOND);
    expect(page.places()).toContain(7 * SECOND);
    expect(page.video.atMs).toBe(10 * SECOND);
    expect(page.shown()).toMatchObject({ phase: "playing", blocked: false });
  });

  test("older news takes nothing back, and nothing is past the length", () => {
    const page = watch({ lengthMs: null });
    const got = (furthestMs: number, lengthMs: number | null) =>
      page.emit({ type: "got", answer: { play: 0, furthestMs, lengthMs } });
    got(65 * SECOND, MINUTE);
    const kept = { savedMs: MINUTE, lengthMs: MINUTE };
    expect(page.shown()).toMatchObject(kept);
    got(20 * SECOND, null);
    expect(page.shown()).toMatchObject(kept);
  });

  test('"elsewhere" stops, and only the person starts it again', () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = page.says("elsewhere");
    page.pass(2 * SECOND);
    expect(page.shown().phase).toBe("elsewhere");
    expect(page.video.paused).toBe(true);
    const sent = page.calls.length;
    page.play();
    expect(page.video.paused).toBe(true);
    page.pass(MINUTE);
    expect(page.calls).toHaveLength(sent);
    // How far it gets there doesn't move the picture here.
    const { atMs } = page.video;
    const answer = { play: 2, furthestMs: 30 * SECOND, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    expect(page.video.atMs).toBe(atMs);
    page.server = page.saves;
    page.emit({ type: "again" });
    expect(page.calls.at(-1)?.do).toBe("start");
    page.play();
    page.pass(11 * SECOND);
    expect(page.reports().at(-1)?.report).toBeLessThan(3);
    expect(page.shown().phase).toBe("playing");
  });

  test.each([0, 2])("stops as soon as player %i counts", (play) => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    const answer = { play, furthestMs: 0, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    expect(page.shown().phase).toBe("elsewhere");
    expect(page.video.paused).toBe(true);
  });
});

describe("the end", () => {
  test("is finished only when the server says so", () => {
    const page = watch({ furthestMs: 50 * SECOND });
    const { server } = page;
    page.server = page.says("repeat");
    page.play();
    page.pass(10 * SECOND + LEAD);
    const before = page.places().length;
    expect(page.shown()).toMatchObject({ phase: "ending", replay: null });
    page.pass(9 * SECOND);
    // Every second, with the whole length.
    const sent = page.since(before);
    expect(sent.length).toBeGreaterThanOrEqual(7);
    expect(sent.length).toBeLessThanOrEqual(10);
    expect(new Set(sent)).toEqual(new Set([MINUTE]));
    expect(page.shown().replay).toBeNull();
    page.pass(2 * SECOND);
    expect(page.shown().replay).toEqual({
      uncountedMs: 10 * SECOND,
      fromMs: 50 * SECOND,
    });
    page.server = server;
    page.pass(2 * SECOND);
    expect(page.shown()).toMatchObject({ phase: "finished", replay: null });
    const calls = page.calls.length;
    page.pass(MINUTE);
    expect(page.calls).toHaveLength(calls);
  });

  test("reached on a busy page, no older place is sent first", () => {
    const page = watch({ lengthMs: 12 * SECOND });
    page.play();
    page.pass(9 * SECOND);
    page.unheard(3 * SECOND);
    page.behind(3 * SECOND);
    page.video.paused = true;
    page.early();
    expect(page.places()).toEqual([]);
    page.behind(0);
    page.tell();
    page.answer();
    expect(page.places()).toEqual([12 * SECOND]);
    expect(page.shown().phase).toBe("finished");
  });

  test("a file a bit shorter than its length can be finished", () => {
    const page = watch({ furthestMs: 50 * SECOND, fileMs: MINUTE - 700 });
    page.server = page.says("repeat");
    page.play();
    page.pass(12 * SECOND);
    expect(page.shown().phase).toBe("ending");
    page.server = page.saves;
    page.pass(2 * SECOND);
    // Its real place: the server takes the last second as the end.
    expect(page.places().at(-1)).toBe(MINUTE - 700);
    expect(page.shown().phase).toBe("finished");
  });

  test("a file that stops well before its length is not at the end", () => {
    const page = watch({ furthestMs: 50 * SECOND, fileMs: MINUTE - 1500 });
    page.play();
    page.pass(12 * SECOND);
    expect(page.shown().phase).toBe("paused");
  });

  test("playing the uncounted part again ends the wait", () => {
    const page = watch({ furthestMs: 50 * SECOND });
    page.server = page.says("repeat");
    page.play();
    page.pass(21 * SECOND);
    page.moveTo(page.shown().replay?.fromMs as number);
    page.play();
    page.pass(SECOND);
    expect(page.shown()).toMatchObject({ phase: "playing", replay: null });
    page.server = page.saves;
    page.pass(12 * SECOND);
    expect(page.shown().phase).toBe("finished");
  });
});

describe("a length that is not known", () => {
  test("can be watched and is kept, and can't be finished", () => {
    const page = watch({ lengthMs: null });
    page.play();
    page.pass(2 * MINUTE);
    expect(page.shown()).toMatchObject({
      phase: "paused",
      lengthMs: null,
      savedMs: MINUTE,
      replay: null,
    });
  });

  test("after starting once more, its own start is not another player", () => {
    const page = watch({ lengthMs: null });
    page.play();
    page.pass(9 * SECOND);
    page.pause();
    const call = page.reports().at(-1)?.call as number;
    page.emit({ type: "failed", call, refused: true });
    // The news comes before the answer.
    const answer = { play: 2, furthestMs: 0, lengthMs: MINUTE };
    page.emit({ type: "got", answer });
    expect(page.shown().phase).toBe("paused");
  });

  test("starts once more when a report is refused, and only once", () => {
    const page = watch({ lengthMs: null });
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(2 * SECOND);
    const refuse = () =>
      page.emit({
        type: "failed",
        call: page.calls.at(-1)?.call as number,
        refused: true,
      });
    refuse();
    expect(page.calls.at(-1)?.do).toBe("start");
    expect(page.video.atMs).toBe(0);
    page.pass(11 * SECOND);
    refuse();
    expect(page.shown().phase).toBe("closed");
    const calls = page.calls.length;
    page.pass(MINUTE);
    expect(page.calls).toHaveLength(calls);
  });
});

describe("failures", () => {
  test("a failed report claims nothing, and goes on from what is saved", () => {
    const page = watch();
    page.play();
    page.pass(11 * SECOND);
    page.server = () => null;
    page.pass(10 * SECOND);
    page.moveTo(SECOND);
    const { savedMs } = page.shown();
    page.emit({
      type: "failed",
      call: page.calls.at(-1)?.call as number,
      refused: false,
    });
    expect(page.shown()).toMatchObject({ phase: "lost", savedMs });
    expect(page.video.paused).toBe(true);
    const calls = page.calls.length;
    page.pass(MINUTE);
    expect(page.calls).toHaveLength(calls);
    const sent = page.places().length;
    page.emit({ type: "again" });
    expect(page.calls).toHaveLength(calls + 1);
    expect(page.shown().furthestMs).toBe(savedMs);
    page.pass(SECOND);
    expect(page.video.atMs).toBe(savedMs - LEAD);
    // Nor is a place it left before sent.
    expect(page.since(sent)).toEqual([savedMs - LEAD]);
    // What it played before doesn't count again.
    page.play();
    page.pass(SECOND);
    expect(page.shown().furthestMs).toBe(savedMs - LEAD + SECOND);
  });

  test("news that can't be reached changes nothing", () => {
    const page = watch();
    page.play();
    page.pass(3 * SECOND);
    page.emit({ type: "failed", call: null, refused: false });
    expect(page.shown().phase).toBe("playing");
  });

  test("playing before the file is there again counts from the start", () => {
    const page = watch();
    page.play();
    page.pass(11 * SECOND);
    page.server = page.says("elsewhere");
    page.pass(10 * SECOND);
    page.server = page.saves;
    const { savedMs } = page.shown();
    page.emit({ type: "again" });
    page.play();
    expect(page.shown()).toMatchObject({ phase: "playing", blocked: false });
    page.pass(TICK_MS);
    expect(page.video.atMs).toBe(savedMs - LEAD);
    expect(page.shown().furthestMs).toBe(savedMs);
  });

  test("no answer for 30 seconds is a lost connection", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(30 * SECOND);
    expect(page.shown().phase).toBe("playing");
    page.pass(2 * SECOND);
    expect(page.shown()).toMatchObject({ phase: "lost", savedMs: 0 });
    // Too late to matter.
    const { call } = page.calls.at(-1) as Call;
    page.emit({ type: "failed", call, refused: true });
    expect(page.shown().phase).toBe("lost");
  });

  test("a phone that slept did not wait for an answer", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(2 * SECOND);
    page.pause();
    page.tick(10 * MINUTE);
    expect(page.shown().phase).toBe("paused");
  });

  test.each(["start", "report", "get"])(
    "ends calmly when %s says the task is not open",
    (what) => {
      const page = watch();
      page.play();
      page.server = () => null;
      if (what !== "start") page.pass(11 * SECOND);
      if (what === "get") page.server = page.saves;
      const call = what === "get" ? null : (page.calls.at(-1)?.call as number);
      if (what === "get") {
        const last = page.reports().at(-1) as never;
        const answer = page.saves(last) as Answer;
        page.emit({
          type: "reported",
          call: page.calls.at(-1)?.call as number,
          answer,
        });
      }
      page.emit({ type: "failed", call, refused: true });
      expect(page.shown().phase).toBe("closed");
      expect(page.video.paused).toBe(true);
      const calls = page.calls.length;
      page.play();
      page.emit({ type: "again" });
      page.emit({ type: "hidden" });
      page.pass(MINUTE);
      expect(page.calls).toHaveLength(calls);
    },
  );

  test("the answer that finishes it wins over a get that throws", () => {
    const page = watch({ furthestMs: 50 * SECOND });
    page.server = () => null;
    page.play();
    page.pass(10 * SECOND + LEAD);
    // The task closed on the server before the answer got here.
    page.emit({ type: "failed", call: null, refused: true });
    expect(page.shown().phase).toBe("ending");
    const { call } = page.calls.at(-1) as Call;
    const answer: Answer = {
      state: "saved",
      finished: true,
      furthestMs: MINUTE,
      lengthMs: MINUTE,
    };
    page.emit({ type: "reported", call, answer });
    expect(page.shown().phase).toBe("finished");
  });
});

describe("leaving the page", () => {
  test("pauses and sends the last place at once", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.emit({ type: "hidden" });
    expect(page.video.paused).toBe(true);
    expect(page.places()).toEqual([4 * SECOND]);
    // Also right after a tick that waits, when no event comes any more.
    const gone = watch();
    gone.play();
    gone.pass(9 * SECOND);
    gone.unheard(TICK_MS);
    gone.behind(TICK_MS);
    gone.early();
    gone.video.paused = true;
    gone.emit({ type: "hidden" });
    expect(gone.places()).toEqual([9 * SECOND]);
    // And not again what the server has already.
    const saved = watch();
    saved.play();
    saved.pass(10 * SECOND);
    saved.tick();
    saved.answer();
    saved.unheard(TICK_MS);
    saved.behind(TICK_MS);
    saved.early();
    saved.video.paused = true;
    saved.emit({ type: "hidden" });
    expect(saved.places()).toEqual([10 * SECOND + TICK_MS]);
  });

  test("does not wait for a report that is on its way", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(4 * SECOND);
    expect(page.places()).toHaveLength(1);
    page.emit({ type: "hidden" });
    expect(page.places()[1]).toBe(13 * SECOND);
  });

  test("a late answer to a report it did not wait for is not the next one's", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.pass(4 * SECOND);
    page.emit({ type: "hidden" });
    const [first] = page.reports();
    const answer = page.says("repeat")(first as never) as Answer;
    page.emit({ type: "reported", call: first?.call as number, answer });
    page.play();
    // Still waiting for the answer to the second one.
    expect(page.places()).toHaveLength(2);
  });

  test("a start that is on its way still counts", () => {
    const page = watch();
    page.play();
    page.emit({ type: "hidden" });
    page.answer();
    page.play();
    page.pass(11 * SECOND);
    expect(page.places().length).toBeGreaterThan(0);
    expect(page.shown().phase).toBe("playing");
  });

  test("sends the place a jump left again, before anything else", () => {
    const page = watch();
    page.play();
    page.pass(9 * SECOND);
    page.server = () => null;
    page.moveTo(SECOND);
    page.pass(SECOND);
    page.emit({ type: "hidden" });
    expect(page.places()).toEqual([9 * SECOND, 9 * SECOND]);
  });

  test("is finished also when the report before the last one says so", () => {
    const page = watch({ furthestMs: 50 * SECOND });
    page.play();
    page.pass(8 * SECOND);
    page.server = () => null;
    page.pass(3 * SECOND);
    const old = page.calls.at(-1) as Call;
    const elsewhere = { play: 0, furthestMs: 0, lengthMs: MINUTE };
    page.emit({ type: "got", answer: elsewhere });
    expect(page.shown().phase).toBe("elsewhere");
    const answer = page.saves(old as never) as Answer;
    page.emit({ type: "reported", call: old.call, answer });
    expect(page.shown().phase).toBe("finished");
  });

  test("still hears the answer when there is nothing more to send", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.pause();
    expect(page.places()).toEqual([4 * SECOND]);
    page.emit({ type: "hidden" });
    page.answer();
    expect(page.places()).toHaveLength(1);
    expect(page.shown().savedMs).toBe(4 * SECOND);
  });

  test("pauses also when nobody heard yet that it plays", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.pause();
    page.pass(SECOND);
    page.video.paused = false;
    page.emit({ type: "hidden" });
    expect(page.video.paused).toBe(true);
  });

  test("sends what the server doesn't have yet, also when it was paused", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.server = page.says("repeat");
    page.pause();
    page.moveTo(SECOND);
    page.pass(MINUTE);
    const sent = page.places().length;
    page.server = page.saves;
    page.emit({ type: "hidden" });
    expect(page.since(sent)).toEqual([4 * SECOND]);
    page.pass(SECOND);
    expect(page.since(sent)).toEqual([4 * SECOND, SECOND]);
    page.emit({ type: "hidden" });
    page.pass(SECOND);
    expect(page.since(sent)).toHaveLength(2);
  });

  test("sends it also when an earlier part is playing", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.server = page.says("repeat");
    page.pause();
    page.moveTo(SECOND);
    page.play();
    page.pass(2 * SECOND);
    const sent = page.places().length;
    page.server = page.saves;
    page.emit({ type: "hidden" });
    page.pass(SECOND);
    expect(page.since(sent)).toEqual([4 * SECOND, 3 * SECOND]);
  });

  test("sends only where it is when the server has the furthest place", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.moveTo(SECOND);
    page.pass(2 * SECOND);
    const sent = page.places().length;
    page.emit({ type: "hidden" });
    page.pass(SECOND);
    expect(page.since(sent)).toEqual([3 * SECOND, 3 * SECOND]);
    // Also when the page was busy, and hears no more of the pause.
    page.play();
    page.pass(SECOND / 2);
    expect(page.since(sent + 2)).toEqual([3 * SECOND]);
    page.unheard(2 * SECOND);
    page.video.paused = true;
    page.emit({ type: "hidden" });
    expect(page.since(sent + 2)).toEqual([3 * SECOND, 3.5 * SECOND]);
  });

  test("sends it once when the video is there already", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    page.server = page.says("repeat");
    page.pause();
    page.pass(MINUTE);
    const sent = page.places().length;
    page.server = page.saves;
    page.emit({ type: "hidden" });
    page.pass(SECOND);
    expect(page.since(sent)).toEqual([4 * SECOND]);
  });

  test("sends nothing when it was paused already", () => {
    const page = watch();
    page.play();
    page.pass(4 * SECOND);
    // Part of a millisecond is not sent.
    page.unheard(0.4);
    page.pause();
    page.pass(SECOND);
    page.emit({ type: "hidden" });
    expect(page.places()).toHaveLength(1);
  });

  test("sends where it is once it is past the place a jump left", () => {
    const leave = (
      rightMs: number,
      first: (page: Page) => void = () => {},
      afterMs = 3.5 * SECOND,
    ) => {
      const page = watch();
      page.play();
      page.pass(20 * SECOND);
      page.server = () => null;
      first(page);
      page.moveTo(page.video.atMs - 10 * SECOND);
      page.moveTo(page.video.atMs + rightMs);
      page.pass(afterMs);
      const sent = page.places().length;
      page.emit({ type: "hidden" });
      return page.since(sent);
    };
    expect(leave(10 * SECOND)).toEqual([23.5 * SECOND]);
    expect(leave(5 * SECOND)).toEqual([20 * SECOND]);
    // Also when a jump left a place before that one last.
    const twice = (page: Page) => {
      page.moveTo(5 * SECOND);
      page.moveTo(18 * SECOND);
    };
    expect(leave(10 * SECOND, twice)).toEqual([21.5 * SECOND]);
    // Not yet past every place that was left: the furthest one goes.
    const between = (page: Page) => {
      page.moveTo(5 * SECOND);
      page.pass(17 * SECOND);
    };
    expect(leave(4 * SECOND, between, SECOND)).toEqual([22 * SECOND]);
    // Nor is it held back when there was time for all of it.
    expect(leave(10 * SECOND, undefined, 8 * SECOND)).toEqual([28 * SECOND]);
    // No more than the server takes, when it is far behind.
    const page = watch();
    page.server = page.says("repeat");
    page.play();
    page.pass(20 * SECOND);
    page.moveTo(5 * SECOND);
    page.pass(SECOND);
    page.server = () => null;
    page.moveTo(2 * SECOND);
    page.moveTo(20 * SECOND);
    page.pass(SECOND);
    const sent = page.places().length;
    page.emit({ type: "hidden" });
    expect(page.places()[sent - 1]).toBe(6 * SECOND);
    expect(page.since(sent)).toEqual([11 * SECOND]);
  });

  test("sends no more than the server takes while an earlier part plays", () => {
    const behind = () => {
      const page = watch();
      page.play();
      page.pass(20 * SECOND);
      page.server = page.says("repeat");
      page.pause();
      page.moveTo(4 * SECOND);
      page.pass(2 * SECOND);
      return page;
    };
    const page = behind();
    page.play();
    page.pass(3 * SECOND);
    const sent = page.places().length;
    page.emit({ type: "hidden" });
    // 5 seconds past the 7 it is at, less one for the time a report takes.
    expect(page.since(sent)).toEqual([11 * SECOND]);
    // Paused, the server had the time for all of it.
    const paused = behind();
    const before = paused.places().length;
    paused.emit({ type: "hidden" });
    expect(paused.since(before)).toEqual([20 * SECOND]);
  });

  test.each([
    [5, 300],
    [10, 300],
    [5, 1000],
    [10, 1000],
    [5, 2000],
    [10, 2000],
  ])("keeps what was watched: back and right %i times, %i ms", (times, ms) => {
    const page = farAway(() => ms / 2);
    page.play();
    page.pass(20 * SECOND);
    for (let i = 0; i < times; i++) {
      page.moveTo(page.video.atMs - 10 * SECOND);
      page.moveTo(page.video.atMs + 10 * SECOND);
      page.pass(5 * SECOND);
    }
    const watchedMs = page.played();
    const keptMs = page.leave();
    expect(keptMs).toBeLessThanOrEqual(watchedMs);
    expect(keptMs).toBeGreaterThan(watchedMs - 500);
  });
});
