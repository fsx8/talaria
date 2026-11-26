/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 2.21: the command palette's subsequence scorer — pure, no dependency.
 * `query` must appear in `label` as a subsequence (in order); the score
 * rewards prefixes, word boundaries and contiguous runs, and prefers
 * shorter labels at equal matches. -1 = no match.
 */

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
    if (li === prevIndex + 1) {
      run += 1;
      score += 4 + run * 2; // contiguity: consecutive matches streak
    } else {
      run = 0;
      score += 1;
    }
    if (li === 0) score += 8; // prefix
    if (li === 0 || /[\s/.:@_,-]/.test(l[li - 1]!)) score += 2; // word boundary
    prevIndex = li;
    qi += 1;
  }
  if (qi < q.length) return -1; // not a subsequence — no match
  score += Math.max(0, 12 - Math.floor(l.length / 8)); // brevity tiebreak
  return score;
}
