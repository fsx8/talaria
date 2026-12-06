<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
/**
 * A section heading: 12px semibold small caps at the AA ink floor — the
 * one header voice for rail sections, settings panels, palette groups.
 * Visible, unlike the old near-invisible 10px group headers.
 */
withDefaults(
  defineProps<{
    tag?: "h2" | "h3" | "h4";
  }>(),
  { tag: "h3" },
);
</script>

<template>
  <component :is="tag" class="text-[12px] font-semibold uppercase tracking-[0.08em] text-base-content/65">
    <slot />
  </component>
</template>
