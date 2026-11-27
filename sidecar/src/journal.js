/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 4.1: the change-journal client's pure decision layer (fallback-first).
 *
 * The commonpost addon (v0.26.1) does NOT carry the change journal today —
 * the port of StefanoSalsano/thunderbird-mcp-rag's getChangesSince /
 * waitForNewMail into the addon is a DEFERRED step (docs/local/
 * ops-notes-tier4.md). This module therefore ships the ENTIRE client side
 * of the feature with automatic fallback: the boot probe fails silently
 * ("absent" is cached for the process lifetime, "down" is retried at a
 * low floor — never probe spam), the SSE hub keeps today's 60 s poll, and
 * the SPA contract is untouched (the hello only gains `journal: true`
 * when the journal actually answers).
 *
 * When the journal DOES answer, index.js runs a bounded listener loop:
 * waitForNewMail { timeoutSeconds ≈ 10, debounceMs } (a long-poll that
 * RETURNS — {events, timedOut}) fits inside the 20 s RPC window; each
 * wake reconciles getChangesSince(token) → {changes, nextToken,
 * resyncRequired}, flushes the affected cache keys INCLUDING
 * getRecentMessages (the 60 s poller never flushes that one), and
 * coalesces bursts to ≤1 broadcast per interval. pollUnread then demotes
 * to a 5 min reconciliation tick. All DECISIONS live here so vitest can
 * drive them without a sidecar; upstream API shapes are documented by
 * the upstream repo and kept thin on purpose.
 */

/** The upstream tool names (kept in ONE place; the port must match). */
export const JOURNAL_TOOLS = Object.freeze({
  since: 'getChangesSince',
  wait: 'waitForNewMail',
});

/**
 * The boot probe call: one cheap getChangesSince. Cheap on purpose — the
 * addon answers unknown tools with a protocol error (a valid proxied
 * answer, not a crash), which is the "absent" signal.
 * @returns {{name: string, arguments: Record<string, unknown>}}
 */
export function journalProbeCall() {
  return { name: JOURNAL_TOOLS.since, arguments: {} };
}

/**
 * The bounded listener call. 10 s (≤ the plan's ≈10 s, comfortably inside
 * the sidecar's 20 s RPC timeout); debounceMs lets upstream batch a burst
 * of IMAP events into one wake-up.
 * @param {{timeoutSeconds?: number, debounceMs?: number}} [overrides]
 * @returns {{name: string, arguments: {timeoutSeconds: number, debounceMs: number}}}
 */
export function journalWaitCall(overrides = {}) {
  const timeoutSeconds = Math.max(1, Math.min(Number(overrides.timeoutSeconds ?? 10), 15));
  const debounceMs = Math.max(0, Number(overrides.debounceMs ?? 250));
  return { name: JOURNAL_TOOLS.wait, arguments: { timeoutSeconds, debounceMs } };
}

/** @typedef {'live' | 'absent' | 'down'} JournalState */

/**
 * Decide the journal state from one boot-probe outcome. The caller passes
 * either the PARSED tools/call payload ({ok, data} — parseToolResult's
 * output) or the rpc failure envelope ({ok: false, kind, error}).
 *  - An rpc-kind error ("unknown tool") = the addon answers but has no
 *    journal: `absent`, cached for the process lifetime.
 *  - Any transport failure = `down`: retryable at the low floor (the
 *    addon may simply not be up YET at boot — TB restart ordering).
 *  - A successful call = `live`; the token rides along for the
 *    reconciliation loop.
 * @param {{ok: true, data: any} | {ok: false, kind: 'down'|'forbidden'|'rpc', error: any}} outcome
 * @returns {{state: JournalState, token: string | null, reason: string}}
 */
export function parseJournalProbe(outcome) {
  if (outcome.ok) {
    const payload = outcome.data;
    const token =
      payload && typeof payload === 'object' && typeof payload.nextToken === 'string'
        ? payload.nextToken
        : null;
    return { state: 'live', token, reason: 'probe answered' };
  }
  if (outcome.kind === 'rpc') {
    return { state: 'absent', token: null, reason: 'tool not offered by the addon' };
  }
  return {
    state: 'down',
    token: null,
    reason: `addon unreachable (${String(outcome.error).slice(0, 80)})`,
  };
}

/**
 * Map journal changes onto the broadcast scope entries
 * ({accountId, folderPath}) — deduped, junk dropped, unknown shapes
 * tolerated. Empty/absent changes mean "scope unknown" (the caller falls
 * back to the whole-scope behavior of today).
 * @param {any} changes
 * @returns {Array<{accountId: string, folderPath: string}>}
 */
export function scopesFromChanges(changes) {
  if (!Array.isArray(changes)) return [];
  const seen = new Set();
  const scopes = [];
  for (const change of changes) {
    const folderPath = typeof change?.folderPath === 'string' ? change.folderPath : '';
    if (!folderPath) continue;
    const accountId = typeof change?.accountId === 'string' ? change.accountId : '';
    const key = `${accountId}\n${folderPath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scopes.push({ accountId, folderPath });
  }
  return scopes;
}

/**
 * The bounded listener loop's wake answer: {events, timedOut} upstream.
 * A timedOut wake is NOT an event burst — it is the loop's liveness
 * heartbeat and must not trigger a reconcile; only real events do.
 * @param {any} data parsed waitForNewMail payload
 * @returns {{woke: boolean, timedOut: boolean, events: any[]}}
 */
export function parseWaitAnswer(data) {
  const timedOut = data?.timedOut === true;
  const events = Array.isArray(data?.events) ? data.events : [];
  return { woke: !timedOut && events.length > 0, timedOut, events };
}

/**
 * Reconcile answer: {changes, nextToken, resyncRequired}. On
 * resyncRequired the caller must fall back to a full refresh (flush all
 * mail-derived keys, scope unknown) and resume from the fresh token.
 * @param {any} data parsed getChangesSince payload
 * @returns {{changes: any[], token: string | null, resyncRequired: boolean}}
 */
export function parseSinceAnswer(data) {
  return {
    changes: Array.isArray(data?.changes) ? data.changes : [],
    token: typeof data?.nextToken === 'string' ? data.nextToken : null,
    resyncRequired: data?.resyncRequired === true,
  };
}

/**
 * Coalescing decision: bursts arrive per wake-up; the SSE hub broadcasts
 * at most once per minIntervalMs. Returns whether a broadcast may go out
 * NOW, or how long the caller should wait before the merged one.
 * @param {number} now epoch ms
 * @param {number} lastBroadcastAt epoch ms of the last broadcast (0 = never)
 * @param {number} minIntervalMs
 * @returns {{broadcastNow: boolean, delayMs: number}}
 */
export function coalesceBroadcast(now, lastBroadcastAt, minIntervalMs) {
  const elapsed = now - lastBroadcastAt;
  if (lastBroadcastAt === 0 || elapsed >= minIntervalMs) return { broadcastNow: true, delayMs: 0 };
  return { broadcastNow: false, delayMs: minIntervalMs - elapsed };
}

/**
 * WP 4.2: does one cache-key's arguments overlap the changed scopes?
 * The journal-ready decision behind flushWhere — and the shape the SPA's
 * scoped-refresh mirrors client-side.
 *  - `args.folderPath` overlaps a change when they are equal, OR when the
 *    changed folder lives UNDER the args' scope (an account-root scope
 *    like `imap://u@h` contains `imap://u@h/INBOX`).
 *  - `args.accountId` overlaps on equality (listFolders/account args).
 *  - Args that name NEITHER (the global getRecentMessages digest) overlap
 *    every change — a global answer is touched by any mail movement.
 * @param {Record<string, unknown>} args parsed cache-key arguments
 * @param {Array<{accountId: string, folderPath: string}>} changed
 * @returns {boolean}
 */
export function scopeOverlaps(args, changed) {
  if (!Array.isArray(changed) || changed.length === 0) return true; // unknown scope: whole-tool
  const folderScope = typeof args?.folderPath === 'string' ? args.folderPath : '';
  const accountScope = typeof args?.accountId === 'string' ? args.accountId : '';
  if (!folderScope && !accountScope) return true; // global answer
  for (const change of changed) {
    if (accountScope && change.accountId === accountScope) return true;
    if (!folderScope) continue;
    if (change.folderPath === folderScope) return true;
    const under = folderScope.endsWith('/') ? folderScope : `${folderScope}/`;
    if (change.folderPath.startsWith(under)) return true;
  }
  return false;
}

/**
 * The hello capability field: present ONLY when the journal is live, so
 * the fallback hello is byte-identical to today's.
 * @param {JournalState} state
 * @returns {{journal: true} | Record<string, never>}
 */
export function journalHelloFields(state) {
  return state === 'live' ? { journal: true } : {};
}

/**
 * WP 4.7: the hello payload — ONE builder so the connect-time hello and
 * every broadcast hello-state update carry the same shape. `pollMs` is the
 * ACTIVE interval (60 s poll, or the journal's reconciliation tick once the
 * journal demoted it — reporting the constant lied about the real cadence).
 * Byte-identical to the pre-journal hello when nothing is degraded.
 * @param {{unread: number | null, pollMs: number, heartbeatMs: number, pollError: string | null, ts: string, journalState: 'unprobed' | 'live' | 'absent' | 'down'}} p
 * @returns {Record<string, unknown>}
 */
export function helloPayload(p) {
  return {
    unread: p.unread,
    pollMs: p.pollMs,
    heartbeatMs: p.heartbeatMs,
    pollError: p.pollError,
    ts: p.ts,
    ...journalHelloFields(p.journalState),
  };
}

/**
 * Whether a hello-state update must go out to CONNECTED clients: only on a
 * real transition (poll interval moved, poll error appeared or cleared) —
 * degrading byte-identically (no event at all) when nothing changed, so a
 * quiet feed never gets event spam.
 * @param {{pollMs: number, pollError: string | null}} prev
 * @param {{pollMs: number, pollError: string | null}} next
 * @returns {boolean}
 */
export function helloStateChanged(prev, next) {
  return prev.pollMs !== next.pollMs || (prev.pollError ?? null) !== (next.pollError ?? null);
}

/**
 * The ACTIVE poll interval for a journal state: the journal's slow
 * reconciliation tick once it is live, the plain poll interval otherwise
 * (fallback must be indistinguishable from today). Pure + exported so the
 * choice is driven by vitest; index.js passes its two constants.
 * @param {JournalState | 'unprobed'} journalState
 * @param {number} pollMs the poll-mode interval (60 s)
 * @param {number} journalMs the reconciliation tick (5 min)
 * @returns {number}
 */
export function pollIntervalFor(journalState, pollMs, journalMs) {
  return journalState === 'live' ? journalMs : pollMs;
}
