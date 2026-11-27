<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import IconGlyph from "./IconGlyph.vue";
import { useUiStore } from "../stores/ui";

/**
 * WP 2.13: the search operator cheat-sheet — a quiet popover beside the
 * search field (desktop and phone rows). No store, static copy: the five
 * operators, AND-match, quoted phrases, and the agate pointer at the
 * Search-scope setting. Dropdown behavior (review fix: a <details> that
 * never dismissed survived view changes and sat over Settings' theme
 * picker): Escape closes and hands focus back to the trigger, an outside
 * pointerdown closes, and a view change closes — the MoveMenu pattern.
 */

const root = ref<HTMLDetailsElement | null>(null);
const trigger = ref<HTMLElement | null>(null);

function close() {
  if (!root.value?.open) return;
  root.value.removeAttribute("open");
  trigger.value?.focus();
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && root.value?.open) {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

/** Any pointerdown outside the popover closes it (capture phase, so the
 *  click still lands where it was meant — e.g. the theme picker). */
function onDocumentPointerdown(event: PointerEvent) {
  if (!root.value?.open) return;
  const target = event.target as HTMLElement | null;
  if (target && root.value.contains(target)) return;
  root.value.removeAttribute("open");
}

// A view change (rail switcher, gear) must not leave the popover floating
// over the new view's content.
watch(
  () => useUiStore().activeView,
  () => root.value?.removeAttribute("open"),
);

onMounted(() => document.addEventListener("pointerdown", onDocumentPointerdown, true));
onBeforeUnmount(() => document.removeEventListener("pointerdown", onDocumentPointerdown, true));

const operators: Array<{ syntax: string; text: string }> = [
  { syntax: "from:", text: "Filed by a sender — from:mareike or from:\"Full Name\"" },
  { syntax: "to:", text: "Addressed to — to:vorstand@feldverein.org" },
  { syntax: "cc:", text: "On the carbon copy — cc:ada@example.de" },
  { syntax: "subject:", text: "In the subject line — subject:Rechnung" },
  { syntax: "participant:@domain", text: "Anyone on the record from one domain" },
];
</script>

<template>
  <details
    ref="root"
    class="dropdown dropdown-end flex-none"
    @keydown="onKeydown"
  >
    <summary
      ref="trigger"
      class="btn btn-ghost btn-xs btn-circle m-0.5 font-semibold"
      title="Search operators"
      aria-label="Search operators"
      data-testid="operator-help-trigger"
    >
      ?
    </summary>

    <div
      class="dropdown-content z-30 mt-1 w-[320px] rounded-field border border-base-300 bg-base-100 p-3 shadow-[0_8px_28px_var(--sheet-shadow)]"
      role="dialog"
      aria-label="Search operators"
      data-testid="operator-help"
    >
      <p class="agate mb-2 font-semibold uppercase tracking-[0.08em]">Search operators</p>
      <dl class="space-y-1.5">
        <div v-for="op in operators" :key="op.syntax" class="flex items-baseline gap-2">
          <!-- the column fits the LONGEST term (participant:@domain) so no
               syntax ever wraps mid-token (review fix: the fixed 15ch) -->
          <dt class="w-[19ch] flex-none whitespace-nowrap font-mono text-[11.5px] font-semibold text-primary">{{ op.syntax }}</dt>
          <dd class="min-w-0 text-[12px] leading-snug text-base-content/75">{{ op.text }}</dd>
        </div>
        <div class="flex items-baseline gap-2">
          <dt class="w-[19ch] flex-none whitespace-nowrap font-mono text-[11.5px] font-semibold text-primary">words</dt>
          <dd class="min-w-0 text-[12px] leading-snug text-base-content/75">Free text — every word must match (AND).</dd>
        </div>
        <div class="flex items-baseline gap-2">
          <dt class="w-[19ch] flex-none whitespace-nowrap font-mono text-[11.5px] font-semibold text-primary">"quoted"</dt>
          <dd class="min-w-0 text-[12px] leading-snug text-base-content/75">Exact phrase — "Logo refresh".</dd>
        </div>
      </dl>
      <p class="agate mt-2 border-t border-base-300 pt-1.5">
        <IconGlyph name="folder" :size="11" class="mr-1 inline align-[-1px]" />
        Typed queries are filed under the Search scope — Settings → Search.
      </p>
    </div>
  </details>
</template>
