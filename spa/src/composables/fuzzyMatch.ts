/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 2.21: the command palette's scorer — pure, no dependency.
 *
 * `query` must appear in `label` in order, but a bare subsequence is not
 * enough (review round 2, finding 5: "density" used to rank "Theme:
 * Garden"). Two disciplines on top of the old contiguity scoring:
 *
 *  - ANCHORING: the query's FIRST character must land on the label's own
 *    words — the very start or right after a word boundary. A mid-word
 *    landing is subsequence noise, never a match; later characters may
 *    still sit inside words, with contiguity runs and word-boundary hits
 *    rewarded as before.
 *  - A MINIMUM SCORE: at equal match quality shorter labels win the
 *    brevity tiebreak, but a total under MIN_SCORE is scattered luck —
 *    the source contributes nothing (the palette skips it).
 */

const WORD_BOUNDARY = /[\s/.:@_,-]/;

/** Under this total a match is noise, not a hit. */
const MIN_SCORE = 10;

/** The brevity tiebreak's ceiling (the old unbounded 12 let two-letter
 *  luck past any threshold). */
const BREVITY_CAP = 8;

export function fuzzyScore(query: string, label: string): number {
  const q = query.toLowerCase();
  const l = label.toLowerCase();
  if (!q) return 0;
  let qi = 0;
  let score = 0;
  let prevIndex = -2;
  let run = 0;
  for (let li = 0; li < l.length && qi < q.length; li++) {
    if (l[li] !== q[qi]) continue;
    // The anchor: the first query character may only land on a word start.
    if (qi === 0 && li !== 0 && !WORD_BOUNDARY.test(l[li - 1]!)) continue;
    if (li === prevIndex + 1) {
      run += 1;
      score += 4 + run * 2; // contiguity: consecutive matches streak
    } else {
      run = 0;
      score += 1;
    }
    if (li === 0) score += 8; // prefix
    if (li === 0 || WORD_BOUNDARY.test(l[li - 1]!)) score += 2; // word boundary
    prevIndex = li;
    qi += 1;
  }
  if (qi < q.length) return -1; // not an anchored subsequence — no match
  score += Math.max(0, BREVITY_CAP - Math.floor(l.length / 8)); // brevity tiebreak
  return score >= MIN_SCORE ? score : -1; // below the floor — contributes nothing
}
