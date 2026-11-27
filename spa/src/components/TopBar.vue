<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import IconGlyph, { type IconName } from "./IconGlyph.vue";
import { vDismiss } from "../composables/dismiss";
import PushControl from "./PushControl.vue";
import SaveSearchControl from "./SaveSearchControl.vue";
import SearchOperatorHelp from "./SearchOperatorHelp.vue";
import ThemeMenu from "./ThemeMenu.vue";
import { clockTime, groupCount, listDate, senderName } from "../composables/format";
import { getBackend } from "../api";
import { useDelayedFlag } from "../composables/pending";
import { useAccountsStore } from "../stores/accounts";
import { useComposeStore } from "../stores/compose";
import { loadRecentDigest, trackLastVisit } from "../stores/boot";
import { useMailStore } from "../stores/mail";
import { useSearchesStore } from "../stores/searches";
import { useUiStore } from "../stores/ui";
import type { MessageSummary } from "../api/types";

const ui = useUiStore();
const mail = useMailStore();
const accounts = useAccountsStore();
const compose = useComposeStore();
const searches = useSearchesStore();

/* ---- WP 2.14: the search suggestions (combobox behavior on both the
 *  desktop and the phone input; the two rows never render together, so one
 *  shared state serves both). Order: saved searches, recents, then contact
 *  completions for from:/to:/cc: prefixes (RecipientField's debounced,
 *  seq-guarded pattern). ---- */

interface Suggestion {
  kind: "saved" | "recent" | "contact";
  label: string;
  detail: string;
  insert: string;
}

const suggestOpen = ref(false);
const suggestIndex = ref(-1);
const suggestContacts = ref<Suggestion[]>([]);
/** Which input owns the panel — null when focus is elsewhere. */
const activeField = ref<"desktop" | "phone" | null>(null);

const suggestions = computed<Suggestion[]>(() => {
  const query = mail.searchText.trim();
  if (!query) return [];
  const needle = query.toLowerCase();
  const out: Suggestion[] = [];
  for (const entry of searches.sorted) {
    if (out.length >= 8) break;
    const name = searches.displayName(entry).toLowerCase();
    if (name.includes(needle) || entry.query.toLowerCase().includes(needle)) {
      out.push({ kind: "saved", label: searches.displayName(entry), detail: "saved search", insert: entry.query });
    }
  }
  for (const recent of searches.recentQueries) {
    if (out.length >= 8) break;
    if (recent.toLowerCase().includes(needle) && !out.some((s) => s.insert === recent)) {
      out.push({ kind: "recent", label: recent, detail: "recent", insert: recent });
    }
  }
  for (const contact of suggestContacts.value) {
    if (out.length >= 8) break;
    if (!out.some((s) => s.insert === contact.insert)) out.push(contact);
  }
  return out;
});

/* contact completions — only while the user is typing in a field; external
 * text changes (context menu, saved search run) never fetch */
const OPERATOR_PREFIX = /^(from|to|cc):(.*)$/i;
let suggestTimer: ReturnType<typeof setTimeout> | null = null;
let suggestSeq = 0;

watch(
  () => mail.searchText,
  (text) => {
    if (!activeField.value) {
      suggestOpen.value = false;
      suggestContacts.value = [];
      return;
    }
    const match = text.match(OPERATOR_PREFIX);
    if (!match || match[2]!.trim().length < 2) {
      suggestContacts.value = [];
      return;
    }
    const operator = match[1]!.toLowerCase();
    const rest = match[2]!.trim();
    if (suggestTimer) clearTimeout(suggestTimer);
    const seq = ++suggestSeq;
    suggestTimer = setTimeout(async () => {
      try {
        const result = await getBackend().searchContacts(rest, 0);
        if (seq !== suggestSeq || !activeField.value) return;
        suggestContacts.value = result.contacts.slice(0, 5).map((c) => ({
          kind: "contact" as const,
          label: c.displayName,
          detail: c.email,
          insert: `${operator}:"${c.email}"`,
        }));
        suggestOpen.value = true;
      } catch {
        if (seq === suggestSeq) suggestContacts.value = [];
      }
    }, 300);
  },
);

function onSearchInput(event: Event, field: "desktop" | "phone") {
  activeField.value = field;
  mail.setSearchText((event.target as HTMLInputElement).value);
  suggestOpen.value = ((event.target as HTMLInputElement).value ?? "").trim().length > 0;
  suggestIndex.value = -1;
}

function onFocusSearchField(field: "desktop" | "phone") {
  activeField.value = field;
  if (mail.searchText.trim()) {
    suggestOpen.value = true;
    suggestIndex.value = -1;
  }
}

function onBlurSearchField() {
  // Picks use @mousedown.prevent, so a click lands before the blur closes.
  suggestOpen.value = false;
  activeField.value = null;
  suggestContacts.value = [];
  suggestIndex.value = -1;
}

/** WP 2.14: any pointerdown outside the search field closes the panel —
 *  it unmounts BEFORE the click lands, so it never eats a click meant for
 *  the register underneath (the panel overlays the list's first rows). */
function onDocumentPointerdown(event: PointerEvent) {
  if (!activeField.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('[aria-label="Search mail"], [data-testid="search-suggest"]')) return;
  closeSuggest();
  activeField.value = null;
}

onMounted(() => {
  trackLastVisit();
  document.addEventListener("pointerdown", onDocumentPointerdown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerdown, true);
});

function closeSuggest() {
  suggestOpen.value = false;
  suggestIndex.value = -1;
  suggestContacts.value = [];
}

function pickSuggestion(suggestion: Suggestion) {
  activeField.value = null;
  closeSuggest();
  mail.setSearchText(suggestion.insert);
}

/** Combobox keys — Arrow/Enter walk and pick, Escape closes the panel
 *  first and only then clears the search. */
function onSearchKeydown(event: KeyboardEvent) {
  if (suggestOpen.value && suggestions.value.length > 0) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      suggestIndex.value = Math.min(suggestIndex.value + 1, suggestions.value.length - 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      suggestIndex.value = Math.max(suggestIndex.value - 1, 0);
      return;
    }
    if (event.key === "Enter" && suggestIndex.value >= 0) {
      event.preventDefault();
      pickSuggestion(suggestions.value[suggestIndex.value]!);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSuggest();
      return;
    }
  }
  // Enter COMMITS the search (review fix): the suggest panel closes with
  // the commit instead of floating over the results.
  if (event.key === "Enter") closeSuggest();
  if (event.key === "Escape") clearSearch();
}

/* ---- WP 1.9: the "new since last visit" digest (marginalia popover) ---- */

const digest = ref<{ rows: MessageSummary[]; lastVisit: string | null; capped: boolean }>({
  rows: [],
  lastVisit: null,
  capped: false,
});
/** The digest panel element — v-dismiss owns dismissal (outside pointer,
 *  Escape with focus return, view/scope changes); the summary toggles it
 *  natively. The auto-open below just marks it open. */
const digestMenu = ref<HTMLDetailsElement | null>(null);

const digestHeading = computed(() => {
  const d = digest.value;
  if (!d.lastVisit || d.rows.length === 0) return "";
  const count = `${d.rows.length} new since ${d.capped ? "your last visit (newest 30 days)" : listDate(d.lastVisit)}`;
  return count;
});

onMounted(() => {
  trackLastVisit();
  void loadRecentDigest().then(async (d) => {
    digest.value = d;
    if (d.rows.length > 0) {
      await nextTick();
      // WP 1.9: the marginalia popover announces itself open; from here the
      // summary toggles natively and v-dismiss owns every other close path.
      if (digestMenu.value) digestMenu.value.open = true;
    }
  });
});

function openDigestRow(row: MessageSummary) {
  if (digestMenu.value) digestMenu.value.open = false;
  void mail.select(row.id, row);
}

const searchInput = ref<HTMLInputElement | null>(null);
const today = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" }).format(new Date());

/** Live unread: the locally reconciled rail tally. Read/flag toggles and
 *  folder refreshes land here immediately (applyPatch → refreshUnread), so
 *  the folio never waits on the 60 s poll. The SSE value seeds the baseline
 *  (seedFolio) and drives the late-arrival stamp — it never overrides the
 *  rail. With hidden accounts this is the honest number anyway: the rail
 *  counts visible accounts only. */
const folioUnread = computed(() => accounts.registerUnread);

/* The pending vocabulary: until the accounts walk lands, the folio shows a
 * skeleton chip instead of a lying "0" (delayed — a fast sidecar never
 * flickers it; composables/pending.ts). */
const folioPending = useDelayedFlag(() => accounts.loading && accounts.accounts.length === 0);

/** The folio flip: the last SSE arrival shows as a stamped correction for a while. */
const lateEntryVisible = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => mail.lastMailEventAt,
  (at) => {
    if (!at) return;
    lateEntryVisible.value = true;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      lateEntryVisible.value = false;
    }, 12_000);
  },
);

const lateDelta = computed(() => {
  const event = mail.lastMailEvent;
  if (!event) return 0;
  return Math.max(0, event.unread - event.previous);
});

function clearSearch() {
  mail.setSearchText("");
  searchInput.value?.focus();
}

/** Review #15: the phone overflow's Full-text row — toggles the mode and
 *  closes the little menu (the trigger element closes its own dropdown). */
function toggleBodySearchFromMenu(event: Event) {
  mail.toggleBodySearch();
  (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
}

/* Stage 3: the posture chip grows a third state — with the draft tier live
 * (and its controls shown) this view drafts, files and flags. WP 7.1: a
 * fourth state when the sendMail probe passed. */
const posture = computed<{ label: string; icon: IconName; hint: string }>(() => {
  if (compose.canSend) {
    return { label: "send enabled", icon: "forward", hint: "The add-on lists sendMail — the composer can send directly. Organize and drafts remain available." };
  }
  if (mail.actionsVisible && compose.entryVisible) {
    return { label: "drafts enabled", icon: "compose", hint: "Drafts: compose, reply, reply-all and forward save drafts. Sending stays in Thunderbird." };
  }
  if (mail.actionsVisible) {
    return { label: "organize enabled", icon: "folder-in", hint: "Organize: mark read/unread, flag, move to folder, create folder. Send and drafts stay in Thunderbird." };
  }
  return { label: "read-only view", icon: "book", hint: "File, flag and send live in Thunderbird." };
});
</script>

<template>
  <header
    class="relative z-20 border-b border-base-300 bg-base-200"
    role="banner"
  >
    <nav class="navbar h-14 min-h-14 gap-3 px-3 md:px-4">
      <!-- masthead: the 2px accent rule IS the identity (the wordmark is
           retired — owner decision). On phones the rule rides beside the
           rail-drawer toggle; on desktop the rail is always in view, so
           the rule stands alone. -->
      <button
        class="flex items-center gap-2 rounded-sm pr-1 lg:hidden"
        :aria-label="ui.railDrawerOpen ? 'Close folders' : 'Open folders'"
        @click="ui.toggleRailDrawer()"
      >
        <IconGlyph :name="ui.railDrawerOpen ? 'close' : 'menu'" :size="18" class="flex-none text-base-content/70" />
        <!-- the rule paints inside a sized wrapper: .masthead-rule itself is
             display:block width:100% (unlayered — it beats utilities), so
             the wrapper owns the width -->
        <span class="w-6 flex-none" aria-hidden="true">
          <span class="masthead-rule" />
        </span>
      </button>
      <span class="hidden w-7 flex-none lg:inline-block" aria-hidden="true">
        <span class="masthead-rule" />
      </span>

      <span
        class="badge badge-ghost badge-sm agate hidden gap-1 !font-normal md:inline-flex"
        :title="posture.hint"
      >
        <IconGlyph :name="posture.icon" :size="12" />
        {{ posture.label }}
      </span>

      <!-- Stage 3: the drafts composer entry (hidden when the backend or
           the courtesy switch says no) -->
      <button
        v-if="compose.entryVisible"
        type="button"
        class="btn btn-primary btn-sm h-8 gap-1.5 px-2.5 md:px-3"
        title="New message — saves as a draft (C)"
        @click="compose.openNew()"
      >
        <IconGlyph name="compose" :size="14" />
        <span class="hidden md:inline">Compose</span>
        <span class="md:hidden">New</span>
      </button>

      <!-- search: operators pass through to the sidecar; own row on phones -->
      <div class="hidden min-w-[110px] flex-1 md:block md:max-w-[460px]">
        <div class="relative flex w-full items-center">
          <label class="input input-sm h-8 min-w-0 flex-1 items-center gap-0 pl-2 pr-1">
            <IconGlyph
              name="search"
              :size="15"
              class="pointer-events-none text-base-content/55"
            />
            <input
              id="talaria-search"
              ref="searchInput"
              type="search"
              class="grow bg-transparent px-2 text-[13px]"
              placeholder="Search — from:, subject:, participant:@domain…"
              aria-label="Search mail"
              role="combobox"
              aria-autocomplete="list"
              :aria-expanded="activeField === 'desktop' && suggestOpen && suggestions.length > 0"
              :value="mail.searchText"
              @input="onSearchInput($event, 'desktop')"
              @focus="onFocusSearchField('desktop')"
              @blur="onBlurSearchField"
              @keydown="onSearchKeydown"
            />
            <button
              v-if="mail.searchText"
              class="btn btn-ghost btn-xs btn-circle"
              aria-label="Clear search"
              @click="clearSearch"
            >
              <IconGlyph name="close" :size="13" />
            </button>
          </label>
          <!-- WP 2.14: the suggestion panel (combobox listbox) -->
          <div
            v-if="activeField === 'desktop' && suggestOpen && suggestions.length > 0"
            class="absolute left-0 right-14 top-9 z-30 overflow-hidden rounded-field border border-base-300 bg-base-100 py-1 shadow-[0_8px_28px_var(--sheet-shadow)]"
            role="listbox"
            aria-label="Search suggestions"
            data-testid="search-suggest"
          >
            <button
              v-for="(suggestion, index) in suggestions"
              :key="suggestion.kind + suggestion.insert"
              type="button"
              role="option"
              :aria-selected="index === suggestIndex"
              class="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
              :class="index === suggestIndex ? 'bg-base-300/60' : ''"
              @mousedown.prevent="pickSuggestion(suggestion)"
              @mousemove="suggestIndex = index"
            >
              <IconGlyph
                :name="suggestion.kind === 'contact' ? 'people' : suggestion.kind === 'saved' ? 'bookmark' : 'search'"
                :size="12"
                class="flex-none text-base-content/55"
              />
              <span class="min-w-0 flex-1 truncate">{{ suggestion.label }}</span>
              <span class="agate max-w-[16ch] flex-none truncate text-base-content/65">{{ suggestion.detail }}</span>
            </button>
          </div>
          <button
            type="button"
            class="btn btn-sm ml-1 h-7 flex-none px-2 agate"
            :class="mail.bodySearch ? 'bg-primary/10 !text-current font-medium' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.bodySearch"
            :disabled="!mail.searchText"
            title="Full text — searches bodies via the index; slower. Needs a search term."
            @click="mail.toggleBodySearch()"
          >
            Full text
          </button>
          <SaveSearchControl />
          <SearchOperatorHelp />
        </div>
      </div>

      <!-- folio: date, live unread tally, late-entries stamp. The stamp
           stays above md — on phones the arrival toast carries the news
           and the bar must never clip the theme control. -->
      <div class="ml-auto flex min-w-0 flex-none items-center gap-2">
        <span class="agate hidden xl:inline">{{ today }}</span>
        <!-- WP 1.9: the "new since last visit" marginalia popover -->
        <details v-if="digest.rows.length > 0" ref="digestMenu" v-dismiss class="dropdown dropdown-end">
          <summary
            class="badge badge-soft badge-primary agate cursor-pointer list-none gap-1 !font-semibold"
            :aria-label="`${digest.rows.length} messages arrived since your last visit`"
          >
            <IconGlyph name="bell" :size="12" />
            {{ digest.rows.length }} new
          </summary>
          <div class="dropdown-content z-40 mt-2 w-80 rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]" role="menu" aria-label="New since last visit">
            <p class="agate px-2 pb-1 pt-0.5 font-semibold">{{ digestHeading }}</p>
            <button
              v-for="row in digest.rows.slice(0, 8)"
              :key="row.id"
              type="button"
              class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-base-300/60"
              @click.prevent="openDigestRow(row)"
            >
              <span v-if="!row.read" class="unread-dot flex-none" aria-hidden="true" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[12.5px]">{{ row.subject }}</span>
                <span class="agate block truncate">{{ senderName(row.author) }} · {{ clockTime(row.date) }}</span>
              </span>
            </button>
            <p v-if="digest.rows.length > 8" class="agate px-2 pb-1 pt-1 text-base-content/65">
              and {{ digest.rows.length - 8 }} more — newest first in the register.
            </p>
          </div>
        </details>
        <!-- folio pending: the tally chip's own shape while the accounts
             walk runs — never a false "0" -->
        <span
          v-if="folioPending"
          class="skeleton h-[26px] w-16 rounded-field"
          aria-hidden="true"
          data-testid="folio-pending"
        />
        <span
          v-else-if="accounts.accounts.length > 0"
          class="flex items-center gap-1.5 rounded-field border border-base-300 bg-base-100 px-2 py-1"
          title="Unread across all accounts (Trash and Junk excluded)"
        >
          <span class="unread-dot" aria-hidden="true" />
          <span class="tabular text-[12px] font-semibold">{{ groupCount(folioUnread) }}</span>
          <!-- round 2 finding 6b: the bare number carried no context — the
               word rides along from md up; the phone keeps the compact chip -->
          <span class="agate hidden md:inline">unread</span>
          <span class="sr-only">unread messages</span>
        </span>
        <span
          v-if="lateEntryVisible && lateDelta > 0"
          :key="mail.lastMailEventAt"
          class="badge badge-soft badge-primary agate flip-step hidden gap-1 !font-semibold md:inline-flex"
          aria-live="polite"
        >
          <IconGlyph name="mail" :size="12" />
          +{{ lateDelta }} · {{ clockTime(mail.lastMailEvent!.ts) }}
        </span>
        <PushControl />
        <ThemeMenu />
        <button
          type="button"
          class="btn btn-ghost btn-square btn-sm h-7 w-7 flex-none"
          :class="ui.activeView === 'settings' ? 'bg-base-300 text-base-content' : ''"
          :aria-current="ui.activeView === 'settings' ? 'page' : undefined"
          aria-label="Settings"
          title="Settings"
          @click="ui.openView('settings')"
        >
          <IconGlyph name="gear" :size="14" />
        </button>
      </div>
    </nav>

    <!-- phone: full-width search row -->
    <div class="relative border-t border-base-300 px-3 py-2 md:hidden">
      <div class="relative flex w-full items-center">
        <label class="input input-sm h-9 min-w-0 flex-1 items-center gap-0 pl-2 pr-1">
          <IconGlyph
            name="search"
            :size="15"
            class="pointer-events-none text-base-content/55"
          />
          <input
            id="talaria-search-phone"
            type="search"
            class="grow bg-transparent px-2 text-[13px]"
            placeholder="Search — from:, subject:, participant:@domain…"
            aria-label="Search mail"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="activeField === 'phone' && suggestOpen && suggestions.length > 0"
            :value="mail.searchText"
            @input="onSearchInput($event, 'phone')"
            @focus="onFocusSearchField('phone')"
            @blur="onBlurSearchField"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="mail.searchText"
            class="btn btn-ghost btn-xs btn-circle"
            aria-label="Clear search"
            @click="clearSearch"
          >
            <IconGlyph name="close" :size="13" />
          </button>
        </label>
        <!-- WP 2.14: the suggestion panel (phone row) -->
        <div
          v-if="activeField === 'phone' && suggestOpen && suggestions.length > 0"
          class="absolute left-0 right-12 top-11 z-30 overflow-hidden rounded-field border border-base-300 bg-base-100 py-1 shadow-[0_8px_28px_var(--sheet-shadow)]"
          role="listbox"
          aria-label="Search suggestions"
          data-testid="search-suggest"
        >
          <button
            v-for="(suggestion, index) in suggestions"
            :key="suggestion.kind + suggestion.insert"
            type="button"
            role="option"
            :aria-selected="index === suggestIndex"
            class="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
            :class="index === suggestIndex ? 'bg-base-300/60' : ''"
            @mousedown.prevent="pickSuggestion(suggestion)"
            @mousemove="suggestIndex = index"
          >
            <IconGlyph
              :name="suggestion.kind === 'contact' ? 'people' : suggestion.kind === 'saved' ? 'bookmark' : 'search'"
              :size="12"
              class="flex-none text-base-content/55"
            />
            <span class="min-w-0 flex-1 truncate">{{ suggestion.label }}</span>
            <span class="agate max-w-[16ch] flex-none truncate text-base-content/65">{{ suggestion.detail }}</span>
          </button>
        </div>
        <button
          type="button"
          class="btn btn-sm ml-1 hidden h-8 flex-none px-2 agate md:inline-flex"
          :class="mail.bodySearch ? 'bg-primary/10 !text-current font-medium' : 'btn-ghost text-base-content/70'"
          :aria-pressed="mail.bodySearch"
          :disabled="!mail.searchText"
          title="Full text — searches bodies via the index; slower. Needs a search term."
          @click="mail.toggleBodySearch()"
        >
          Full text
        </button>
        <SaveSearchControl />
        <SearchOperatorHelp />
        <!-- review #15: the phone search row keeps its width — Full text
             (a text button that squeezed the query mid-token) lives in
             this overflow, reachable whenever a term is typed -->
        <details v-if="mail.searchText" v-dismiss class="dropdown dropdown-end flex-none md:hidden">
          <summary
            class="btn btn-ghost btn-sm btn-circle m-0.5 list-none [&::-webkit-details-marker]:hidden"
            aria-label="More search options"
            title="More search options"
          >
            <IconGlyph name="menu" :size="14" />
          </summary>
          <div class="dropdown-content z-30 mt-1 w-56 rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]" role="menu" aria-label="Search options">
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
              :class="mail.bodySearch ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
              role="menuitemcheckbox"
              :aria-checked="mail.bodySearch"
              title="Full text — searches bodies via the index; slower"
              @click.prevent="toggleBodySearchFromMenu"
            >
              <IconGlyph name="search" :size="13" />
              Full text (bodies)
            </button>
          </div>
        </details>
      </div>
    </div>
  </header>
</template>
