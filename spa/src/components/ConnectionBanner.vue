<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import IconGlyph from "./IconGlyph.vue";
import { useConnectionStore } from "../stores/connection";

/**
 * WP 2.12: the connection-lost banner — a thin honest strip that says the
 * live updates are down and offers one Retry all. The browser owns the
 * EventSource reconnect; this never pretends to fix the stream itself.
 * Red stays in the status dot (DESIGN.md — the ground stays paper).
 */

const connection = useConnectionStore();
</script>

<template>
  <div
    v-if="connection.degraded"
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
