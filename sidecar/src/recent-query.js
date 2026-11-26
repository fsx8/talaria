/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 4.4: the SPA's default register query formula, extracted from
 * index.js as a dependency-free pure module. The hour-floored
 * `startDate` — and the whole default-view argument shape — is a hard
 * cache-key contract with the SPA (spa/src/api/real-backend.ts
 * `recentQueryArguments` + `searchArgs`): /api/bootstrap's `recent` and
 * the prewarm deliberately use the EXACT arguments the SPA's boot query
 * sends, so one cache entry serves both.
 *
 * The vitest suite imports this module DIRECTLY and compares computed
 * values against the SPA side (tests/query-args.spec.ts) — that test is
 * the enforcement point; the "KEEP IN SYNC" comments alone were not.
 * Never import index.js instead: its module scope fails fast on a
 * missing COMMONPOST_MCP_TOKEN.
 */

/** How far back the default (unfiltered) register view reaches. */
export const RECENT_DAYS = 14;

/** One entry per register row column — must mirror the SPA's ROW_FIELDS. */
export const RECENT_ROW_FIELDS = Object.freeze([
  'date',
  'author',
  'recipients',
  'ccList',
  'subject',
  'read',
  'flagged',
  'tags',
  'preview',
]);

/**
 * The default view's hour-floored cutoff: `now - RECENT_DAYS` days,
 * floored to the hour so identical arguments — and therefore identical
 * sidecar cache keys — stay stable within the hour. KEEP IN SYNC with
 * `recentQueryArguments` in spa/src/api/real-backend.ts.
 * @param {number} [now] epoch ms (defaults to Date.now())
 * @returns {string} ISO instant
 */
export function recentStartDate(now = Date.now()) {
  return new Date(Math.floor((now - RECENT_DAYS * 86400000) / 3600000) * 3600000).toISOString();
}

/**
 * The exact searchMessages arguments of the SPA's boot/default query.
 * @param {number} [now] epoch ms (defaults to Date.now())
 * @returns {Record<string, unknown>}
 */
export function recentQueryArgs(now = Date.now()) {
  return {
    query: '',
    maxResults: 50,
    offset: 0,
    fields: [...RECENT_ROW_FIELDS],
    startDate: recentStartDate(now),
  };
}
