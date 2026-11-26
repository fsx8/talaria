/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { defineStore } from "pinia";
import { BackendError, getBackend } from "../api";
import { useAccountsStore } from "./accounts";
import { useMailStore } from "./mail";

/**
 * WP 2.12: honest connection state for the live tier. Two independent
 * signals, one banner:
 * - `live` — the SSE stream's own answer (null = unknown: mock mode, or no
 *   stream answer yet). The browser owns reconnects; this only reports.
 * - `failedCalls` — consecutive retryable failures of the register query,
 *   decayed to zero on the first success.
 * The ground stays base-200/300; red lives in the status dot, never a
 * red ribbon (DESIGN.md).
 */

export const useConnectionStore = defineStore("connection", {
  state: () => ({
    /** Stream up/down; null = unknown. */
    live: null as boolean | null,
    /** Consecutive retryable register-query failures. */
    failedCalls: 0,
  }),

  getters: {
    /** The banner condition: the stream is down, or calls keep failing. */
    degraded(state): boolean {
      return state.live === false || state.failedCalls >= 2;
    },
  },

  actions: {
    noteFailure() {
      this.failedCalls += 1;
    },
    noteSuccess() {
      this.failedCalls = 0;
    },

    /** The banner's one button: refresh the register, the tallies, and
     *  the health probe — the browser keeps owning the stream reconnect. */
    async retryAll() {
      const mail = useMailStore();
      const accounts = useAccountsStore();
      this.failedCalls = 0;
      await Promise.allSettled([mail.refresh(), accounts.refreshUnread(), getBackend().getHealth()]);
    },

    /** Wire the seam's connection stream once per session (App.vue mount).
     *  Returns the unsubscribe, or null when the backend has no stream. */
    init(): (() => void) | null {
      const backend = getBackend();
      if (typeof backend.onConnectionChange !== "function") return null;
      return backend.onConnectionChange((up) => {
        this.live = up;
        if (up) this.failedCalls = 0;
      });
    },
  },
});

/** True when a caught error should feed the banner's failed-call counter. */
export function isRetryableError(cause: unknown): boolean {
  return cause instanceof BackendError && cause.retryable;
}
