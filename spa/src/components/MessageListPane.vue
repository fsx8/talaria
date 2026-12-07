<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useVirtualizer } from "@tanstack/vue-virtual";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import IconGlyph from "./IconGlyph.vue";
import MessageRow from "./MessageRow.vue";
import MoveMenu from "./MoveMenu.vue";
import RowContextMenu from "./RowContextMenu.vue";
import TagPicker from "./TagPicker.vue";
import ToolbarOverflow from "./ui/ToolbarOverflow.vue";
import { groupCount } from "../composables/format";
import { vDismiss } from "../composables/dismiss";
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

/* Second edition: the boot arrival stagger — rows rise in one by one for
 * the first paint only (the class drops before any later scope switch,
 * so navigating folders never re-animates the list). */
const bootStagger = ref(true);
onMounted(() => {
  setTimeout(() => {
    bootStagger.value = false;
  }, 1_400);
});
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
  mail.listMode === "entries" ? "messages" : mail.listMode === "senders" ? "senders" : "conversations",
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

/* ---- Mailflare parity (uplift item E): the active row stays in view. ----
 * Every selection change (keyboard j/k, a click, a scope arrival) scrolls
 * only when the row is genuinely out of view — scrolling on a plain click
 * would fight the user's own scroll. Keyboard walks additionally move DOM
 * focus onto the row, so Shift-tabbing and screen-cursor reading follow
 * the selection instead of drifting behind it. */

/** How far a row may sit from the viewport edge before walking scrolls. */
const EDGE_PAD = 1;

/** The last keyboardWalk bump this pane consumed. */
let seenKeyboardWalk = -1;

watch(
  () => [mail.selectedIndex, mail.keyboardWalk] as const,
  async ([index, walk]) => {
    // Focus rides ONLY the keyboard walk (review fix, Greptile P1 +
    // CodeRabbit): the old `previous >= 0 && selectedIndex === index`
    // heuristic also matched clicks, the reader's prev/next buttons and
    // background refreshes that shift the selected row's index — any of
    // them yanked the caret out of the search/quick-filter field. The
    // store bumps keyboardWalk on the j/k/arrows path alone.
    const keyboardStep = walk !== seenKeyboardWalk;
    seenKeyboardWalk = walk;
    if (index < 0) return;
    const rowIndex = rowIndexOfMessage(index);
    if (rowIndex < 0) return;
    const items = virtualizer.value.getVirtualItems();
    if (items.length === 0) return;
    const first = items[0]!.index;
    const last = items[items.length - 1]!.index;
    if (rowIndex < first + EDGE_PAD || rowIndex > last - EDGE_PAD) {
      virtualizer.value.scrollToIndex(rowIndex, { align: "auto" });
    }
    // Keyboard-driven walks carry focus with the selection (the w1 pin:
    // focus follows selection). Pointer clicks keep their own focus.
    if (!keyboardStep) return;
    await nextTick();
    const row = scrollRef.value?.querySelector(`[data-row-id="${mail.selectedId}"]`);
    (row as HTMLElement | null)?.focus({ preventScroll: true });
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

/* ---- P2 item 7: a scope/query change starts a NEW page — scroll to top
 * and never diff arrivals across different queries (the diff gate lives
 * in the store's applyListResult, keyed on shownQueryKey). SSE and settle
 * refreshes of the SAME query keep the arrival-banner behaviour and never
 * yank the scroll position. The banner stays sticky and takes no flow
 * height (the tier2 2.11.scrollPreserved assertion pins it). ---- */
watch(
  () => [
    accounts.scopeFolder,
    accounts.selectedAccountId,
    mail.listMode,
    mail.searchText,
    mail.unreadOnly,
    mail.flaggedOnly,
    mail.tagFilter,
    mail.attachmentType,
    mail.dateRange,
  ] as const,
  () => {
    mail.loadMoreError = null; // a query change invalidates the old footer error
    const el = scrollRef.value;
    if (!el) return;
    el.scrollTop = 0;
    virtualizer.value.scrollToIndex(0, { align: "start" });
  },
);

/* ---- WP 2.11: the in-list arrival banner + scroll-safe refresh ---- */

/** Show the waiting entries: the list is already refreshed — jump to it. */
function showArrivals() {
  mail.clearPendingArrivals();
  scrollRef.value?.scrollTo({ top: 0 });
  virtualizer.value.scrollToIndex(0, { align: "start" });
}

// When a refresh swaps the page under a user scrolled well past the top,
// the arrivals wait behind the floating banner (which lives INSIDE the
// scroller and never shifts layout). Owner finding, 2026-12-05: the
// prepended arrival inflates the virtualizer's measured prefix by one
// row — the user's content visibly slides down even though scrollTop is
// nominally "preserved". Compensation by arithmetic keeps missing the
// virtualizer's async re-measure, so: let the swap SETTLE (double rAF +
// a beat), measure the anchor row's real drift, correct once. One-shot,
// no oscillation with the virtualizer's own adjustments.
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
    // the topmost rendered row before the swap
    const anchor = el.querySelector<HTMLElement>("[data-row-id]");
    const anchorId = anchor?.getAttribute("data-row-id");
    const anchorTop = anchor?.getBoundingClientRect().top;
    if (!anchorId || anchorTop === undefined) return;
    // The compensation serves LAYOUT drift only (review fix, CodeRabbit):
    // a wheel or touch gesture during the settle wait is the user's own
    // scroll — correcting it away would fight the user. Programmatic
    // scrolls (the harnesses, scrollToIndex) never fire these, so the
    // real-arrival path keeps its anchor correction.
    let userScrolled = false;
    const markUserScroll = () => {
      userScrolled = true;
    };
    window.addEventListener("wheel", markUserScroll, { passive: true, capture: true });
    window.addEventListener("touchmove", markUserScroll, { passive: true, capture: true });
    try {
      // settle: nextTick (DOM swap) → two frames (virtualizer measure/adjust)
      await nextTick();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 60));
      if (userScrolled) return;
      const scroller = scrollRef.value;
      if (!scroller) return;
      const moved = scroller.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(anchorId)}"]`);
      if (!moved) return;
      const delta = moved.getBoundingClientRect().top - anchorTop;
      if (Math.abs(delta) > 1) scroller.scrollTop += delta;
    } finally {
      window.removeEventListener("wheel", markUserScroll, { capture: true });
      window.removeEventListener("touchmove", markUserScroll, { capture: true });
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
  { value: "entries", label: "Messages", hint: "One row per message" },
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
  if (mail.matchAllBusy) return mail.matchAllProgress || "Applying…";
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

/* ---- Review #9/#15: the register head is two tiers. Tier 1 (one line):
 *      page filter, unread, date range, and ONE Filter disclosure. Tier 2
 *      (inside the disclosure): flagged, attachment kinds, tags, and the
 *      match-all action. The disclosure badges how many filters are on. ---- */

const filterMenu = ref<HTMLDetailsElement | null>(null);

function closeFilterMenu() {
  filterMenu.value?.removeAttribute("open");
}

/** P1 item 3: select-all checkbox state over the LOADED rows. */
const allVisibleChecked = computed(
  () => mail.messages.length > 0 && mail.checkedIds.length >= mail.messages.length,
);
const someVisibleChecked = computed(
  () => mail.checkedIds.length > 0 && mail.checkedIds.length < mail.messages.length,
);

function toggleAllVisible() {
  if (allVisibleChecked.value) mail.checkedIds = [];
  else mail.checkAllVisible();
}

/** P2 item 12 (B5): the scope chip never repeats the title — when the
 *  typed scope equals the list's own scope label, hide the chip. */
const scopeChipLabel = computed(() => {
  const label = mail.typedScopeLabel;
  if (!label) return null;
  return label === mail.scopeLabel ? null : label;
});

/** P1 item 3: every loaded row is checked and the query has more — the
 *  one-line escalation to the match-all path (same Trash/Junk exclusions
 *  as matchAllAllowed). */
const canSelectAllMatching = computed(
  () => mail.listMode === "entries" && !accounts.scopeIsDiscarded && mail.actionsVisible,
);
const allLoadedSelected = computed(
  () =>
    canSelectAllMatching.value &&
    mail.messages.length > 0 &&
    mail.checkedIds.length >= mail.messages.length &&
    (mail.hasMore || mail.totalMatches > mail.messages.length),
);

/** The escalation routes to the existing match-all path (read/flag are the
 *  batch verbs there) — scope and count are named in the link itself. */
function selectAllMatching() {
  void mail.applyToAllMatching({ read: true });
  mail.exitSelectMode();
}

/** Filters hidden inside the disclosure (desktop count). */
const menuFilterCount = computed(
  () =>
    (mail.flaggedOnly ? 1 : 0) +
    (mail.attachmentType ? 1 : 0) +
    (mail.tagFilter ? 1 : 0) +
    (quickFilter.value.withAttachments ? 1 : 0),
);

/** On the phone the unread toggle and the date range also live in the
 *  disclosure, so their state counts into the badge there. */
const phoneFilterCount = computed(
  () => menuFilterCount.value + (mail.unreadOnly ? 1 : 0) + (mail.dateRange !== "default" ? 1 : 0),
);

/** The badge counts active filters — the accessible name says what it
 *  counts (review round 2, finding 2: the trigger is icon-only so the
 *  header holds one line at 1440, and the honest name lives here). On the
 *  phone the badge also counts the unread/date-range rows that live in the
 *  disclosure there (isPhone rides the same 767px boundary as the old
 *  md: class split). */
const filterBadgeCount = computed(() => (ui.isPhone ? phoneFilterCount.value : menuFilterCount.value));
const filterTriggerLabel = computed(() => {
  const count = filterBadgeCount.value;
  return count > 0 ? `Filters — ${count} active` : "Filters";
});

/** Batch entry + list mode from inside the disclosure (phone rows). */
function startSelectFromMenu() {
  closeFilterMenu();
  mail.toggleSelectMode();
}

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
  { value: "today", label: "Today", hint: "Arrived today" },
  { value: "7d", label: "7 days", hint: "The last seven days" },
  { value: "30d", label: "30 days", hint: "The last thirty days" },
  { value: "month", label: "This month", hint: "Since the 1st of the month" },
  { value: "all", label: "All time", hint: "The whole mailbox — slower, may be partial" },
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
  <section class="flex min-h-0 flex-1 flex-col" aria-label="Message list">
    <!-- page head: scope, tally, filters — or the batch bar in select mode.
         Wraps when the pane runs narrow so no control (Done!) ever leaves
         the pane — leaving selection mode must work on a phone. -->
    <div data-testid="register-head" class="flex min-h-12 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-base-300 px-4 py-2 transition-colors" :class="mail.selectMode && selectAllowed ? 'bg-primary/10' : ''">
      <h2 class="min-w-0 max-w-[24ch] flex-none truncate text-[16px] font-semibold tracking-[-0.01em]">{{ mail.scopeLabel }}</h2>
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
        Loading…
      </span>
      <span
        v-if="!mail.listLoading && quickFilterOn && mail.listMode === 'entries'"
        class="agate flex-none"
        role="status"
        :title="quickFilter.withAttachments ? 'Loaded page only — messages with unknown attachment state drop out of the paperclip filter.' : 'Filters the loaded page only — use the search field for the whole mailbox.'"
      >
        {{ groupCount(filteredCount) }} of {{ groupCount(mail.messages.length) }} shown — filters the loaded page only
      </span>
      <span v-else-if="!mail.listLoading" class="agate flex-none">{{ groupCount(mail.totalMatches) }}</span>
      <!-- P2 item 12 (B4): the body-search toggle as a labelled chip in the
           list head while a query is active (was the header's icon-only
           file-text toggle). Tint when on, aria-pressed, needs a term. -->
      <button
        v-if="mail.searchText && mail.listMode === 'entries'"
        type="button"
        class="badge badge-ghost badge-sm agate h-6 flex-none cursor-pointer gap-1 whitespace-nowrap !font-normal"
        :class="mail.bodySearch ? 'bg-primary/10 !text-current font-medium' : ''"
        :aria-pressed="mail.bodySearch"
        aria-label="Search message bodies"
        title="Search message bodies — via the index; slower"
        data-testid="body-search-chip"
        @click="mail.toggleBodySearch()"
      >
        <IconGlyph name="file-text" :size="11" class="flex-none" />
        <span>Search bodies</span>
      </button>
      <!-- P2 item 12 (B5): the scope chip names the search's scope — hidden
           when it would repeat the title (typed scope === list scope). -->
      <span
        v-if="scopeChipLabel"
        class="badge badge-ghost badge-sm agate max-w-[14ch] flex-none gap-1 truncate !font-normal"
        :title="`Search scoped to ${scopeChipLabel} (Settings → Search → Search scope)`"
      >
        <IconGlyph name="folder" :size="11" />
        <span class="truncate">{{ scopeChipLabel }}</span>
      </span>
      <div class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-0.5">
        <!-- batch bar (selection mode) -->
        <template v-if="mail.selectMode && selectAllowed">
          <!-- P1 item 3: select-all checkbox (indeterminate over the LOADED
               rows; the escalation link below the list reaches the tail) -->
          <input
            type="checkbox"
            class="checkbox checkbox-sm flex-none"
            :checked="allVisibleChecked"
            :indeterminate.prop="someVisibleChecked"
            aria-label="Select all loaded messages"
            title="Select all loaded messages"
            data-testid="select-all-visible"
            @change="toggleAllVisible"
          />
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
          <!-- P1 item 3: batch Archive — parity with the reader's Archive -->
          <button
            class="btn btn-sm h-7 gap-1 px-2 btn-ghost text-base-content/70"
            :disabled="mail.checkedCount === 0 || mail.writeBusy"
            aria-label="Archive selected — moves to the account's Archive folder"
            title="Archive selected"
            @click="mail.archiveItems(mail.checkedItems)"
          >
            <IconGlyph name="archive" :size="12" />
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

        <!-- filters + selection entry — review #9/#15: two tiers. Tier 1,
             one line: the page filter, unread, date range, one Filter
             disclosure (badge = active filters). Tier 2, inside it: the
             attachment kinds, flagged, tags, match-all; the phone's
             quick-filter/unread/date/list-mode/select rows live there too,
             so the phone's first message starts right under the head. -->
        <template v-else>
          <!-- WP 2.4: the quick filter — narrows the LOADED page (local
               state; the search field stays the mailbox-wide query).
               Desktop only: the phone's copy lives in the Filter panel.
               P2 item 12 (B5): hidden while a global query is active —
               two live filters over different corpora is noise. -->
          <input
            v-if="mail.listMode === 'entries' && !mail.searchText"
            ref="quickFilterInput"
            :value="quickFilter.text"
            type="text"
            class="input input-ghost input-xs hidden h-7 w-28 min-h-7 border border-base-300 px-2 text-[12px] md:block"
            placeholder="Filter this page…"
            aria-label="Filter the loaded page"
            data-testid="quick-filter"
            @input="onQuickFilterInput"
            @keydown.escape.prevent="clearQuickFilter"
          />
          <!-- unread (desktop; a labeled row inside the Filter panel on phones) -->
          <button
            class="btn btn-sm hidden h-7 gap-1 px-1.5 md:inline-flex"
            :class="mail.unreadOnly ? 'bg-primary/10 !text-current font-medium' : 'btn-ghost text-base-content/70'"
            :aria-pressed="mail.unreadOnly"
            aria-label="Only unread messages"
            title="Only unread messages"
            @click="mail.toggleUnreadFilter()"
          >
            <IconGlyph name="mail-open" :size="13" />
          </button>
          <!-- date range (desktop; rows in the Filter panel on phones).
               Icon-only while the default range is on; the active label
               becomes visible text the moment a range is chosen (the
               a11y floor: active values carry visible text). -->
          <details ref="rangeMenu" v-dismiss class="dropdown dropdown-end hidden md:block">
            <summary
              class="btn btn-sm h-7 gap-1 px-1.5"
              :class="mail.dateRange !== 'default' ? 'bg-primary/10 !text-current font-medium' : 'btn-ghost text-base-content/70'"
              :aria-label="`Date range: ${activeRangeLabel}`"
              title="Date range of the list"
            >
              <IconGlyph name="calendar" :size="12" />
              <span v-if="mail.dateRange !== 'default'" class="text-[12px]">{{ activeRangeLabel }}</span>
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
          <!-- WP 1.5: list mode (desktop icon dropdown; rows in the panel on phones) -->
          <details ref="modeMenu" v-dismiss class="dropdown dropdown-end hidden md:block">
            <summary
              class="btn btn-sm h-7 gap-1 px-1.5"
              :class="mail.listMode === 'entries' ? 'btn-ghost text-base-content/70' : 'bg-primary/10 !text-current font-medium'"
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
              <p v-if="mail.listMode !== 'entries'" class="agate px-2 pb-0.5 pt-1 text-base-content/65">
                Group rows are not messages — selection is off.
              </p>
            </div>
          </details>
          <!-- batch entry (desktop; a labeled row in the panel on phones) -->
          <button
            v-if="selectAllowed"
            class="btn btn-sm hidden h-7 gap-1 px-1.5 btn-ghost text-base-content/70 md:inline-flex"
            aria-label="Select messages for batch actions"
            title="Select"
            data-testid="select-mode"
            @click="mail.toggleSelectMode()"
          >
            <IconGlyph name="check-square" :size="13" />
          </button>

          <!-- the head kebab (second edition): the rare, write-leaning
               controls — sync, empty, run-filters — behind one dots glyph.
               Select and list-mode stay visible (triage-primary); phones
               keep their copies inside the Filter panel (the rows below
               the Select entry there — review fix: the promise used to be
               in this comment alone, with no actual rows). -->
          <ToolbarOverflow
            class="hidden flex-none md:block"
            label="List actions"
            data-testid="list-head-kebab"
          >
            <template #default>
              <!-- WP 3.1: the scoped register's Sync-now -->
              <button
                v-if="canSync && accounts.scopeFolder"
                type="button"
                class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                :disabled="accounts.isSyncing(accounts.scopeFolder)"
                :title="accounts.isSyncing(accounts.scopeFolder) ? 'Checking the folder…' : `Sync now — check ${mail.scopeLabel} for new mail`"
                aria-label="Sync now: check the scoped folder for new mail"
                @click.prevent="accounts.syncFolder(accounts.scopeFolder)"
              >
                <IconGlyph name="refresh" :size="13" :class="accounts.isSyncing(accounts.scopeFolder) ? 'animate-spin' : ''" />
                Sync this folder now
              </button>
              <!-- WP 7.3: Empty Trash/Junk — the app's one confirm dialog,
                   probe-gated per kind, offered only when scoped to the
                   folder itself; the count comes from a fresh countOnly call -->
              <button
                v-if="canEmptySeam && accounts.scopeIsDiscarded && emptyTarget"
                type="button"
                class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-left text-[12.5px] text-error/80 hover:bg-base-300/60 hover:text-error"
                :disabled="emptyBusy"
                :title="`Empty ${mail.scopeLabel} — permanent`"
                :aria-label="`Empty ${mail.scopeLabel} — permanent`"
                @click.prevent="openEmptyDialog"
              >
                <IconGlyph name="trash" :size="13" />
                Empty {{ mail.scopeLabel }} — permanent
              </button>
              <!-- WP 4.2: run the account's manually-run filters on the scope -->
              <button
                v-if="canRunFilters && accounts.scopeFolder && mail.actionsVisible"
                type="button"
                class="flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                :disabled="mail.writeBusy"
                title="Run this account's manually-run filters on the scoped folder — a batch of reversible moves"
                aria-label="Run filters"
                @click.prevent="mail.runFilters()"
              >
                <IconGlyph name="filter" :size="13" />
                Run filters
              </button>
            </template>
          </ToolbarOverflow>

          <!-- THE Filter disclosure (review #9): everything that narrows or
               re-cuts the page, one menu, badged with the active count.
               Solid fills stay out — active rows carry tint + the (quiet)
               2 px left rule (review #16). Round 2 finding 2: the trigger
               is icon-only so the head holds ONE line at 1440; the badge's
               meaning lives in the aria-label (filterTriggerLabel). -->
          <details ref="filterMenu" v-dismiss class="dropdown dropdown-end">
            <summary
              class="btn btn-sm h-7 gap-1 px-2"
              :class="filterBadgeCount > 0 ? 'bg-primary/10 !text-current font-medium' : 'btn-ghost text-base-content/70'"
              :aria-label="filterTriggerLabel"
              title="Filters — attachment kinds, flagged, tags"
              data-testid="filter-menu"
            >
              <IconGlyph name="filter" :size="12" />
              <span
                v-if="filterBadgeCount > 0"
                class="badge badge-soft badge-primary badge-sm h-4 min-h-4 px-1.5 tabular"
                aria-hidden="true"
              >{{ filterBadgeCount }}</span>
            </summary>
            <div
              class="dropdown-content z-30 mt-1 max-h-[72vh] w-72 overflow-y-auto overscroll-contain rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]"
              role="menu"
              aria-label="Filters"
            >
              <!-- phone-only block (review #15): the whole quick-filter
                   cluster lives here, one button away -->
              <div class="md:hidden">
                <input
                  v-if="mail.listMode === 'entries' && !mail.searchText"
                  :value="quickFilter.text"
                  type="text"
                  class="input input-ghost input-sm mb-1 h-8 w-full min-h-8 border border-base-300 px-2 text-[12.5px]"
                  placeholder="Filter this page…"
                  aria-label="Filter the loaded page"
                  data-testid="quick-filter-phone"
                  @input="onQuickFilterInput"
                  @keydown.escape.prevent="closeFilterMenu(); clearQuickFilter()"
                />
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                  :class="mail.unreadOnly ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
                  role="menuitemcheckbox"
                  :aria-checked="mail.unreadOnly"
                  @click.prevent="mail.toggleUnreadFilter()"
                >
                  <IconGlyph name="mail-open" :size="13" />
                  Only unread
                </button>
                <details class="group/range">
                  <summary class="flex w-full cursor-pointer list-none items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 group-open:bg-base-300/60 [&::-webkit-details-marker]:hidden">
                    <IconGlyph name="calendar" :size="13" />
                    Date range
                    <span class="agate ml-auto">{{ activeRangeLabel }}</span>
                  </summary>
                  <div class="pb-1">
                    <button
                      v-for="preset in rangePresets"
                      :key="preset.value"
                      type="button"
                      class="flex w-full items-center rounded-sm px-2 py-1.5 pl-4 text-left text-[12.5px] hover:bg-base-300/60"
                      :class="mail.dateRange === preset.value ? 'font-semibold text-primary' : 'text-base-content/70'"
                      role="menuitem"
                      @click.prevent="setRange(preset); closeFilterMenu()"
                    >
                      {{ preset.label }}
                    </button>
                  </div>
                </details>
                <details class="group/mode">
                  <summary class="flex w-full cursor-pointer list-none items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 group-open:bg-base-300/60 [&::-webkit-details-marker]:hidden">
                    <IconGlyph name="menu" :size="13" />
                    List mode
                    <span class="agate ml-auto">{{ listModes.find((m) => m.value === mail.listMode)?.label }}</span>
                  </summary>
                  <div class="pb-1">
                    <button
                      v-for="mode in listModes"
                      :key="mode.value"
                      type="button"
                      class="flex w-full items-center rounded-sm px-2 py-1.5 pl-4 text-left text-[12.5px] hover:bg-base-300/60"
                      :class="mail.listMode === mode.value ? 'font-semibold text-primary' : 'text-base-content/70'"
                      role="menuitem"
                      @click.prevent="chooseMode(mode.value); closeFilterMenu()"
                    >
                      {{ mode.label }}
                    </button>
                  </div>
                </details>
                <button
                  v-if="selectAllowed"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                  role="menuitem"
                  data-testid="select-row-phone"
                  @click.prevent="startSelectFromMenu"
                >
                  <IconGlyph name="check-square" :size="13" />
                  Select messages…
                </button>
                <!-- the head kebab is desktop-only, so the phone keeps its
                     own copies of the write-leaning actions (review fix,
                     Greptile P1: without these a phone lost Sync-now,
                     Empty Trash/Junk and Run filters entirely) -->
                <button
                  v-if="canSync && accounts.scopeFolder"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                  role="menuitem"
                  :disabled="accounts.isSyncing(accounts.scopeFolder)"
                  :title="accounts.isSyncing(accounts.scopeFolder) ? 'Checking the folder…' : `Sync now — check ${mail.scopeLabel} for new mail`"
                  aria-label="Sync now: check the scoped folder for new mail"
                  @click.prevent="accounts.syncFolder(accounts.scopeFolder); closeFilterMenu()"
                >
                  <IconGlyph name="refresh" :size="13" :class="accounts.isSyncing(accounts.scopeFolder) ? 'animate-spin' : ''" />
                  Sync this folder now
                </button>
                <button
                  v-if="canEmptySeam && accounts.scopeIsDiscarded && emptyTarget"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-error/80 hover:bg-base-300/60 hover:text-error"
                  role="menuitem"
                  :disabled="emptyBusy"
                  :title="`Empty ${mail.scopeLabel} — permanent`"
                  :aria-label="`Empty ${mail.scopeLabel} — permanent`"
                  @click.prevent="closeFilterMenu(); openEmptyDialog()"
                >
                  <IconGlyph name="trash" :size="13" />
                  Empty {{ mail.scopeLabel }} — permanent
                </button>
                <button
                  v-if="canRunFilters && accounts.scopeFolder && mail.actionsVisible"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                  role="menuitem"
                  :disabled="mail.writeBusy"
                  title="Run this account's manually-run filters on the scoped folder — a batch of reversible moves"
                  aria-label="Run filters"
                  @click.prevent="mail.runFilters(); closeFilterMenu()"
                >
                  <IconGlyph name="filter" :size="13" />
                  Run filters
                </button>
                <div class="mb-1 mt-1 border-t border-base-300" />
                <p class="agate mb-0.5 px-2 font-semibold uppercase tracking-[0.08em]">Filters</p>
              </div>

              <!-- P2 item 12 (B4): two labelled groups — server-side
                   "Search filters" vs the local "On this page" view. -->
              <p class="agate mb-0.5 px-2 font-semibold uppercase tracking-[0.08em]">Search filters</p>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="mail.flaggedOnly ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
                role="menuitemcheckbox"
                :aria-checked="mail.flaggedOnly"
                title="Only flagged messages — runs on the server"
                @click.prevent="mail.toggleFlaggedFilter()"
              >
                <IconGlyph name="flag" :size="13" />
                Flagged
              </button>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="mail.attachmentType === 'pdf' ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
                role="menuitemcheckbox"
                :aria-checked="mail.attachmentType === 'pdf'"
                title="Messages with a PDF attachment — scans the last 500 attachments"
                @click.prevent="mail.toggleAttachmentType('pdf')"
              >
                <IconGlyph name="file-text" :size="13" />
                PDF attachments
              </button>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="mail.attachmentType === 'image' ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
                role="menuitemcheckbox"
                :aria-checked="mail.attachmentType === 'image'"
                title="Messages with an image attachment — scans the last 500 attachments"
                @click.prevent="mail.toggleAttachmentType('image')"
              >
                <IconGlyph name="image" :size="13" />
                Image attachments
              </button>

              <!-- WP 1.4: known tags (tier 2 — review #9) -->
              <template v-if="mail.knownTags.length > 0">
                <p class="agate mb-0.5 mt-1 px-2 font-semibold uppercase tracking-[0.08em]">Tags</p>
                <div class="flex flex-wrap gap-1 px-1 pb-1">
                  <button
                    v-for="tag in mail.knownTags"
                    :key="tag"
                    class="badge tag-chip badge-sm h-6 cursor-pointer px-2 text-[12px]"
                    :class="mail.tagFilter === tag ? 'tag-chip-on font-medium' : 'text-base-content/70'"
                    :aria-pressed="mail.tagFilter === tag"
                    :title="`Only messages tagged ${tag}`"
                    @click.prevent="mail.toggleTagFilter(tag)"
                  >
                    {{ tag }}
                  </button>
                </div>
              </template>

              <div class="mb-1 mt-1 border-t border-base-300" />
              <p class="agate mb-0.5 px-2 font-semibold uppercase tracking-[0.08em]">On this page</p>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-base-300/60"
                :class="quickFilter.withAttachments ? 'bg-primary/10 font-medium active-rule' : 'text-base-content/70'"
                role="menuitemcheckbox"
                :aria-checked="quickFilter.withAttachments"
                title="Only messages the backend marked as having attachments — unknown states drop out. Loaded page only."
                @click.prevent="toggleQuickAttachments"
              >
                <IconGlyph name="paperclip" :size="13" />
                Has attachments
              </button>

              <!-- WP 4.5: apply the page's query to every match — scope and
                   count named at EVERY breakpoint (the phone keeps its
                   compact honest form; review #15: no longer a toolbar
                   line duplicating the head tally) -->
              <template v-if="matchAllAllowed">
                <div class="mb-1 mt-1 border-t border-base-300" />
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-base-content/70 hover:bg-base-300/60"
                  :disabled="mail.writeBusy || mail.matchAllBusy"
                  :title="mail.matchAllBusy ? 'Applying to every match…' : 'Mark every match of this query as read — the control names the scope and count'"
                  @click.prevent="matchAllRead(); closeFilterMenu()"
                >
                  <IconGlyph :name="mail.matchAllBusy ? 'refresh' : 'check'" :size="13" :class="mail.matchAllBusy ? 'animate-spin' : ''" />
                  <span class="md:hidden">{{ matchAllLabelCompact }}</span>
                  <span class="hidden md:inline">{{ matchAllLabel }}</span>
                </button>
              </template>
            </div>
          </details>
        </template>
      </div>
    </div>

    <!-- WP 2.11's in-flow arrival banner retired: it sat ABOVE the scroller,
         stole viewport height, and the virtualizer's re-measure turned that
         into a reading-position drift (owner finding, 2026-12-05). The
         banner now rides the scroller's visible top edge (sticky, inside
         the row stack — see below). -->

    <!-- the register page. The arrival banner FLOATS over the visible top
         edge of this scroller instead of sitting in flow above it — new
         mail must never shift the reading position (owner finding,
         2026-12-05: the in-flow banner stole viewport height and the
         virtualizer's re-measure turned that into a drift no scroll patch
         could match). It shows only while the user is scrolled away from
         the top — where it auto-clears anyway. -->
    <div
      ref="scrollRef"
      class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
      data-testid="register-scroll"
      @scroll.passive="onScroll"
    >
      <!-- loading skeleton (delayed: earned only past the 300 ms window),
           cut to the row's own rhythm: avatar disc + three lines -->
      <div v-if="listPending && rows.length === 0" class="space-y-5 px-4 py-5" aria-hidden="true" data-testid="register-skeleton">
        <div v-for="i in 7" :key="i" class="grid grid-cols-[38px_1fr] gap-x-3">
          <span class="skeleton h-[34px] w-[34px] !rounded-full" />
          <span class="space-y-1.5 pt-0.5">
            <span class="skeleton h-3" :style="{ width: `${30 + ((i * 17) % 30)}%` }" />
            <span class="skeleton h-3" :style="{ width: `${55 + ((i * 13) % 30)}%` }" />
            <span class="skeleton h-2.5 w-2/3" />
          </span>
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
          {{ quickFilterOn ? "Nothing on this page matches the filter" : mail.searchText ? "No results" : `Nothing in ${mail.scopeLabel} yet` }}
        </p>
        <p class="max-w-[34ch] text-[12.5px] text-base-content/65">
          {{
            quickFilterOn
              ? "The filter narrows the loaded page only — clear it to see every message."
              : mail.searchText
                ? "Check the spelling, or try fewer words — operators like from: or participant:@domain work here."
                : mail.unreadOnly || mail.flaggedOnly || mail.tagFilter || mail.attachmentType
                  ? "A filter is active — turn it off to see the full page."
                  : "New messages appear here as they arrive."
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

      <!-- rows (virtualized; entries or group rows per list mode). On the
           first paint after boot the rows arrive with a 20ms-per-row
           stagger (capped at 12 rows); the class drops after the moment
           passes so later scope switches never re-animate. -->
      <div
        v-else
        class="relative w-full"
        :class="bootStagger ? 'boot-stagger' : ''"
        :style="{ height: `${totalHeight}px` }"
        :data-density="settings.density"
        role="listbox"
        aria-label="Messages"
      >
        <!-- WP 2.11: the arrival banner rides the VISIBLE top edge —
             sticky at the scroller's top for the whole scroll range. It
             takes its layout height HERE inside the stack wrapper, but the
             rows are absolutely positioned, so mounting or unmounting it
             never shifts the reading position (the tier2 2.11 anchor
             assertion gates the zero drift). -->
        <div
          v-if="mail.pendingNewIds.length > 0"
          class="sticky top-0 z-10 flex items-center gap-2 border-b border-base-300 bg-primary/10 px-4 py-2 shadow-[0_2px_8px_var(--sheet-shadow)]"
          role="status"
          data-testid="arrival-banner"
        >
          <span class="agate flex-1 truncate">
            {{ mail.pendingNewIds.length }} new {{ mail.pendingNewIds.length === 1 ? "message" : "messages" }} — waiting at the top of the page
          </span>
          <button
            type="button"
            class="btn btn-ghost btn-xs h-6 flex-none text-[12px]"
            aria-label="Show the new messages"
            data-testid="arrival-show"
            @click="showArrivals"
          >
            Show
          </button>
        </div>
        <div
          v-for="item in virtualItems"
          :key="item.index"
          :data-index="item.index"
          :ref="(el) => virtualizer.measureElement(el as Element | null)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${item.start}px)`, '--row-i': item.index }"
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
            <span class="agate font-semibold uppercase tracking-[0.08em] text-base-content/65">{{ dividerAt(item.index)!.label }}</span>
            <span class="h-px flex-1 bg-base-300" aria-hidden="true" />
          </div>
        </div>
      </div>

      <!-- pagination foot (group modes carry it too — their rows are the
           register's page just the same) -->
      <div v-if="mail.messages.length > 0 || mail.groupRows.length > 0" class="px-3 pb-4 pt-1 text-center">
        <p v-if="appendingPending" class="pending-line" role="status" data-testid="footer-pending">
          Loading more messages…
        </p>
        <!-- P2 item 6: a failed page-append is a footer line with a Retry —
             never the end of the list (hasMore survives) -->
        <div v-else-if="mail.loadMoreError" class="flex items-center justify-center gap-2" role="status" data-testid="load-more-error">
          <span class="agate text-error">Couldn't load more</span>
          <button
            class="btn btn-ghost btn-xs underline"
            data-testid="load-more-retry"
            @click="mail.retryLoadMore()"
          >
            Retry
          </button>
        </div>
        <!-- P1 item 3: every loaded row checked + more exist → the one-line
             escalation (same Trash/Junk exclusions as the match-all path) -->
        <button
          v-else-if="allLoadedSelected"
          type="button"
          class="btn btn-ghost btn-xs agate underline"
          data-testid="select-all-matching"
          @click="selectAllMatching()"
        >
          Select all {{ groupCount(mail.totalMatches) }} matching — mark read
        </button>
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
          Incomplete — the mailbox walk stopped early. Narrow the range or the query.
        </p>
        <!-- WP 1.2: the honest scan note while an attachment filter runs -->
        <p v-if="mail.attachmentType || mail.listMode !== 'entries'" class="agate mt-1 text-base-content/65" role="note">
          {{
            mail.attachmentType
              ? "Matched among the last 500 messages with attachments — encrypted, oversize and not-offline copies skipped."
              : "Group rows are counts, not messages — open one to list its mail."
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
                  ? `${groupCount(emptyCount)} ${emptyCount === 1 ? "message" : "messages"} — permanently deleted. Nothing in this view recovers them.`
                  : "The messages are permanently deleted. Nothing in this view recovers them."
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
                {{ emptyBusy ? "Emptying…" : emptyCount !== null ? `Empty ${emptyCount === 1 ? "message" : `${groupCount(emptyCount)} messages`}` : "Empty folder" }}
              </button>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </section>
</template>
