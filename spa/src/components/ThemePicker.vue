<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import ThemeBrowser from "./ThemeBrowser.vue";

/**
 * The Settings-page theme picker (review #17): the identity themes as
 * large preview cards, the palettes as a searchable list — shared with
 * the TopBar menu via ThemeBrowser (live hover previews included).
 */
</script>

<template>
  <div data-testid="theme-picker">
    <ThemeBrowser />
  </div>
</template>
