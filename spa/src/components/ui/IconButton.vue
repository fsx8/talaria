<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
import { computed } from "vue";

/**
 * The one icon-only button: ghost by default, always `aria-label` + `title`
 * (both, always — the a11y floor), always the ≥44px `.touch-target` hit
 * ring. Retires the per-component class duplication. The glyph rides the
 * default slot (an IconGlyph).
 */
const props = withDefaults(
  defineProps<{
    /** the accessible name — rendered as BOTH aria-label and title */
    label: string;
    variant?: "ghost" | "outline" | "error";
    size?: "xs" | "sm" | "md";
    disabled?: boolean;
    type?: "button" | "submit";
  }>(),
  { variant: "ghost", size: "sm", disabled: false, type: "button" },
);

const classes = computed(() => [
  "btn",
  props.variant === "outline" ? "btn-outline" : "btn-ghost",
  props.variant === "error" ? "btn-error" : "",
  `btn-${props.size}`,
  "touch-target",
]);
</script>

<template>
  <button :type="type" :class="classes" :disabled="disabled" :aria-label="label" :title="label">
    <slot />
  </button>
</template>
