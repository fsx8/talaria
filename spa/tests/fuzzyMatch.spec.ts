/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { fuzzyScore } from "../src/composables/fuzzyMatch";

/** WP 2.21: the palette's subsequence scorer — prefix and boundary
 *  bonuses, contiguity runs, ties, unicode, honest misses. */

describe("fuzzyScore (WP 2.21)", () => {
  it("matches subsequences in order and rejects broken ones", () => {
    expect(fuzzyScore("inv", "Invoices")).toBeGreaterThan(0);
    expect(fuzzyScore("inx", "Inbox")).toBeGreaterThan(0); // i-n-x subsequence
    expect(fuzzyScore("xni", "Inbox")).toBe(-1); // out of order
    expect(fuzzyScore("zzz", "Inbox")).toBe(-1);
  });

  it("rewards prefixes over scattered matches", () => {
    const prefix = fuzzyScore("arc", "Archive");
    const scattered = fuzzyScore("arc", "Schallarchiv"); // a…r…c, no boundary, no run
    expect(prefix).toBeGreaterThan(scattered);
    expect(scattered).toBeGreaterThan(0);
  });

  it("rewards word boundaries (the 'sea' case ranks the word-start match over the word fragment)", () => {
    const boundary = fuzzyScore("sea", "Seaside folder");
    const inside = fuzzyScore("sea", "Unseasonal");
    expect(boundary).toBeGreaterThan(inside);
  });

  it("rewards contiguous runs over gaps", () => {
    const contiguous = fuzzyScore("fil", "Filing");
    const gapped = fuzzyScore("fil", "F a i l");
    expect(contiguous).toBeGreaterThan(gapped);
  });

  it("prefers shorter labels at equal match quality (tie behavior)", () => {
    const short = fuzzyScore("log", "Logo");
    const long = fuzzyScore("log", "Logo refresh — archived variants of 2025");
    expect(short).toBeGreaterThan(long);
  });

  it("is case-insensitive and unicode-safe", () => {
    expect(fuzzyScore("RECH", "Rechnung 24816")).toBeGreaterThan(0);
    expect(fuzzyScore("druck", "Druckfreigabe für die Banner")).toBeGreaterThan(0);
    expect(fuzzyScore("übe", "Überweisung")).toBeGreaterThan(0);
  });

  it("an empty query matches everything neutrally (the landing page)", () => {
    expect(fuzzyScore("", "Anything")).toBe(0);
    expect(fuzzyScore("", "Else")).toBe(0);
  });
});
