import { describe, expect, it } from "vitest";
import { countArgs, dateRangeToArgs, floorToHour, searchArgs } from "../src/api/real-backend";
import { createMockBackend } from "../src/api/mock-backend";

/** WP 1.3/1.8: the pure arg builders. The frozen-formula tripwire guards
 *  the cache-key contract: the default view's startDate MUST keep matching
 *  the sidecar's `recentQueryArgs()` byte for byte, or bootstrap prewarm
 *  and the default view diverge into two cache entries. */

describe("floorToHour (WP 1.3)", () => {
  it("is stable within the hour", () => {
    const a = floorToHour("2026-11-25T10:07:33.482Z");
    const b = floorToHour("2026-11-25T10:58:01.000Z");
    expect(a).toBe(b);
    expect(a).toBe("2026-11-25T10:00:00.000Z");
  });

  it("moves with the hour", () => {
    expect(floorToHour("2026-11-25T11:00:01.000Z")).toBe("2026-11-25T11:00:00.000Z");
    expect(floorToHour("2026-11-25T10:59:59.000Z")).toBe("2026-11-25T10:00:00.000Z");
  });

  it("falls back honestly for garbage input", () => {
    expect(Number.isNaN(Date.parse(floorToHour("not-a-date")))).toBe(false);
  });
});

describe("dateRangeToArgs (WP 1.3)", () => {
  const now = Date.parse("2026-11-25T10:07:00.000Z"); // a Wednesday, 10:07 UTC

  it("keeps the default view byte-identical to the frozen formula", () => {
    const expected = new Date(Math.floor((now - 14 * 86_400_000) / 3_600_000) * 3_600_000).toISOString();
    expect(dateRangeToArgs("default", now).startDate).toBe(expected);
    expect(dateRangeToArgs("default", now).endDate).toBeUndefined();
  });

  it("omits both args for All time (full-corpus walk)", () => {
    expect(dateRangeToArgs("all", now)).toEqual({});
  });

  it("maps the presets onto hour-floored ISO instants", () => {
    expect(dateRangeToArgs("7d", now).startDate).toBe("2026-11-18T10:00:00.000Z");
    expect(dateRangeToArgs("30d", now).startDate).toBe("2026-10-26T10:00:00.000Z");
    // Today: local midnight → floored hour; end = tonight → floored hour.
    const today = dateRangeToArgs("today", now);
    expect(today.startDate).toBeTruthy();
    expect(today.endDate).toBeTruthy();
    expect(Date.parse(today.endDate!) - Date.parse(today.startDate!)).toBeGreaterThan(0);
    // This month: from the 1st, local midnight (TZ-independent assertion).
    const month = dateRangeToArgs("month", now);
    const first = new Date(month.startDate!);
    expect(first.getDate()).toBe(1);
    expect(first.getHours()).toBe(0);
  });

  it("hour-floors a custom { start, end } range", () => {
    const args = dateRangeToArgs({ start: "2026-11-01T08:34:00.000Z", end: "2026-11-20T21:12:00.000Z" }, now);
    expect(args.startDate).toBe("2026-11-01T08:00:00.000Z");
    expect(args.endDate).toBe("2026-11-20T21:00:00.000Z");
  });
});

describe("searchArgs — the cache-key tripwire (WP 1.3)", () => {
  it("the default view's args match the sidecar's recentQueryArgs contract exactly", () => {
    const args = searchArgs({ text: "", maxResults: 50, offset: 0 });
    expect(args.query).toBe("");
    expect(args.maxResults).toBe(50);
    expect(args.offset).toBe(0);
    expect(args.fields).toEqual([
      "date",
      "author",
      "recipients",
      "ccList",
      "subject",
      "read",
      "flagged",
      "tags",
      "preview",
    ]);
    const expected = new Date(Math.floor((Date.now() - 14 * 86_400_000) / 3_600_000) * 3_600_000).toISOString();
    expect(args.startDate).toBe(expected);
    // Nothing else may leak into the default-view key.
    expect(Object.keys(args).sort()).toEqual(["fields", "maxResults", "offset", "query", "startDate"]);
  });

  it("carries searchBody and explicit ranges on explicit queries", () => {
    const args = searchArgs({ text: "invoice", searchBody: true, dateRange: "all" });
    expect(args.searchBody).toBe(true);
    expect(args.startDate).toBeUndefined();
    expect(args.endDate).toBeUndefined();
  });

  it("an untyped default query with a non-default range drops the frozen formula", () => {
    const args = searchArgs({ text: "", dateRange: "7d" });
    expect(args.startDate).toBe(dateRangeToArgs("7d").startDate);
  });
});

describe("countArgs — countOnly builder (WP 1.8)", () => {
  it("emits countOnly: true and never fields", () => {
    const args = countArgs({ text: "invoice", scopeFolder: "imap://demo/Inbox" });
    expect(args.countOnly).toBe(true);
    expect(args.fields).toBeUndefined();
    expect(args.folderPath).toBe("imap://demo/Inbox");
    expect(args.query).toBe("invoice");
  });

  it("carries the range and body flags but a 1-row page", () => {
    const args = countArgs({ text: "", searchBody: true, dateRange: "7d" });
    expect(args.searchBody).toBe(true);
    expect(args.startDate).toBeTruthy();
    expect(args.maxResults).toBe(1);
    expect(args.offset).toBe(0);
  });
});

describe("mock countMessages (WP 1.8 mock parity)", () => {
  it("answers { count, incomplete: false } from the fixture filter chain", async () => {
    const backend = createMockBackend();
    const all = await backend.searchMessages({ text: "" });
    const counted = await backend.countMessages({ text: "" });
    expect(counted.count).toBe(all.totalMatches);
    expect(counted.incomplete).toBe(false);
    const scoped = await backend.countMessages({ text: "Rechnung" });
    expect(scoped.count).toBeLessThan(counted.count);
    expect(scoped.count).toBeGreaterThan(0);
  });
});
