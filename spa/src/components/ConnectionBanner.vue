<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import IconGlyph from "./IconGlyph.vue";
import { SESSION_BANNER_TEXT, SESSION_NEW_TAB_LABEL, useConnectionStore } from "../stores/connection";

/**
 * WP 2.12: the connection-lost banner — a thin honest strip that says the
 * live updates are down and offers one Retry all. The browser owns the
 * EventSource reconnect; this never pretends to fix the stream itself.
 * Red stays in the status dot (DESIGN.md — the ground stays paper).
 *
 * Outage 2026-11-28 (layer 4): when the access gate's session expired, the
 * generic "retrying" copy was a lie — retrying cannot restore a session,
 * and the PWA precache masks the login redirect. The session branch
 * outranks the degraded strip (exactly one banner renders) and hands over
 * the real remedy: open a new tab, sign in, come back — the register then
 * heals itself (next successful call + SSE onopen) without a reload, so
 * navigating away is never offered.
 */

const connection = useConnectionStore();

/** A user-gesture click, so no popup-blocker issue. The new tab hits the
 *  live gate (login page), the original tab keeps its state. */
function openNewTab() {
  window.open(window.location.origin, "_blank", "noopener");
}
</script>

<template>
  <div
    v-if="connection.sessionExpired"
    class="flex flex-none items-center gap-2 border-b border-base-300 bg-base-200 px-3 py-1 md:px-4"
    role="status"
    aria-live="polite"
    data-testid="connection-banner-session"
  >
    <span class="status status-error" aria-hidden="true" />
    <span class="agate flex-1 truncate">{{ SESSION_BANNER_TEXT }}</span>
    <button
      type="button"
      class="btn btn-ghost btn-xs agate h-6 flex-none gap-1"
      :aria-label="`${SESSION_NEW_TAB_LABEL} — sign in, then this tab recovers on its own`"
      @click="openNewTab"
    >
      <IconGlyph name="external" :size="12" />
      {{ SESSION_NEW_TAB_LABEL }}
    </button>
    <button
      type="button"
      class="btn btn-ghost btn-xs agate h-6 flex-none gap-1"
      aria-label="Retry — serves as the post-sign-in check"
      @click="connection.retryAll()"
    >
      <IconGlyph name="refresh" :size="12" />
      Retry
    </button>
  </div>
  <div
    v-else-if="connection.degraded"
    class="flex flex-none items-center gap-2 border-b border-base-300 bg-base-200 px-3 py-1 md:px-4"
    role="status"
    aria-live="polite"
    data-testid="connection-banner"
  >
    <span class="status status-error" aria-hidden="true" />
    <span class="agate flex-1 truncate">Live updates lost — retrying…</span>
    <button
      type="button"
      class="btn btn-ghost btn-xs agate h-6 flex-none gap-1"
      aria-label="Retry all — refresh the register, tallies and connection"
      @click="connection.retryAll()"
    >
      <IconGlyph name="refresh" :size="12" />
      Retry all
    </button>
  </div>
</template>
