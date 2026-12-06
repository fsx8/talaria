<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
/**
 * One settings field row: label + control + optional hint, one grammar for
 * every settings surface. The hint is where "stored on this device"-style
 * honesty lives — plain sentences, 12px at the AA floor.
 */
defineProps<{
  label: string;
  /** wire the control's id here so the label owns it (a11y floor) */
  labelFor?: string;
  hint?: string;
}>();
</script>

<template>
  <div class="flex flex-col gap-1">
    <label :for="labelFor" class="text-[13px] font-medium text-base-content">{{ label }}</label>
    <slot />
    <p v-if="hint" class="text-[12px] leading-snug text-base-content/65">{{ hint }}</p>
  </div>
</template>
