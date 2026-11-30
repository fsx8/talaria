<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
/**
 * The designed empty state: one centered line that says what is true,
 * an optional hint, an optional drawn glyph above. Plain product copy —
 * "Select a message to read", "No results" — no metaphor voice.
 */
defineProps<{
  title: string;
  hint?: string;
}>();
</script>

<template>
  <div class="flex flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
    <div v-if="$slots.icon" class="mb-1 text-base-content/30" aria-hidden="true">
      <slot name="icon" />
    </div>
    <p class="text-sm font-medium text-base-content/70">{{ title }}</p>
    <p v-if="hint" class="max-w-[40ch] text-[12.5px] leading-snug text-base-content/65">{{ hint }}</p>
    <slot />
  </div>
</template>
