<!-- This Source Code Form is subject to the terms of the Mozilla Public
     * License, v. 2.0. If a copy of the MPL was not distributed with this
     * file, You can obtain one at https://mozilla.org/MPL/2.0/. -->

<script setup lang="ts">
import { computed } from "vue";

/**
 * The hue-tinted initial avatar — the identity system for rows, thread
 * cards, reader meta and contacts. Consumes the six stable `--acct-*`
 * hues (a hue index 0–5 maps onto them, matching the account chip legend).
 * Decorative by contract: `aria-hidden`, the sender's name always rides
 * adjacent text.
 */
const props = withDefaults(
  defineProps<{
    /** the display name the initial derives from */
    name: string;
    /** stable hue index 0–5 → the --acct-* account hues; `null` renders
     *  hue-LESS (no inline --avatar-hue at all — the scoped single-account
     *  views, where a hue would carry no provenance; the CSS fallback
     *  keeps the disc quiet) */
    hue?: number | null;
    size?: "xs" | "sm" | "md" | "lg";
  }>(),
  { hue: 0, size: "sm" },
);

const initial = computed(() => {
  for (const ch of Array.from(props.name.trim())) {
    if (/\p{L}|\p{N}/u.test(ch)) return ch.toUpperCase();
  }
  return "·";
});

const style = computed(() =>
  props.hue === null
    ? {}
    : { "--avatar-hue": `var(--acct-${((props.hue % 6) + 6) % 6})` },
);
</script>

<template>
  <!-- the letter paints via ::before (content: attr(data-initial)) — it
       must stay OUT of the row's textContent: harnesses and copy/paste
       read row text, and a stray initial would corrupt both -->
  <span class="initial-avatar" :class="`initial-avatar-${size}`" :style="style" :data-initial="initial" aria-hidden="true" />
</template>
