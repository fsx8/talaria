<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
import { ref } from "vue";
import IconGlyph from "../IconGlyph.vue";
import { vDismiss } from "../../composables/dismiss";

/**
 * The kebab: a toolbar's overflow actions behind one dots glyph. A
 * `<details class="dropdown">` on the shared `v-dismiss` directive (outside
 * click, Escape with focus return, view/scope change — the one dismissal
 * contract). Items render in the default slot as daisyUI menu buttons.
 * Exposes `close()` for callers that close after an action.
 */
withDefaults(
  defineProps<{
    /** the kebab's accessible name (aria-label + title, both always) */
    label?: string;
  }>(),
  { label: "More actions" },
);

const root = ref<HTMLDetailsElement | null>(null);

function close() {
  root.value?.removeAttribute("open");
}

defineExpose({ close });
</script>

<template>
  <details ref="root" v-dismiss class="dropdown dropdown-end">
    <summary
      class="btn btn-ghost btn-sm touch-target gap-0 px-2 text-base-content/80"
      :title="label"
      :aria-label="label"
    >
      <IconGlyph name="dots" :size="16" />
    </summary>

    <div
      class="dropdown-content z-30 mt-1 min-w-[13rem] rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]"
      role="menu"
      :aria-label="label"
    >
      <slot :close="close" />
    </div>
  </details>
</template>
