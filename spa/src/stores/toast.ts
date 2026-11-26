/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { defineStore } from "pinia";

/**
 * Marginalia (Round 3): the small confirmation slips for the W1 organize
 * actions. Optimistic UI is the rule — the toast confirms what stuck and
 * reports what rolled back, in the register's agate voice. WP 4.4 (Tier 1)
 * adds action-bearing slips ("Filed under X · Undo"): they live 7 s, are
 * exempt from the visible-slips eviction (only expired slips evict), and
 * a fresh slip displaces an older action slip.
 */

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  kind: "ok" | "err";
  text: string;
  /** Reversal affordance (Undo) — present only on slips that can act. */
  action?: ToastAction;
}

const VISIBLE_MAX = 3;
const LIFETIME_MS = 4_200;
/** Action slips linger longer — reading "Undo" takes a beat more. */
const ACTION_LIFETIME_MS = 7_000;

export const useToastStore = defineStore("toast", {
  state: () => ({
    items: [] as Toast[],
    nextId: 1,
  }),
  actions: {
    /** Confirm a settled action (optimistic update that survived the round-trip). */
    ok(text: string) {
      this.push({ kind: "ok", text });
    },
    /** Report a failed action that was rolled back. */
    err(text: string) {
      this.push({ kind: "err", text });
    },
    /** Confirm with a reversal affordance (WP 4.4: "Filed under X · Undo"). */
    okWithAction(text: string, action: ToastAction) {
      this.push({ kind: "ok", text, action });
    },
    push(partial: { kind: Toast["kind"]; text: string; action?: ToastAction }) {
      const toast: Toast = { id: this.nextId++, ...partial };
      // Newest first among action slips: a fresh undo slip must not be
      // pushed out by unrelated noise.
      this.items.push(toast);
      while (this.items.length > VISIBLE_MAX) {
        // Evict only EXPIRED slips — an action-bearing slip stays reachable
        // for its full lifetime even when the outlet runs out of room.
        const expiredIndex = this.items.findIndex((item) => !item.action);
        if (expiredIndex >= 0) {
          this.dismiss(this.items[expiredIndex]!.id);
          continue;
        }
        // Everything left carries an action — drop the OLDEST one anyway
        // (the outlet must not grow without bound); the state it undid is
        // still correct, only the shortcut is gone.
        this.dismiss(this.items[0]!.id);
      }
      setTimeout(() => this.dismiss(toast.id), toast.action ? ACTION_LIFETIME_MS : LIFETIME_MS);
    },
    dismiss(id: number) {
      this.items = this.items.filter((t) => t.id !== id);
    },
  },
});
