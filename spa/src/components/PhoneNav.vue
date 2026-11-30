<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computed } from "vue";
import IconGlyph from "./IconGlyph.vue";
import { useMailStore } from "../stores/mail";
import { useUiStore, type ActiveView } from "../stores/ui";

/**
 * The phone's bottom navigation. Review #27: it carries VIEWS only —
 * the hamburger owns folders, the search field owns search, and the
 * unread filter lives in the register's Filter disclosure; the duplicate
 * toggles are gone and the active view is marked. While the reader is
 * open it becomes the record pager (back/prev/next). Review #28: the
 * whole bar steps aside while the rail drawer is open (App.vue hides it),
 * so the drawer's scrim covers everything.
 */

const ui = useUiStore();
const mail = useMailStore();

const reading = computed(() => ui.phoneView === "reader");

const views: Array<{ view: ActiveView; icon: "book" | "people" | "calendar" | "gear"; label: string }> = [
  { view: "mail", icon: "book", label: "Register" },
  { view: "agenda", icon: "calendar", label: "Agenda" },
  { view: "contacts", icon: "people", label: "Contacts" },
  { view: "settings", icon: "gear", label: "Settings" },
];

/** WP 2.1: Back walks history only when this entry was pushed by opening a
 *  record — otherwise (first entry, external nav) the list is shown in
 *  place, never a dead back. */
function goBack() {
  const state = window.history.state as { viaMessage?: boolean } | null;
  if (state?.viaMessage) window.history.back();
  else ui.backToList();
}
</script>

<template>
  <nav
    class="flex h-14 flex-none items-stretch border-t border-base-300/70 bg-base-100/90 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    aria-label="Phone navigation"
  >
    <template v-if="reading">
      <button
        class="flex flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium"
        :class="ui.phoneView === 'reader' ? '' : 'text-base-content/70'"
        @click="goBack"
      >
        <IconGlyph name="arrow-left" :size="17" />
        Back
      </button>
      <button
        class="flex flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium text-base-content/70 disabled:opacity-35"
        :disabled="!mail.prevId"
        @click="mail.selectPrev()"
      >
        <IconGlyph name="chevron-left" :size="17" />
        Prev
      </button>
      <button
        class="flex flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium text-base-content/70 disabled:opacity-35"
        :disabled="!mail.nextId"
        @click="mail.selectNext()"
      >
        <IconGlyph name="chevron-right" :size="17" />
        Next
      </button>
    </template>
    <template v-else>
      <!-- review #27: views only, the active one a tint pill -->
      <button
        v-for="entry in views"
        :key="entry.view"
        class="flex flex-1 items-center justify-center"
        :aria-current="ui.activeView === entry.view ? 'page' : undefined"
        @click="ui.openView(entry.view)"
      >
        <span
          class="flex flex-col items-center gap-0.5 rounded-full px-4 py-1 text-[10.5px] font-medium transition-colors"
          :class="ui.activeView === entry.view ? 'bg-primary/10 text-primary' : 'text-base-content/70'"
        >
          <IconGlyph :name="entry.icon" :size="17" />
          {{ entry.label }}
        </span>
      </button>
    </template>
  </nav>
</template>
