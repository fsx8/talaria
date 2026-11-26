/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 4.3: push payload shaping, pure and dependency-free so vitest can
 * drive it. Privacy posture: the DEFAULT payload is the count-only pair
 * of today; sender/subject enrichment is opt-in per subscription
 * (`rich: true`, stored at subscribe time by push.js addSubscription —
 * re-subscribing refreshes it). The delta search that FEEDS the
 * enrichment runs only when at least one stored subscription asked.
 */

/**
 * The cheap delta read: messages arrived since the previous poll, minimal
 * fields. ONE searchMessages call per count change, only when a rich
 * subscription exists. Not hour-floored on purpose — this is a live
 * delta probe that bypasses the cache (the hour-floor invariant governs
 * recentQueryArgs' cache keys, not this).
 * @param {number} sinceMs epoch ms of the previous poll observation
 * @returns {Record<string, unknown>}
 */
export function deltaSearchArgs(sinceMs) {
  const since = Number.isFinite(sinceMs) && sinceMs > 0 ? sinceMs : Date.now() - 60_000;
  return {
    query: '',
    startDate: new Date(since).toISOString(),
    maxResults: 3,
    fields: ['author', 'subject', 'date'],
  };
}

/**
 * The subscription record for the store: preserve the rich flag, drop
 * everything else unknown (same shape push.js persisted before — records
 * without `rich` keep count-only payloads; re-subscribing refreshes it).
 * @param {any} body a validated PushSubscription JSON (+ optional rich)
 * @param {string} addedAt ISO timestamp
 * @returns {{endpoint: string, keys: {p256dh: string, auth: string}, addedAt: string, rich?: boolean}}
 */
export function subscriptionRecord(body, addedAt) {
  const record = {
    endpoint: body.endpoint,
    keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
    addedAt,
  };
  if (body.rich === true) record.rich = true;
  return record;
}

/**
 * Whether ANY stored subscription asked for rich payloads — the gate for
 * the delta search (never run when nobody asked).
 * @param {Array<{rich?: boolean}>} list
 * @returns {boolean}
 */
export function anyRichSubscriptions(list) {
  return Array.isArray(list) && list.some((sub) => sub?.rich === true);
}

/**
 * The enriched payload for rich subscriptions: the count-only base plus
 * sender/subject/messageRef/deep-link from the delta row's FIRST match.
 * Missing fields never crash — each is added only when honestly present,
 * so the SW renderer can fall back to today's copy per field. The
 * deep-link builder is injected by the caller (sidecar/src/folder-token.js
 * messageDeepLink) so this module stays dependency-free; a builder throw
 * is caught — the payload just loses its url.
 * @param {{unread: number | null, ts: string, test?: boolean}} base
 * @param {Record<string, unknown> | undefined} row the delta search's row
 * @param {(folderPath: string, id: string) => string} deepLinkBuilder
 * @returns {typeof base & {sender?: string, subject?: string, messageRef?: {id: string, folderPath: string}, url?: string}}
 */
export function buildEnrichedPayload(base, row, deepLinkBuilder) {
  const payload = { ...base };
  if (!row || typeof row !== 'object') return payload;
  if (typeof row.author === 'string' && row.author) payload.sender = row.author;
  if (typeof row.subject === 'string' && row.subject) payload.subject = row.subject;
  if (
    typeof row.id === 'string' &&
    row.id &&
    typeof row.folderPath === 'string' &&
    row.folderPath
  ) {
    payload.messageRef = { id: row.id, folderPath: row.folderPath };
    try {
      payload.url = deepLinkBuilder(row.folderPath, row.id);
    } catch {
      /* a token failure must never take the payload down — no url then */
    }
  }
  return payload;
}
