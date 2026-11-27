<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useVirtualizer } from "@tanstack/vue-virtual";
import { computed, nextTick, ref, watch } from "vue";
import IconGlyph from "./IconGlyph.vue";
import MessageRow from "./MessageRow.vue";
import MoveMenu from "./MoveMenu.vue";
import RowContextMenu from "./RowContextMenu.vue";
import TagPicker from "./TagPicker.vue";
import { groupCount } from "../composables/format";
import { filterPage, quickFilterActive, type QuickFilterState } from "../composables/quickFilter";
import { groupedRegisterRows, type RegisterRow } from "../composables/registerRows";
import { useDelayedFlag } from "../composables/pending";
import type { DateRange, GroupRow, MessageSummary } from "../api/types";
import { getBackend } from "../api";
import { useAccountsStore } from "../stores/accounts";
import { useCapabilitiesStore } from "../stores/capabilities";
import { useComposeStore } from "../stores/compose";
import { useMailStore } from "../stores/mail";
import { useSettingsStore } from "../stores/settings";
import { useToastStore } from "../stores/toast";
import { useUiStore } from "../stores/ui";

const mail = useMailStore();
const ui = useUiStore();
const settings = useSettingsStore();
const accounts = useAccountsStore();
const compose = useComposeStore();

/* ---- the pending vocabulary (composables/pending.ts): both states only
 * PAINT once their wait has lasted 300 ms — the mock answers instantly,
 * a slow sidecar or IMAP walk earns the line. ---- */

/** Any register refresh (boot, scope switch, filter change): the pending
 *  line rides the head bar in the tally's slot; with nothing to show yet,
 *  the skeleton below mirrors the row rhythm. */
const listPending = useDelayedFlag(() => mail.listLoading);
/** The loadMore footer line, distinct from the "Load more" affordance. */
const appendingPending = useDelayedFlag(() => mail.listAppending);

/** The footer's honest noun: group rows are counts, not entries. */
const footNoun = computed(() =>
  mail.listMode === "entries" ? "entries" : mail.listMode === "senders" ? "senders" : "conversations",
);

const scrollRef = ref<HTMLElement | null>(null);

/* ---- WP 2.4: the quick filter — local pane state, a view over the LOADED
 *  page, never a server query. SSE refreshes re-apply it (computed). ---- */

const quickFilter = ref<QuickFilterState>({ text: "", withAttachments: false });
const quickFilterInput = ref<HTMLInputElement | null>(null);
const quickFilterOn = computed(() => quickFilterActive(quickFilter.value));
/** The narrowed page's row count (message rows only — dividers are chrome). */
const filteredCount = computed(() => rows.value.filter((row) => row.kind === "message").length);

function onQuickFilterInput(event: Event) {
  quickFilter.value = { ...quickFilter.value, text: (event.target as HTMLInputElement).value };
}
function toggleQuickAttachments() {
  quickFilter.value = { ...quickFilter.value, withAttachments: !quickFilter.value.withAttachments };
}
function clearQuickFilter() {
  quickFilter.value = { text: "", withAttachments: false };
  quickFilterInput.value?.focus();
}

/** WP 2.3/2.4 pipeline: messages → filterPage → groupedRegisterRows →
 *  virtualizer. Group modes keep their flat group rows (dividers and the
 *  filter are entries-mode surfaces — a group is not a message). */
const rows = computed<Array<RegisterRow | { kind: "group"; group: GroupRow }>>(() => {
  if (mail.listMode !== "entries") {
    return mail.groupRows.map((group) => ({ kind: "group" as const, group }));
  }
  return groupedRegisterRows(filterPage(mail.messages, quickFilter.value));
});

/** WP 2.3: mail.messages index → row index (the scrollToIndex map). */
function rowIndexOfMessage(index: number): number {
  return rows.value.findIndex((row) => row.kind === "message" && row.index === index);
}

/** Typed row accessors — the template's three branches each bind their own
 *  row kind without cross-branch narrowing. */
function dividerAt(index: number): (RegisterRow & { kind: "divider" }) | undefined {
  const row = rows.value[index];
  return row?.kind === "divider" ? row : undefined;
}
/** The message summary behind a row index (entries mode). */
function entryOf(index: number): MessageSummary | undefined {
  const row = rows.value[index];
  return row?.kind === "message" ? row.summary : undefined;
}
function groupAt(index: number): GroupRow | undefined {
  const row = rows.value[index];
  return row?.kind === "group" ? row.group : undefined;
}

const virtualizer = useVirtualizer(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scrollRef.value,
    estimateSize: (index: number) => {
      if (rows.value[index]?.kind === "divider") return 26; // WP 2.3: agate divider
      return settings.density === "compact" ? 46 : 66;
    },
    overscan: 10,
    getItemKey: (index: number) => {
      const row = rows.value[index];
      if (!row) return `idx-${index}`;
      // WP 2.3: kind-prefixed keys — a bare message id would collide with
      // a divider key and break measureElement reuse.
      if (row.kind === "divider") return `d:${row.key}`;
      if (row.kind === "message") return `m:${row.summary.id}`;
      return `group:${row.group.kind}:${row.group.label}`;
    },
  })),
);

const virtualItems = computed(() => virtualizer.value.getVirtualItems());
const totalHeight = computed(() => virtualizer.value.getTotalSize());

watch(
  () => mail.selectedIndex,
  (index) => {
    if (index < 0) return;
    const rowIndex = rowIndexOfMessage(index);
    if (rowIndex < 0) return;
    const items = virtualizer.value.getVirtualItems();
    if (items.length === 0) return;
    const first = items[0]!.index;
    const last = items[items.length - 1]!.index;
    if (rowIndex < first + 1 || rowIndex > last - 1) {
      virtualizer.value.scrollToIndex(rowIndex, { align: "auto" });
    }
  },
);

function onScroll() {
  const el = scrollRef.value;
  if (!el) return;
  // WP 2.11: reaching (or staying at) the top presents the arrivals —
  // the register is consulted, never moved.
  if (mail.pendingNewIds.length > 0 && el.scrollTop < 64) mail.clearPendingArrivals();
  if (!mail.hasMore || mail.listAppending || mail.listLoading) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 480) {
    void mail.loadMore();
  }
}

/* ---- WP 2.11: the in-list arrival banner + scroll-safe refresh ---- */

/** Show the waiting entries: the list is already refreshed — jump to it. */
function showArrivals() {
  mail.clearPendingArrivals();
  scrollRef.value?.scrollTo({ top: 0 });
  virtualizer.value.scrollToIndex(0, { align: "start" });
}

// When a refresh swaps the page under a user scrolled well past the top,
// the viewport stays where it was (the arrivals wait behind the banner).
// At the top, arrivals render immediately — no banner, no waiting.
watch(
  () => mail.messages,
  async () => {
    const el = scrollRef.value;
    if (!el) return;
    const saved = el.scrollTop;
    if (saved <= el.clientHeight) {
      if (mail.pendingNewIds.length > 0) mail.clearPendingArrivals();
      return;
    }
    if (!mail.selectedId) return;
    await nextTick();
    if (scrollRef.value && scrollRef.value.scrollHeight >= saved) {
      scrollRef.value.scrollTop = saved;
    }
  },
);

function openRow(id: string) {
  void mail.select(id);
  // A Drafts-folder row re-opens in the composer (draftId update path) —
  // reading material and writing material are the same sheet there.
  const summary = mail.messages.find((m) => m.id === id);
  if (summary && compose.entryVisible && mail.selectedIsDraft && mail.selectedId === id) {
    void compose.openDraft(id);
    return;
  }
  if (ui.isPhone) ui.openReader();
}

function retry() {
  void mail.refresh();
}

/* ---- WP 2.5: the row context menu (host) ---- */

const contextTarget = ref<{ summary: MessageSummary; x: number; y: number; phone: boolean } | null>(null);

function openContextMenu(summary: MessageSummary, payload: { x: number; y: number; phone: boolean }) {
  contextTarget.value = { summary, ...payload };
}
function closeContextMenu() {
  contextTarget.value = null;
}

/* ---- WP 1.2 / 1.4 / 1.5 head-bar controls ---- */

const listModes = [
  { value: "entries", label: "Entries", hint: "One row per message" },
  { value: "senders", label: "Senders", hint: "One row per sender" },
  { value: "conversations", label: "Conversations", hint: "One row per conversation" },
] as const;

const modeMenu = ref<HTMLDetailsElement | null>(null);

function chooseMode(mode: (typeof listModes)[number]["value"]) {
  mail.setListMode(mode);
  modeMenu.value?.removeAttribute("open");
}

/** WP 1.7: batch controls stay out of the Discarded scopes, and group rows
 *  are not messages — Select only exists in entries mode on normal scopes. */
const selectAllowed = computed(
  () => mail.actionsVisible && mail.listMode === "entries" && !accounts.scopeIsDiscarded,
);

/** WP 3.1: Sync-now rides the refreshFolder seam. */
const canSync = computed(() => typeof getBackend().refreshFolder === "function");
/** WP 4.2: Run-filters rides the runFilters seam. */
const canRunFilters = computed(() => typeof getBackend().runFilters === "function");

/* ---- WP 7.3: Empty Trash/Junk — the one confirm dialog ---- */

const canEmptySeam = computed(() => typeof getBackend().emptyFolder === "function");
const capabilities = useCapabilitiesStore();
void capabilities.ensureProbed();

const emptyTarget = computed<"trash" | "junk" | null>(() => {
  if (!accounts.scopeIsDiscarded || !accounts.scopeFolder) return null;
  const folder = accounts.folderByPath(accounts.scopeFolder);
  if (!folder || (folder.kind !== "trash" && folder.kind !== "junk")) return null;
  // Probe-gated per kind: emptyTrash / emptyJunk are gate tools — the
  // affordance exists only where the tools/list probe lists the tool.
  const tool = folder.kind === "trash" ? "emptyTrash" : "emptyJunk";
  return capabilities.hasTool(tool) ? folder.kind : null;
});

const emptyDialogOpen = ref(false);
const emptyCount = ref<number | null>(null);
const emptyBusy = ref(false);

/** The dialog's count comes from a FRESH countOnly call — never a stale
 *  tally (an irreversible action deserves a current number). */
async function openEmptyDialog() {
  if (!accounts.scopeFolder || !emptyTarget.value) return;
  emptyDialogOpen.value = true;
  emptyCount.value = null;
  try {
    const counted = await getBackend().countMessages?.(
      mail.buildArgs({ maxResults: 1, offset: 0 }),
    );
    emptyCount.value = counted?.count ?? null;
  } catch {
    emptyCount.value = null;
  }
}

async function confirmEmpty() {
  const backend = getBackend();
  const path = accounts.scopeFolder;
  if (!path || !canEmptySeam.value || emptyBusy.value) return;
  emptyBusy.value = true;
  try {
    await backend.emptyFolder!(path);
    useToastStore().ok(`Emptied ${mail.scopeLabel}`);
    emptyDialogOpen.value = false;
    void mail.refresh();
    void accounts.refreshUnread();
  } catch (cause) {
    useToastStore().err(cause instanceof Error ? cause.message : "The folder could not be emptied.");
  } finally {
    emptyBusy.value = false;
  }
}

function cancelEmpty() {
  emptyDialogOpen.value = false;
  emptyCount.value = null;
}

/* ---- WP 4.5: apply to every match of the current query ---- */

const matchAllAllowed = computed(
  () => mail.canOrganize && mail.listMode === "entries" && !accounts.scopeIsDiscarded,
);

const matchAllLabel = computed(() => {
  if (mail.matchAllBusy) return mail.matchAllProgress || "Filing…";
  const count = mail.matchCount;
  return count !== null ? `Match all (${groupCount(count)})` : "Match all";
});

/** WP 4.5's contract at phone widths (review fix: the control used to go
 *  icon-only below md — a bare ✓ naming neither scope nor count): the
 *  compact label keeps the count, agate-quiet. */
const matchAllLabelCompact = computed(() => {
  if (mail.matchAllBusy) return "…";
  const count = mail.matchCount;
  return count !== null ? `All ${groupCount(count)}` : "All";
});

function matchAllRead() {
  void mail.applyToAllMatching({ read: true });
}

/** The count trails the query, debounced — the register's own number stays
 *  the authoritative page figure. */
let countTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [mail.searchText, mail.unreadOnly, mail.flaggedOnly, mail.tagFilter, mail.attachmentType, mail.dateRange, accounts.scopeFolder],
  () => {
    if (countTimer) clearTimeout(countTimer);
    countTimer = setTimeout(() => void mail.refreshMatchCount(), 300);
  },
  { immediate: true },
);

// A scope switch into Trash/Junk (or a group mode) must not leave a stale
// selection bar behind.
watch(selectAllowed, (allowed) => {
  if (!allowed && mail.selectMode) mail.exitSelectMode();
});

/* ---- WP 1.3: the date-range presets ---- */

interface RangePreset {
  value: Exclude<DateRange, { start: string; end: string }> | "custom";
  label: string;
  hint: string;
}

const rangePresets: RangePreset[] = [
  { value: "default", label: "Recent", hint: "The last 14 days — the default page" },
  { value: "today", label: "Today", hint: "Filed today" },
  { value: "7d", label: "7 days", hint: "The last seven days" },
  { value: "30d", label: "30 days", hint: "The last thirty days" },
  { value: "month", label: "This month", hint: "Since the 1st of the month" },
  { value: "all", label: "All time", hint: "Whole register — slower, may be partial" },
];

const customStart = ref("");
const customEnd = ref("");
const rangeMenu = ref<HTMLDetailsElement | null>(null);

const activeRangeLabel = computed(() => {
  if (mail.dateRange === "default") return "Recent";
  if (mail.dateRange === "all") return "All time";
  if (typeof mail.dateRange === "string") {
    return rangePresets.find((p) => p.value === mail.dateRange)?.label ?? "Range";
  }
  return "Custom";
});

function applyCustomRange() {
  if (!customStart.value && !customEnd.value) return;
  mail.setDateRange({ start: customStart.value, end: customEnd.value });
  rangeMenu.value?.removeAttribute("open");
}

function setRange(preset: RangePreset) {
  if (preset.value === "custom") return; // the custom inputs live below
  mail.setDateRange(preset.value);
  rangeMenu.value?.removeAttribute("open");
}

/* ---- W1 organize: batch selection ---- */

const checkedRows = computed(() => mail.messages.filter((m) => mail.checkedIds.includes(m.id)));
const allCheckedRead = computed(
  () => checkedRows.value.length > 0 && checkedRows.value.every((m) => m.read),
);
const allCheckedFlagged = computed(
  () => checkedRows.value.length > 0 && checkedRows.value.every((m) => m.flagged),
);

function batchRead() {
  void mail.setRead(mail.checkedItems, !allCheckedRead.value);
}
function batchFlag() {
  void mail.setFlagged(mail.checkedItems, !allCheckedFlagged.value);
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-base-200" aria-label="Message list">
    <!-- page head: scope, tally, filters — or the batch bar in select mode.
         Wraps when the pane runs narrow so no control (Done!) ever leaves
         the pane — leaving selection mode must work on a phone. -->
    <div class="flex min-h-10 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-base-300 px-3 py-1">
      <h2 class="min-w-0 truncate text-[13px] font-semibold">{{ mail.scopeLabel }}</h2>
      <!-- WP 2.4: while the quick filter narrows, the tally says what it
           counts — the loaded page only, never the server's total. -->
      <!-- the pending line rides the tally's slot while a refresh walks
           (boot, scope switch, filter change) — the stale page stays
           visible below; nothing renders inside the 300 ms window -->
      <span
        v-if="listPending"
        class="pending-line flex-none"
        role="status"
        data-testid="register-pending"
      >
        Consulting the register…
      </span>
      <span
        v-if="!mail.listLoading && quickFilterOn"
        class="agate flex-none"
        role="status"
        :title="quickFilter.withAttachments ? 'Loaded page only — entries with unknown attachment state drop out of the paperclip filter.' : 'Filters the loaded page only — use the search field for the whole register.'"
      >
        {{ groupCount(filteredCount) }} of {{ groupCount(mail.messages.length) }} shown — filters the loaded page only
      </span>
      <span v-else-if="!mail.listLoading" class="agate flex-none">{{ groupCount(mail.totalMatches) }}</span>
      <!-- Stage 2: the implicit scope a typed query is filed under -->
      <span
        v-if="mail.typedScopeLabel"
        class="badge badge-ghost badge-sm agate max-w-[14ch] flex-none gap-1 truncate !font-normal"
        :title="`Search filed under ${mail.typedScopeLabel} (Settings → Search → Search scope)`"
      >
        <IconGlyph name="folder" :size="11" />
        <span class="truncate">{{ mail.typedScopeLabel }}</span>
      </span>
      <div class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
        <!-- batch bar (selection mode) -->
        <template v-if="mail.selectMode && selectAllowed">
          <span class="agate flex-none px-1" aria-live="polite">
            {{ mail.checkedCount }} selected
          </span>
          <MoveMenu :items="mail.checkedItems" :disabled="mail.checkedCount === 0" label="Move to" />
          <!-- WP 4.1: batch tag editing, mirroring Move -->
          <TagPicker :items="mail.checkedItems" :disabled="mail.checkedCount === 0 || mail.writeBusy" />
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="allCheckedRead ? 'btn-ghost text-base-content/70' : 'btn-primary'"
            :disabled="mail.checkedCount === 0 || mail.writeBusy"
            :aria-label="allCheckedRead ? 'Mark selected unread' : 'Mark selected read'"
            :title="allCheckedRead ? 'Mark selected unread' : 'Mark selected read'"
            @click="batchRead"
          >
            <IconGlyph :name="allCheckedRead ? 'mail' : 'mail-open'" :size="12" />
          </button>
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="allCheckedFlagged ? 'btn-warning' : 'btn-ghost text-base-content/70'"
            :disabled="mail.checkedCount === 0 || mail.writeBusy"
            :aria-label="allCheckedFlagged ? 'Unflag selected' : 'Flag selected'"
            :title="allCheckedFlagged ? 'Unflag selected' : 'Flag selected'"
            @click="batchFlag"
          >
            <IconGlyph name="flag" :size="12" />
          </button>
          <!-- WP 7.2: batch delete to Trash (undo from the slip;
               item 5: icon-only, error tint) -->
          <button
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-base-content/70 hover:text-error"
            :disabled="mail.checkedCount === 0 || mail.writeBusy"
            aria-label="Delete selected — moves to Trash"
            title="Delete selected — moves to Trash"
            @click="mail.deleteItems(mail.checkedItems)"
          >
            <IconGlyph name="trash" :size="12" />
          </button>
          <button
            class="btn btn-ghost btn-sm h-7 px-2.5 text-base-content/70"
            aria-label="Leave selection mode"
            title="Done"
            @click="mail.exitSelectMode()"
          >
            Done
          </button>
        </template>

        <!-- filters + selection entry -->
        <template v-else>
          <!-- WP 2.4: the quick filter — narrows the LOADED page (local
               state; the search field stays the register-wide query) -->
          <input
            v-if="mail.listMode === 'entries'"
            ref="quickFilterInput"
            :value="quickFilter.text"
            type="text"
            class="input input-ghost input-xs h-7 w-[9.5rem] min-h-7 border border-base-300 px-2 text-[12px]"
            placeholder="Filter this page…"
            aria-label="Filter the loaded entries"
            data-testid="quick-filter"
            @input="onQuickFilterInput"
            @keydown.escape.prevent="clearQuickFilter"
          />
          <button
            v-if="mail.listMode === 'entries'"
            type="button"
            class="btn btn-sm h-7 gap-1 px-2"
            :class="quickFilter.withAttachments ? 'btn-primary' : 'btn-ghost text-base-content/70'"
            :aria-pressed="quickFilter.withAttachments"
            title="Only entries the backend marked as having attachments — unknown states drop out. Loaded page only."
            aria-label="Filter: has attachments"
            data-testid="quick-filter-clip"
            @click="toggleQuickAttachments"
          >
            <IconGlyph name="paperclip" :size="12" />
          </button>
          <details
            ref="rangeMenu"
            class="dropdown dropdown-end"
          >
            <summary
              class="btn btn-sm h-7 gap-1 px-2 agate"
              :class="mail.dateRange !== 'default' ? 'btn-primary !text-current' : 'btn-ghost text-base-content/70'"
              :aria-label="`Date range: ${activeRangeLabel}`"
              title="Date range of the register page"
            >
              <IconGlyph name="calendar" :size="12" />
              {{ activeRangeLabel }}
            </summary>
            <div class="dropdown-content z-30 mt-1 w-60 rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]" role="menu" aria-label="Date range">
              <button
                v-for="preset in rangePresets"
                :key="preset.value"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="mail.dateRange === preset.value ? 'font-semibold text-primary' : 'text-base-content/70'"
                role="menuitem"
                @click.prevent="setRange(preset)"
              >
                <span class="flex-1">{{ preset.label }}</span>
                <span class="agate max-w-[18ch] text-right">{{ preset.hint }}</span>
              </button>
              <div class="mt-1 border-t border-base-300 px-2 pb-1 pt-1.5">
                <p class="agate mb-1 font-semibold">Custom</p>
                <div class="flex items-center gap-1">
                  <input
                    v-model="customStart"
                    type="date"
                    class="input input-ghost input-xs h-7 min-h-7 w-full border border-base-300 px-1 text-[12px]"
                    aria-label="Custom range start"
                  />
                  <span class="agate flex-none">–</span>
                  <input
                    v-model="customEnd"
                    type="date"
                    class="input input-ghost input-xs h-7 min-h-7 w-full border border-base-300 px-1 text-[12px]"
                    aria-label="Custom range end"
                  />
                </div>
                <button
                  type="button"
                  class="btn btn-outline btn-xs mt-1.5 w-full"
                  :disabled="!customStart && !customEnd"
                  @click.prevent="applyCustomRange"
                >
                  Apply range
                </button>
              </div>
            </div>
          </details>
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="mail.unreadOnly ? 'btn-primary' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.unreadOnly"
            aria-label="Only unread entries"
            title="Only unread entries"
            @click="mail.toggleUnreadFilter()"
          >
            <IconGlyph name="mail-open" :size="13" />
          </button>
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="mail.flaggedOnly ? 'btn-warning' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.flaggedOnly"
            aria-label="Only flagged entries"
            title="Only flagged entries"
            @click="mail.toggleFlaggedFilter()"
          >
            <IconGlyph name="flag" :size="12" />
          </button>
          <!-- WP 1.2: attachment chips (mutually exclusive with each other
               and with body search — the addon refuses the pair).
               Item 5: icon-only; the glyph names the attachment kind. -->
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="mail.attachmentType === 'pdf' ? 'btn-primary' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.attachmentType === 'pdf'"
            aria-label="Messages with a PDF attachment"
            title="Messages with a PDF attachment — scans the last 500 attachments"
            @click="mail.toggleAttachmentType('pdf')"
          >
            <IconGlyph name="file-text" :size="13" />
          </button>
          <button
            class="btn btn-sm h-7 gap-1 px-2"
            :class="mail.attachmentType === 'image' ? 'btn-primary' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.attachmentType === 'image'"
            aria-label="Messages with an image attachment"
            title="Messages with an image attachment — scans the last 500 attachments"
            @click="mail.toggleAttachmentType('image')"
          >
            <IconGlyph name="image" :size="13" />
          </button>
          <!-- WP 1.4: known tags as badge-dash chips (reader's tag look) -->
          <button
            v-for="tag in mail.knownTags"
            :key="tag"
            class="badge badge-dash badge-sm h-7 cursor-pointer px-2 agate"
            :class="mail.tagFilter === tag ? 'badge-primary !text-current' : 'text-base-content/60'"
            :aria-pressed="mail.tagFilter === tag"
            :title="`Only entries tagged ${tag}`"
            @click="mail.toggleTagFilter(tag)"
          >
            {{ tag }}
          </button>
          <!-- WP 1.5: list mode (item 5: icon-only — the picker names the
               modes; the active mode rides the title/aria state) -->
          <details ref="modeMenu" class="dropdown dropdown-end">
            <summary
              class="btn btn-sm h-7 gap-1 px-2"
              :class="mail.listMode === 'entries' ? 'btn-ghost text-base-content/70' : 'btn-primary !text-current'"
              :aria-label="`List mode: ${listModes.find((m) => m.value === mail.listMode)?.label}`"
              :title="`List mode: ${listModes.find((m) => m.value === mail.listMode)?.label}`"
            >
              <IconGlyph name="menu" :size="12" />
            </summary>
            <div class="dropdown-content z-30 mt-1 w-56 rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]" role="menu" aria-label="List mode">
              <button
                v-for="mode in listModes"
                :key="mode.value"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="mail.listMode === mode.value ? 'font-semibold text-primary' : 'text-base-content/70'"
                role="menuitem"
                @click.prevent="chooseMode(mode.value)"
              >
                {{ mode.label }}
                <span class="agate ml-auto text-right">{{ mode.hint }}</span>
              </button>
              <p v-if="mail.listMode !== 'entries'" class="agate px-2 pb-0.5 pt-1 text-base-content/55">
                Group rows are not messages — selection is off.
              </p>
            </div>
          </details>
          <button
            v-if="selectAllowed"
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-base-content/70"
            aria-label="Select entries for batch actions"
            title="Select"
            data-testid="select-mode"
            @click="mail.toggleSelectMode()"
          >
            <IconGlyph name="check-square" :size="13" />
          </button>
          <!-- WP 4.5: apply the page's query to every match (one explicit
               click naming scope and count — reversible, no dialog) -->
          <button
            v-if="matchAllAllowed"
            type="button"
            class="btn btn-sm h-7 gap-1 px-2.5 btn-ghost text-base-content/70"
            :disabled="mail.writeBusy || mail.matchAllBusy"
            :title="mail.matchAllBusy ? 'Applying to every match…' : 'Mark every match of this query as read — the button names the scope and count'"
            @click="matchAllRead"
          >
            <IconGlyph :name="mail.matchAllBusy ? 'refresh' : 'check'" :size="12" :class="mail.matchAllBusy ? 'animate-spin' : ''" />
            <!-- WP 4.5: the control names scope and count at EVERY
                 breakpoint — phones get the compact honest form -->
            <span class="agate md:hidden">{{ matchAllLabelCompact }}</span>
            <span class="hidden md:inline">{{ matchAllLabel }}</span>
          </button>
          <!-- WP 3.1: the scoped register's Sync-now (item 5: icon-only) -->
          <button
            v-if="canSync && accounts.scopeFolder"
            type="button"
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-base-content/70"
            :disabled="accounts.isSyncing(accounts.scopeFolder)"
            :title="accounts.isSyncing(accounts.scopeFolder) ? 'Checking the folder…' : `Sync now — check ${mail.scopeLabel} for new mail`"
            aria-label="Sync now: check the scoped folder for new mail"
            @click="accounts.syncFolder(accounts.scopeFolder)"
          >
            <IconGlyph name="refresh" :size="12" :class="accounts.isSyncing(accounts.scopeFolder) ? 'animate-spin' : ''" />
          </button>
          <!-- WP 7.3: Empty Trash/Junk — the app's one confirm dialog,
               probe-gated per kind, offered only when scoped to the folder
               itself; the count comes from a fresh countOnly call
               (item 5: icon-only, error-tinted, title carries permanence) -->
          <button
            v-if="canEmptySeam && accounts.scopeIsDiscarded && emptyTarget"
            type="button"
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-error/80 hover:text-error"
            :disabled="emptyBusy"
            :title="`Empty ${mail.scopeLabel} — permanent`"
            :aria-label="`Empty ${mail.scopeLabel} — permanent`"
            @click="openEmptyDialog"
          >
            <IconGlyph name="trash" :size="12" />
          </button>
          <!-- WP 4.2: run the account's manually-run filters on the scope
               (item 5: funnel glyph, icon-only) -->
          <button
            v-if="canRunFilters && accounts.scopeFolder && mail.actionsVisible"
            type="button"
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-base-content/70"
            :disabled="mail.writeBusy"
            title="Run this account's manually-run filters on the scoped folder — a batch of reversible moves"
            aria-label="Run filters"
            @click="mail.runFilters()"
          >
            <IconGlyph name="filter" :size="12" />
          </button>
        </template>
      </div>
    </div>

    <!-- WP 2.11: the in-list arrival banner — the register announces new
         entries and lets the reader pull them in; never auto-inserted -->
    <div
      v-if="mail.pendingNewIds.length > 0"
      class="flex flex-none items-center gap-2 border-b border-base-300 bg-base-200 px-3 py-1"
      role="status"
      data-testid="arrival-banner"
    >
      <span class="agate flex-1 truncate">
        {{ mail.pendingNewIds.length }} new {{ mail.pendingNewIds.length === 1 ? "entry" : "entries" }} — waiting at the top of the page
      </span>
      <button
        type="button"
        class="btn btn-ghost btn-xs agate h-6 flex-none"
        aria-label="Show the new entries"
        data-testid="arrival-show"
        @click="showArrivals"
      >
        Show
      </button>
    </div>

    <!-- the register page -->
    <div
      ref="scrollRef"
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      @scroll.passive="onScroll"
    >
      <!-- loading skeleton (delayed: earned only past the 300 ms window) -->
      <div v-if="listPending && rows.length === 0" class="space-y-3 px-3 py-3" aria-hidden="true" data-testid="register-skeleton">
        <div v-for="i in 9" :key="i" class="space-y-1.5 py-1">
          <div class="skeleton h-3 w-1/3" />
          <div class="skeleton h-3" :style="{ width: `${55 + ((i * 13) % 30)}%` }" />
        </div>
        <span class="sr-only">Loading messages…</span>
      </div>

      <!-- error -->
      <div v-else-if="mail.listError && rows.length === 0" class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <IconGlyph name="alert" :size="26" class="text-base-content/55" />
        <p class="max-w-[36ch] text-[13px] text-base-content/70">{{ mail.listError }}</p>
        <button class="btn btn-neutral btn-sm" @click="retry">
          Try again
        </button>
      </div>

      <!-- empty -->
      <div v-else-if="!mail.listLoading && rows.length === 0" class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <IconGlyph name="inbox" :size="26" class="text-base-content/55" />
        <p class="text-[13px] font-semibold">
          {{ quickFilterOn ? "Nothing on this page matches the filter" : mail.searchText ? "Nothing filed matches your search" : `Nothing filed under ${mail.scopeLabel}` }}
        </p>
        <p class="max-w-[34ch] text-[12.5px] text-base-content/55">
          {{
            quickFilterOn
              ? "The filter narrows the loaded page only — clear it to see every entry."
              : mail.searchText
                ? "Check the spelling, or try fewer words — operators like from: or participant:@domain work here."
                : mail.unreadOnly || mail.flaggedOnly || mail.tagFilter || mail.attachmentType
                  ? "A filter is active — turn it off to see the full page."
                  : "New entries appear here as they arrive."
          }}
        </p>
        <button
          v-if="quickFilterOn"
          class="btn btn-outline btn-sm text-base-content/70"
          @click="clearQuickFilter"
        >
          Clear filter
        </button>
        <button
          v-else-if="mail.searchText"
          class="btn btn-outline btn-sm text-base-content/70"
          @click="mail.setSearchText('')"
        >
          Clear search
        </button>
      </div>

      <!-- rows (virtualized; entries or group rows per list mode) -->
      <div
        v-else
        class="relative w-full"
        :style="{ height: `${totalHeight}px` }"
        :data-density="settings.density"
        role="listbox"
        aria-label="Messages"
      >
        <div
          v-for="item in virtualItems"
          :key="item.index"
          :data-index="item.index"
          :ref="(el) => virtualizer.measureElement(el as Element | null)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${item.start}px)` }"
        >
          <MessageRow
            v-if="entryOf(item.index)"
            :summary="entryOf(item.index)!"
            :selected="entryOf(item.index)!.id === mail.selectedId"
            :derived-attachments="mail.derivedAttachments(entryOf(item.index)!.id)"
            @open="openRow(entryOf(item.index)!.id)"
            @context="(payload) => openContextMenu(entryOf(item.index)!, payload)"
          />
          <MessageRow
            v-else-if="groupAt(item.index)"
            :group="groupAt(item.index)"
            :selected="false"
          />
          <!-- WP 2.3: the agate date divider — presentation-only chrome,
               never part of selection or mail.messages -->
          <div
            v-else-if="dividerAt(item.index)"
            role="presentation"
            class="flex items-center gap-2 border-b border-base-300 px-3 py-1"
            data-testid="date-divider"
          >
            <span class="agate font-semibold uppercase tracking-[0.08em] text-base-content/60">{{ dividerAt(item.index)!.label }}</span>
            <span class="h-px flex-1 bg-base-300" aria-hidden="true" />
          </div>
        </div>
      </div>

      <!-- pagination foot (group modes carry it too — their rows are the
           register's page just the same) -->
      <div v-if="mail.messages.length > 0 || mail.groupRows.length > 0" class="px-3 pb-4 pt-1 text-center">
        <p v-if="appendingPending" class="pending-line" role="status" data-testid="footer-pending">
          {{ mail.listMode === "entries" ? "Filing more entries…" : "Filing more…" }}
        </p>
        <button
          v-else-if="mail.hasMore"
          class="btn btn-outline btn-sm text-base-content/70"
          @click="mail.loadMore()"
        >
          Load more
          <span class="agate ml-1">of {{ groupCount(mail.totalMatches) }}</span>
        </button>
        <p v-else class="agate" role="status">End of the page · {{ groupCount(mail.totalMatches) }} {{ footNoun }}</p>
        <p v-if="mail.listIncomplete && !mail.listAppending" class="agate mt-1 text-warning" role="status">
          Incomplete — the register walk stopped early. Narrow the range or the query.
        </p>
        <!-- WP 1.2: the honest scan note while an attachment filter runs -->
        <p v-if="mail.attachmentType || mail.listMode !== 'entries'" class="agate mt-1 text-base-content/55" role="note">
          {{
            mail.attachmentType
              ? "Matched among the last 500 messages with attachments — encrypted, oversize and not-offline copies skipped."
              : "Group rows are counts, not entries — open one to file under it."
          }}
        </p>
      </div>

      <!-- WP 2.5: the row context menu (right-click / long-press) -->
      <RowContextMenu :target="contextTarget" @close="closeContextMenu" />

      <!-- WP 7.3: the one confirm dialog in the app — its count comes from
           a fresh countOnly call, never a stale tally. The Teleport sits
           INSIDE the section so the component keeps a single root and
           App's layout class keeps inheriting. -->
      <Teleport to="body">
        <div
          v-if="emptyDialogOpen"
          class="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(8,14,22,0.45)] p-4 print:hidden"
          role="alertdialog"
          aria-modal="true"
          :aria-label="`Empty ${mail.scopeLabel}`"
          @click.self="cancelEmpty"
          @keydown.esc.prevent.stop="cancelEmpty"
        >
          <div class="w-full max-w-[380px] rounded-field border border-base-300 bg-base-100 p-4 shadow-[0_16px_48px_var(--sheet-shadow)]">
            <h3 class="text-[13px] font-semibold">Empty {{ mail.scopeLabel }}?</h3>
            <p class="mt-1 text-[12.5px] leading-snug text-base-content/70">
              {{
                emptyCount !== null
                  ? `${groupCount(emptyCount)} ${emptyCount === 1 ? "entry" : "entries"} — permanently deleted. Nothing in this register recovers them.`
                  : "The entries are permanently deleted. Nothing in this register recovers them."
              }}
            </p>
            <div class="mt-3 flex justify-end gap-2">
              <button type="button" class="btn btn-ghost btn-sm" @click="cancelEmpty">Keep them</button>
              <button
                type="button"
                class="btn btn-error btn-sm"
                :disabled="emptyBusy"
                @click="confirmEmpty"
              >
                <IconGlyph :name="emptyBusy ? 'refresh' : 'trash'" :size="13" :class="emptyBusy ? 'animate-spin' : ''" />
                {{ emptyBusy ? "Emptying…" : emptyCount !== null ? `Empty ${emptyCount === 1 ? "entry" : `${groupCount(emptyCount)} entries`}` : "Empty folder" }}
              </button>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </section>
</template>
