/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tools/call bridge status for /api/health (outage-2026-11-28).
 *
 * `/api/health` used to answer green from the `initialize` probe alone —
 * the initialize channel can stay up while the tools/call path is wedged
 * or vanished (the documented post-jam split-brain: health green, register
 * 502ing, nobody able to tell which layer lied). The honest signal is the
 * SSE poller's own observation: it IS a tools/call every 60 s
 * (countOnly searchMessages), so its last-success / last-error timestamps
 * are the bridge's liveness with no extra probe, no extra load, and no
 * new failure mode.
 *
 * Dependency-free pure module so vitest drives the rules (mirrors
 * recent-query.js / journal.js): never import index.js — its module scope
 * fails fast on a missing COMMONPOST_MCP_TOKEN.
 *
 * This status sees only what the sidecar sees: bridge and sidecar death.
 * A dead Cloudflare Access session is invisible here — Access redirects
 * at the edge, before the tunnel, so the request never lands (outage
 * 2026-11-28, layer 4). The client detects that shape instead
 * (docs/local/spa-spec-session-expiry.md).
 */

/** Silence beyond this multiple of the active poll cadence means the poll
 *  itself stopped answering for the bridge — report down, not ok. */
export const BRIDGE_SILENCE_FACTOR = 2;

/** Fixed grace added on top of the factored cadence (timer jitter, one
 *  slow poll window). */
export const BRIDGE_GRACE_MS = 30_000;

/**
 * The silence budget for one poll cadence: 2× the interval + grace.
 * @param {number} pollMs the ACTIVE poll interval (60 s poll mode, the
 *   journal's 5 min reconciliation tick once live)
 * @returns {number} ms
 */
export function bridgeGraceMs(pollMs) {
  return pollMs * BRIDGE_SILENCE_FACTOR + BRIDGE_GRACE_MS;
}

/**
 * @typedef {Object} BridgeStatusInput
 * @property {number} pollMs the ACTIVE poll interval
 * @property {number | null} lastOkAt epoch ms of the last successful
 *   tools/call (the poll's last observation; null = none since boot)
 * @property {string | null} lastError the poll's last error text
 * @property {number | null} lastErrorAt epoch ms of that error
 */

/**
 * @typedef {Object} BridgeStatus
 * @property {'ok' | 'down' | 'starting'} status
 *   - `starting`: no successful tools/call yet since boot and no error
 *     either — the first poll is still in flight, the sidecar honestly
 *     does not know yet
 *   - `down`: the poll observed a failure (including when NO tools/call
 *     ever answered since boot — never-successful + failing is down, not
 *     starting), or the poll has been silent longer than the cadence
 *     allows
 *   - `ok`: a tools/call answered within the silence budget and no error
 *     is standing
 * @property {string | null} lastOkAt ISO instant of the last success
 * @property {string | null} lastError the standing error text, if any
 * @property {string | null} lastErrorAt ISO instant of that error
 * @property {number} pollMs the cadence this status was derived from
 * @property {number | null} ageMs ms since the last success (null when none)
 */

/**
 * The health-facing bridge status. Timestamps go out as ISO instants; the
 * error text is the poller's own message (port numbers, no tokens, no
 * mailbox content).
 * @param {BridgeStatusInput} state
 * @param {number} [now] epoch ms (defaults to Date.now())
 * @returns {BridgeStatus}
 */
export function bridgeStatus(state, now = Date.now()) {
  const lastOkAt = state.lastOkAt !== null && state.lastOkAt > 0 ? state.lastOkAt : null;
  const ageMs = lastOkAt !== null ? Math.max(0, now - lastOkAt) : null;
  const silentTooLong = lastOkAt !== null && ageMs !== null && ageMs > bridgeGraceMs(state.pollMs);

  let status;
  if (lastOkAt === null) status = state.lastError ? 'down' : 'starting';
  else if (state.lastError !== null && state.lastError !== '') status = 'down';
  else if (silentTooLong) status = 'down';
  else status = 'ok';

  return {
    status,
    lastOkAt: lastOkAt !== null ? new Date(lastOkAt).toISOString() : null,
    lastError: state.lastError ?? null,
    lastErrorAt:
      state.lastErrorAt !== null && state.lastErrorAt > 0
        ? new Date(state.lastErrorAt).toISOString()
        : null,
    pollMs: state.pollMs,
    ageMs,
  };
}
