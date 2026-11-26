/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import {
  INITIAL_SWIPE,
  SWIPE_COMMIT_PX,
  SWIPE_ENGAGE_PX,
  SWIPE_TRAVEL_PX,
  swipeMove,
  swipeShouldCommit,
  swipeTravel,
} from "../src/composables/swipe";

/** WP 2.20: the pure gesture classifier — vertical wins, the sub-8px hold
 *  belongs to the long-press, horizontal dominance engages, thresholds
 *  decide commit, and the visual travel clamps. */

describe("swipe classifier (WP 2.20)", () => {
  it("stays undecided under the 8px engage threshold (long-press territory)", () => {
    expect(swipeMove(INITIAL_SWIPE, 4, 4)).toEqual(INITIAL_SWIPE);
    expect(swipeMove(INITIAL_SWIPE, 7, 0)).toEqual(INITIAL_SWIPE);
  });

  it("engages only when horizontal travel dominates 1.2×", () => {
    const engaged = swipeMove(INITIAL_SWIPE, 20, 4); // 20 > 1.2*4
    expect(engaged.engaged).toBe(true);
    expect(engaged.dx).toBe(20);
    const vertical = swipeMove(INITIAL_SWIPE, 6, 30);
    expect(vertical.engaged).toBe(false);
    expect(vertical.abandoned).toBe(true);
    // Dominance tie goes to the scroll: 10 vs 10 fails 1.2×.
    expect(swipeMove(INITIAL_SWIPE, 10, 10).engaged).toBe(false);
  });

  it("an abandoned gesture stays dead; an engaged one keeps tracking", () => {
    const abandoned = swipeMove(INITIAL_SWIPE, 2, 30);
    expect(swipeMove(abandoned, 200, 0)).toBe(abandoned); // same state out
    const engaged = swipeMove(INITIAL_SWIPE, 20, 4);
    expect(swipeMove(engaged, 60, 30).dx).toBe(60); // keeps tracking horizontally
  });

  it("commits past 96px in either direction", () => {
    expect(swipeShouldCommit(96)).toBe(true);
    expect(swipeShouldCommit(-120)).toBe(true);
    expect(swipeShouldCommit(95)).toBe(false);
    expect(swipeShouldCommit(0)).toBe(false);
    expect(SWIPE_COMMIT_PX).toBe(96);
    expect(SWIPE_ENGAGE_PX).toBe(8);
  });

  it("clamps the visual travel to ±48px", () => {
    expect(swipeTravel(30)).toBe(30);
    expect(swipeTravel(-30)).toBe(-30);
    expect(swipeTravel(500)).toBe(SWIPE_TRAVEL_PX);
    expect(swipeTravel(-500)).toBe(-SWIPE_TRAVEL_PX);
  });
});
