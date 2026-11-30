<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
/**
 * An action toolbar: one flex row for a surface's controls. Overflows are
 * the caller's concern (pair with ToolbarOverflow for the kebab) — this
 * primitive owns the rhythm and the toolbar role.
 */
defineProps<{
  /** the toolbar's accessible name (aria-label) */
  label?: string;
}>();
</script>

<template>
  <div class="flex min-w-0 items-center gap-1" role="toolbar" :aria-label="label">
    <slot />
  </div>
</template>
