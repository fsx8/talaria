/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WP 4.3: the deep-link token codec, ported EXACTLY from the SPA
 * (spa/src/composables/links.ts `folderToken`) so the sidecar can build
 * push-notification URLs the SPA's folder-token map resolves. A stale
 * token degrades to All mail (the WP 2.1 contract), so a drift here
 * would silently break deep links — the vitest sync test compares
 * computed values across both sides (tests/deep-link-token.spec.ts).
 *
 * Token = 8-char base36 of two FNV-1a rounds widened and folded into the
 * 36⁸ space. Deterministic across sessions; IMAP folder URIs are far too
 * unwieldy for a URL path.
 */

const TOKEN_CHARS = 8;
/** 36⁸ ≈ 2⁴¹ — the token space. */
const TOKEN_SPACE = 36n ** BigInt(TOKEN_CHARS);

/** @param {string} input @param {number} seed */
function fnv1a32(input, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * The 8-char base36 FNV-1a token of a folder URI. KEEP IN SYNC with
 * `folderToken` in spa/src/composables/links.ts (enforced by computed
 * values in the vitest suite, not by comment discipline).
 * @param {string} path the folder URI
 * @returns {string}
 */
export function folderToken(path) {
  const hi = fnv1a32(path, 0x811c9dc5);
  const lo = fnv1a32(`\u0000${path}`, 0x811c9dc5);
  const combined = (BigInt(hi) << 21n) | BigInt(lo >>> 11);
  return (combined % TOKEN_SPACE).toString(36).padStart(TOKEN_CHARS, '0');
}

/**
 * The Tier 2 deep link for one message: /f/<token>/<id>.
 * @param {string} folderPath
 * @param {string} id
 * @returns {string}
 */
export function messageDeepLink(folderPath, id) {
  return `/f/${folderToken(folderPath)}/${encodeURIComponent(id)}`;
}
