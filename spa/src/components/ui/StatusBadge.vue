<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
/**
 * A status chip: soft tint + ink (the tag-chip rule promoted to the general
 * badge rule — never a solid color flood, never dashed). One voice for
 * verification verdicts, connection states, send results.
 */
withDefaults(
  defineProps<{
    tone?: "neutral" | "primary" | "success" | "warning" | "info" | "error";
  }>(),
  { tone: "neutral" },
);
</script>

<template>
  <span class="badge badge-soft" :class="`badge-${tone}`"><slot /></span>
</template>
