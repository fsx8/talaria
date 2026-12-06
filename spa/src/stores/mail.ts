/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { defineStore } from "pinia";
import { BackendError, getBackend } from "../api";
import type { BodyChunk, MessageHeaders, MessageRef } from "../api/backend-interface";
import type { BootstrapData, DateRange, Folder, GroupRow, MailEvent, MessageDetail, MessageSummary, SearchResult } from "../api/types";
import { parseAddress } from "../composables/format";
import { evictMessageCache } from "../api/body-cache";
import { useAccountsStore } from "./accounts";
import { scheduleBootSnapshotPersist } from "./boot";
import { isRetryableError, isSessionExpiredError, useConnectionStore } from "./connection";
import { useSearchesStore } from "./searches";
import { useSettingsStore } from "./settings";
import { useToastStore } from "./toast";
import { useUiStore } from "./ui";

/**
 * The register page (message list) and the record sheet (reader).
 * Pagination = offset + hasMore from the sidecar; the detail cache is a
 * small LRU so flipping prev/next stays instant. Phase 4 adds the
 * conversation (thread) panel, cache-derived attachment hints, and
 * `bodyOffset`-paged body continuation. Round 3 (W1 organize) adds the
 * reversible write tier: read/unread, flag, move to folder, create folder
 * — all optimistic with rollback, all confirmed via marginalia toasts.
 */

const PAGE_SIZE = 50;

/**
 * WP 2.11: the arrival diff — ids absent before AND unread accumulate
 * behind the in-list banner. Runs AFTER the move-echo filter (a moved
 * row's new id is not an arrival) and dedups across refreshes. Read
 * arrivals and the connect-time hello never count (the hello never
 * reaches a refresh at all). Pure + exported for the tests.
 */
export function diffArrivals(
  before: MessageSummary[],
  after: MessageSummary[],
  pending: string[],
): string[] {
  const beforeIds = new Set(before.map((m) => m.id));
  const arrivals = new Set(pending);
  for (const row of after) {
    if (!beforeIds.has(row.id) && row.read === false) arrivals.add(row.id);
  }
  return [...arrivals];
}

const DETAIL_CACHE_MAX = 24;
/** Mark a record as read this long after opening it (settings-gated). */
const MARK_READ_DELAY_MS = 900;
/** How long a moved row stays locally suppressed (IMAP echoes can linger). */
const MOVE_ECHO_MS = 20_000;
/** Talaria's own per-call chunk (the addon has no schema cap; 50 keeps
 *  each round-trip snappy on slow links). */
const UPDATE_CHUNK_SIZE = 50;

/**
 * WP 4.2: does a scoped mail event touch the register's current scope?
 * The client-side mirror of the sidecar's scopeOverlaps (journal-ready):
 * an unknown scope (no `changed`) and All mail overlap everything —
 * today's whole-scope behavior; otherwise folder equality or containment
 * (an account-root scope contains its folders). Pure + exported.
 */
export function eventOverlapsScope(
  changed: Array<{ accountId: string; folderPath: string }>,
  scopeFolder: string | null,
): boolean {
  if (!changed || changed.length === 0) return true;
  if (!scopeFolder) return true; // All mail
  const under = scopeFolder.endsWith("/") ? scopeFolder : `${scopeFolder}/`;
  return changed.some(
    (change) => change.folderPath === scopeFolder || change.folderPath.startsWith(under),
  );
}

/** WP 2.7: the inclusive anchor→target window over the loaded page, in
 *  page order. Pure + exported for the range-select tests. Missing ids
 *  degrade to the target alone (or nothing). */
export function rangeIds(messages: MessageSummary[], anchorId: string, targetId: string): string[] {
  const anchorIndex = messages.findIndex((m) => m.id === anchorId);
  const targetIndex = messages.findIndex((m) => m.id === targetId);
  if (targetIndex < 0) return [];
  if (anchorIndex < 0) return [targetId];
  const [from, to] = anchorIndex <= targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
  return messages.slice(from, to + 1).map((m) => m.id);
}

export const useMailStore = defineStore("mail", {
  state: () => ({
    messages: [] as MessageSummary[],
    totalMatches: 0,
    hasMore: false,
    pageSize: PAGE_SIZE,
    listLoading: false,
    listAppending: false,
    listError: null as string | null,
    /** The text of the search field; operators pass through verbatim. */
    searchText: "",
    unreadOnly: false,
    flaggedOnly: false,
    /** WP 1.1: full-text body search (Gloda; slower; needs a non-empty term). */
    bodySearch: false,
    /** WP 1.2: attachment type chip ("pdf" | "image"); null = off. Wins
     *  over body search — the addon refuses the combination. */
    attachmentType: null as "pdf" | "image" | null,
    /** WP 1.4: tag chip filter (label or key); null = off. */
    tagFilter: null as string | null,
    /** WP 1.3: the register's date scope; "default" = the recent 14-day view. */
    dateRange: "default" as DateRange,
    /** WP 1.3: honest "this answer may be partial" state for the footer. */
    listIncomplete: false,
    /** WP 1.5: entries (register rows) / senders / conversations modes. */
    listMode: "entries" as "entries" | "senders" | "conversations",
    /** Grouped rows for the senders/conversations modes (WP 1.5). */
    groupRows: [] as GroupRow[],
    /** Known tags for the chips + the tag picker (WP 1.4); grown at runtime
     *  from updateMessage warnings (the addon lists known tags there). */
    knownTags: ["Important", "Work", "Personal", "To Do", "Later"] as string[],
    /** WP 4.5: the honest count of the CURRENT query (countOnly), or null
     *  when the seam can't count. Never mixed with totalMatches. */
    matchCount: null as number | null,
    /** WP 4.5: the count's own generation counter — a slow countOnly from a
     *  query the user already left must never land (same pattern as
     *  refreshSeq, but a count landing must not cancel a list load). */
    matchCountSeq: 0,
    /** WP 4.5: batch apply in flight + its head-bar progress. */
    matchAllBusy: false,
    matchAllProgress: "" as string,

    selectedId: null as string | null,
    detailById: new Map<string, MessageDetail>(),
    detailOrder: [] as string[],
    detailLoading: false,
    /** Monotonic open counter: each select() claims one; async
     *  continuations refuse to touch state when a newer open superseded
     *  them (review fix, Greptile P1 — stuck-loading reader). */
    openSeq: 0,
    detailError: null as string | null,
    /** Body continuation state for truncated messages. */
    loadingMoreBody: false,
    bodyError: null as string | null,

    /** Derived attachment knowledge: filled whenever a full record passes
     *  through the caches (open message, preloaded neighbours, thread).
     *  true/false = known; missing = unknown (rows show nothing). */
    attachmentsKnown: new Map<string, boolean>(),

    /** The conversation panel under the record sheet. */
    threadSummaries: [] as MessageSummary[],
    threadDetails: new Map<string, MessageDetail>(),
    threadLoading: false,
    threadError: null as string | null,
    threadExpanded: false,

    /** Live SSE state — the folio in the top bar reads this. */
    lastMailEvent: null as MailEvent | null,
    lastMailEventAt: 0,
    /** WP 4.7: the sidecar feed's honest status, seeded by the `hello`
     *  event's poll cadence/error (mock mode: the demo hello announces its
     *  simulated cadence). Null = not announced yet — the UI hides it. */
    feedPollMs: null as number | null,
    feedPollError: null as string | null,

    /** Monotonic guard: responses of superseded queries are dropped, so a
     *  slow whole-register scan can never overwrite a fresher result. */
    refreshSeq: 0,

    refreshTimer: null as ReturnType<typeof setTimeout> | null,
    /** WP 2.1/2.11: the pending refresh's deadline — a later nudge never
     *  postpones an earlier scheduled refresh (scheduleRefresh). */
    refreshDeadline: 0,
    /** WP 2.1: set by setSearchText — the debounced refresh that lands it
     *  also commits the URL (/search?q=… or the folder path). SSE/move
     *  refreshes never set this, so history only gains search commits. */
    urlCommitPending: false,
    /** WP 2.11: arrived-but-not-yet-shown unread ids (the banner's count).
     *  Cleared by Show, by scrolling back to the top, or by j from the top. */
    pendingNewIds: [] as string[],

    /* ---- W1 organize (Round 3) ---- */
    /** Batch-selection mode: the register shows checkboxes, the head a bar. */
    selectMode: false,
    checkedIds: [] as string[],
    /** WP 2.7: the shift-range anchor — the last PLAIN check. Shift-clicks
     *  never move it (continuation semantics); exitSelectMode clears it. */
    selectAnchorId: null as string | null,
    /** Any write round-trip in flight (drives button spinners, re-entry guards). */
    writeBusy: false,
    /** The open-then-mark-read timer for the current selection. */
    markReadTimer: null as ReturnType<typeof setTimeout> | null,
    /** The rows the optimistic read-flip flipped (rolled back on every
     *  non-accepting exit — see armReadFlip/scheduleMarkRead). */
    markReadFlipped: [] as MessageSummary[],
    /** Bumped by every EXPLICIT read-state write (applyPatch with a read
     *  patch). The automatic mark-read binds the seq it was armed under and
     *  refuses to complete over a newer explicit write — the user's hand
     *  owns the flag from that moment (review fix). */
    readPatchSeq: 0,
    /** Bumped ONLY by the keyboard walk (App.vue's j/k/arrows →
     *  selectPrev/selectNext({ keyboard })). The register pane reads it to
     *  move DOM focus with the selection — clicks, the reader's prev/next
     *  buttons and background refreshes must never steal focus (review
     *  fix: focus was inferred from the selected index before). */
    keyboardWalk: 0,
    /** Rows moved out of a folder, suppressed until an IMAP echo settles:
     *  id → { until, to } — the row stays hidden while the register still
     *  shows it under its OLD folder. */
    pendingMoves: new Map<string, { until: number; to: string }>(),

    /* ---- Stage 2 ---- */
    /** Remote-image consent: message ids the user explicitly allowed this
     *  session (never persisted — consent is per message, per session). */
    remoteImagesAllowed: new Set<string>(),

    /* ---- WP 2.2/2.3: raw headers, one lazy entry per opened record ---- */
    headersById: new Map<string, MessageHeaders>(),
  }),

  getters: {
    selectedIndex(state): number {
      return state.messages.findIndex((m) => m.id === state.selectedId);
    },
    selectedSummary(state): MessageSummary | null {
      return state.messages.find((m) => m.id === state.selectedId) ?? null;
    },
    selectedDetail(state): MessageDetail | null {
      return state.selectedId ? (state.detailById.get(state.selectedId) ?? null) : null;
    },
    /** The conversation in chronological order, bodies when fetched. */
    thread(state): Array<{ summary: MessageSummary; detail: MessageDetail | null; isCurrent: boolean }> {
      return state.threadSummaries.map((summary) => ({
        summary,
        detail: state.threadDetails.get(summary.id) ?? null,
        isCurrent: summary.id === state.selectedId,
      }));
    },
    prevId(state): string | null {
      const index = state.messages.findIndex((m) => m.id === state.selectedId);
      return index > 0 ? (state.messages[index - 1]?.id ?? null) : null;
    },
    nextId(state): string | null {
      const index = state.messages.findIndex((m) => m.id === state.selectedId);
      return index >= 0 && index < state.messages.length - 1
        ? (state.messages[index + 1]?.id ?? null)
        : null;
    },
    scopeLabel(): string {
      const accounts = useAccountsStore();
      if (!accounts.scopeFolder) return "All mail";
      for (const folders of Object.values(accounts.foldersByAccount)) {
        const folder = folders.find((f) => f.path === accounts.scopeFolder);
        if (folder) return folder.name;
      }
      // WP 3.2: a virtual folder is scoped by its saved-search path.
      const saved = accounts.savedSearches.find((f) => f.path === accounts.scopeFolder);
      return saved?.name ?? "Folder";
    },
    /** Paperclip hint for a row: true/false when known, undefined when not. */
    derivedAttachments(state) {
      return (id: string): boolean | undefined => state.attachmentsKnown.get(id);
    },
    /** The backend carries a write tier (real sidecar post-W1, mock demo). */
    canOrganize(): boolean {
      return getBackend().updateMessages !== undefined;
    },
    /** WP 7.2: delete rides the always-enabled updateMessage trash flag —
     *  no probe needed; this SPA-side flag is the only gate for it. */
    canDelete(): boolean {
      return this.actionsVisible && getBackend().updateMessages !== undefined;
    },
    /** The combined switch: affordances show only when both gates are open. */
    actionsVisible(): boolean {
      return useSettingsStore().showActions && this.canOrganize;
    },
    /** The open record sits in a Drafts folder (the composer owns those). */
    selectedIsDraft(): boolean {
      const summary = this.selectedSummary;
      if (!summary) return false;
      return useAccountsStore().folderByPath(summary.folderPath)?.kind === "drafts";
    },
    checkedCount(state): number {
      return state.checkedIds.length;
    },
    /** WP 4.7: the quiet agate feed-status line ("live feed: 60 s poll"),
     *  or the degraded form ("feed degraded: <pollError> — retrying").
     *  Null when the feed never announced a cadence (hide, don't guess). */
    feedLine(state): string | null {
      if (state.feedPollError) return `feed degraded: ${state.feedPollError} — retrying`;
      if (state.feedPollMs !== null) return `live feed: ${Math.round(state.feedPollMs / 1000)} s poll`;
      return null;
    },
    /** The checked rows that are actually on the loaded pages. */
    checkedItems(state): MessageRef[] {
      const refs: MessageRef[] = [];
      for (const row of state.messages) {
        if (state.checkedIds.includes(row.id)) refs.push({ id: row.id, folderPath: row.folderPath });
      }
      return refs;
    },
    /**
     * The scope a TYPED query is implicitly filed under (Stage 2 search
     * scoping): All mail → null (the server skips Trash/Junk), Current
     * account → the account's root URI, Current folder → the rail's scope.
     * Untyped browsing keeps the rail's explicit scope untouched.
     */
    typedScopeFolder(state): string | null {
      const accounts = useAccountsStore();
      const settings = useSettingsStore();
      if (!state.searchText) return accounts.scopeFolder;
      switch (settings.searchScope) {
        case "account": {
          const root = accounts.accountRootPath(accounts.selectedAccountId);
          return root ?? null;
        }
        case "folder":
          return accounts.scopeFolder;
        default:
          return null;
      }
    },
    /** Human label of the effective typed scope — the chip next to results. */
    typedScopeLabel(state): string | null {
      const accounts = useAccountsStore();
      const settings = useSettingsStore();
      if (!state.searchText) return null;
      const scope = this.typedScopeFolder;
      if (!scope) return "All mail";
      for (const account of accounts.accounts) {
        const folders = accounts.foldersByAccount[account.id] ?? [];
        const root = accounts.accountRootPath(account.id);
        if (root && scope === root) return settings.accountLabel(account);
        const hit = folders.find((f) => f.path === scope);
        if (hit) return hit.name;
      }
      return "Folder";
    },
  },

  actions: {
    buildArgs(extra: { maxResults?: number; offset?: number }) {
      // Attachment filters win over body search (the addon refuses the
      // combination); group modes drop body search too.
      const attachmentActive = this.attachmentType !== null;
      return {
        text: this.searchText,
        unreadOnly: this.unreadOnly || undefined,
        flaggedOnly: this.flaggedOnly || undefined,
        // Typed queries carry the implicit Search-scope setting; untyped
        // browsing keeps the rail's explicit folder scope.
        scopeFolder: this.typedScopeFolder,
        searchBody: (!attachmentActive && this.listMode === "entries" && this.bodySearch) || undefined,
        attachmentType: this.attachmentType ?? undefined,
        tag: this.tagFilter ?? undefined,
        dateRange: this.dateRange !== "default" ? this.dateRange : undefined,
        groupBy:
          this.listMode === "senders"
            ? ("sender" as const)
            : this.listMode === "conversations"
              ? ("thread" as const)
              : undefined,
        ...extra,
      };
    },

    /** The one query branch point: entries page the register, group modes
     *  fill `groupRows` instead (messages stays empty so batch selection
     *  never sees group rows). */
    applyListResult(result: SearchResult, append: boolean) {
      if (result.groups) {
        this.groupRows = append ? [...this.groupRows, ...result.groups] : result.groups;
        if (!append) this.messages = [];
      } else {
        const incoming = this.filterHiddenAccounts(this.filterMoveEchoes(result.messages));
        // WP 2.11: diff AFTER the echo filter — a moved row's new id is
        // not an arrival; only new UNREAD rows accumulate behind the banner.
        this.pendingNewIds = diffArrivals(this.messages, incoming, this.pendingNewIds);
        this.messages = incoming;
        this.groupRows = [];
      }
      this.totalMatches = result.totalMatches;
      this.hasMore = result.hasMore;
      this.listIncomplete = result.incomplete === true;
      if (result.warning) useToastStore().err(`Note: ${result.warning}`);
    },

    /** WP 2.11: the register is consulted, never moved — Show (or reaching
     *  the top) is how arrivals present themselves. */
    clearPendingArrivals() {
      this.pendingNewIds = [];
    },

    async refresh() {
      const seq = ++this.refreshSeq;
      this.refreshTimer && clearTimeout(this.refreshTimer);
      // WP 2.1: a search commit lands its URL with the debounced refresh —
      // not per keystroke, and never from SSE/move/settle refreshes.
      if (this.urlCommitPending) {
        this.urlCommitPending = false;
        useUiStore().syncRoute("push", { messageId: undefined, viaMessage: undefined });
      }
      // WP 2.14: committed queries feed the suggestion ring (debounce
      // ghosts never persist — recording rides the committed refresh).
      if (this.searchText.trim()) useSearchesStore().recordRecent(this.searchText);
      this.listLoading = true;
      this.listError = null;
      try {
        const result = await getBackend().searchMessages(
          this.buildArgs({ maxResults: this.pageSize, offset: 0 }),
        );
        // A newer query superseded this one (search typing, SSE refresh) —
        // drop the stale page instead of clobbering the newer result.
        if (seq !== this.refreshSeq) return;
        this.applyListResult(result, false);
        // Keep the selection when the message survives the refresh; else drop it.
        if (this.selectedId && !this.messages.some((m) => m.id === this.selectedId) && !result.groups) {
          this.clearSelection();
        }
        // WP 2.12: a successful query decays the banner's failure count.
        useConnectionStore().noteSuccess();
        scheduleBootSnapshotPersist(); // keep the repeat-visit snapshot fresh
      } catch (cause) {
        if (seq !== this.refreshSeq) return;
        this.listError =
          cause instanceof Error ? cause.message : "The register page could not be loaded.";
        // WP 2.12: retryable failures feed the connection banner; an
        // access-session expiry is sticky and outranks the counter.
        if (isRetryableError(cause)) useConnectionStore().noteFailure();
        if (isSessionExpiredError(cause)) useConnectionStore().noteSessionExpired();
      } finally {
        if (seq === this.refreshSeq) {
          this.listLoading = false;
          this.listAppending = false;
        }
      }
    },

    async loadMore() {
      if (!this.hasMore || this.listLoading || this.listAppending) return;
      const seq = this.refreshSeq;
      this.listAppending = true;
      try {
        const result = await getBackend().searchMessages(
          this.buildArgs({
            maxResults: this.pageSize,
            offset: this.listMode === "entries" ? this.messages.length : this.groupRows.length,
          }),
        );
        if (seq !== this.refreshSeq) return; // superseded mid-flight
        if (result.groups) {
          const seen = new Set(this.groupRows.map((g) => `${g.kind}:${g.label}`));
          const fresh = result.groups.filter((g) => !seen.has(`${g.kind}:${g.label}`));
          this.groupRows.push(...fresh);
          this.totalMatches = result.totalMatches;
          this.hasMore = result.hasMore;
        } else {
          const seen = new Set(this.messages.map((m) => m.id));
          const fresh = this.filterHiddenAccounts(this.filterMoveEchoes(result.messages)).filter((m) => !seen.has(m.id));
          this.messages.push(...fresh);
          this.totalMatches = result.totalMatches;
          this.hasMore = result.hasMore;
        }
        if (result.warning) useToastStore().err(`Note: ${result.warning}`);
      } catch (cause) {
        if (seq !== this.refreshSeq) return;
        this.listError =
          cause instanceof Error ? cause.message : "Loading more entries failed.";
        this.hasMore = false;
      } finally {
        if (seq === this.refreshSeq) this.listAppending = false;
      }
    },

    setSearchText(text: string) {
      this.searchText = text;
      // The body-search chip requires a non-empty term — reset it with the
      // search (the addon refuses searchBody without a query).
      if (!text) this.bodySearch = false;
      // WP 2.1: the URL commits with the debounced refresh, not per keystroke.
      this.urlCommitPending = true;
      this.scheduleRefresh();
    },

    toggleUnreadFilter() {
      this.unreadOnly = !this.unreadOnly;
      void this.refresh();
    },

    toggleFlaggedFilter() {
      this.flaggedOnly = !this.flaggedOnly;
      void this.refresh();
    },

    /** WP 1.1: the "Full text" chip (needs a non-empty search term — the
     *  addon refuses searchBody without a query). */
    toggleBodySearch() {
      this.bodySearch = !this.bodySearch;
      this.scheduleRefresh();
    },

    /** WP 1.2: the attachment chips (PDF / images). Attachment filters win
     *  over body search — the addon refuses the combination; a one-time
     *  note says so. */
    toggleAttachmentType(type: "pdf" | "image") {
      this.attachmentType = this.attachmentType === type ? null : type;
      if (this.attachmentType && this.bodySearch) {
        this.bodySearch = false;
        useToastStore().err("Note: body search dropped — attachment filter replaces it.");
      }
      this.scheduleRefresh();
    },

    /** WP 1.4: the tag chip filter; an unknown tag is answered with the
     *  addon's warning (toasted by refresh) and matched as a raw keyword. */
    toggleTagFilter(tag: string) {
      this.tagFilter = this.tagFilter === tag ? null : tag;
      void this.refresh();
    },

    /** WP 1.5: the list-mode switch (entries / senders / conversations).
     *  Group rows are not messages, so selection state never survives. */
    setListMode(mode: "entries" | "senders" | "conversations") {
      if (this.listMode === mode) return;
      this.listMode = mode;
      this.exitSelectMode();
      this.clearSelection();
      void this.refresh();
    },

    /** Senders mode activation: re-run as a from:-scoped entries query. */
    openSender(label: string) {
      const address = label.match(/<([^>]+)>/)?.[1] ?? label.split(/\s+/).pop() ?? label;
      this.setListMode("entries");
      this.setSearchText(`from:${address}`);
    },

    /** Conversations mode activation: open the newest member's record. */
    openGroupLatest(row: GroupRow) {
      if (row.kind === "sender") {
        this.openSender(row.label);
        return;
      }
      void this.select(row.latestId);
    },

    /** WP 1.3: switch the register's date scope and refile the page. */
    setDateRange(range: DateRange) {
      this.dateRange = range;
      void this.refresh();
    },

    /** Debounce keystroke searches; SSE refreshes share the same path.
     *  A pending refresh is never postponed: if one is already scheduled
     *  for earlier, a later nudge (SSE poll, settle pass) keeps the
     *  earlier deadline — the user's query must not wait for the pipe. */
    scheduleRefresh(delay = 300) {
      const deadline = Date.now() + delay;
      if (this.refreshTimer && this.refreshDeadline <= deadline) return;
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshDeadline = deadline;
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = null;
        this.refreshDeadline = 0;
        void this.refresh();
      }, delay);
    },

    /** One-shot extra refresh that does NOT clear the debounce timer (used
     *  after moves, so a settle pass can't be swallowed by scheduleRefresh). */
    scheduleSettleRefresh(delay: number) {
      setTimeout(() => {
        if (this.listLoading || this.listAppending) return;
        void this.refresh();
      }, delay);
    },

    async select(id: string, via?: MessageSummary, opts: { route?: "push" | "replace" | "none"; keyboard?: boolean } = {}) {      if (this.selectedId === id) return;
      const previous = this.selectedId;
      // Ownership token for this open: every async continuation (fetch,
      // catch, finally) below refuses to touch state if a newer open (or a
      // cached open) superseded it (review fix, Greptile P1 — a stale
      // fetch's finally skipped clearing detailLoading, wedging the reader
      // on the skeleton while a cached message showed).
      const open = ++this.openSeq;
      this.cancelMarkRead(); // a new selection abandons the previous open's timer
      this.selectedId = id;
      if (opts.keyboard) this.keyboardWalk++; // the ONLY focus-carrying signal (see MessageListPane)
      this.detailError = null;
      this.bodyError = null;
      this.resetThread();
      // Second edition: the optimistic read-flip fires BEFORE the fetch —
      // an unread row reads as read instantly; every failure path below
      // rolls it back via cancelMarkRead.
      this.armReadFlip(id);
      // WP 2.1: the URL follows the open record — push by default, replace
      // on prev/next walks (no history spam), "none" when a popstate or
      // boot restore applied the route itself.
      const route = opts.route ?? "push";
      if (route !== "none") {
        const folderPath =
          this.messages.find((m) => m.id === id)?.folderPath
          ?? this.fromGroupRow(id)?.folderPath
          ?? via?.folderPath
          ?? this.detailById.get(id)?.folderPath
          ?? null;
        if (folderPath) useUiStore().syncRoute(route, { messageId: id, folderPath });
      }
      if (!this.detailById.has(id)) {
        // The register (entries), a group row (conversations mode) or an
        // explicit ref (digest popover) may be the referrer.
        const summary = this.messages.find((m) => m.id === id)
          ?? this.fromGroupRow(id)
          ?? via
          ?? null;
        if (!summary) return;
        this.detailLoading = true;
        try {
          const detail = await getBackend().getMessage(summary.id, summary.folderPath);
          this.cacheDetail(this.withFolderPath(detail, summary.folderPath));
          // Preload the neighbours so prev/next flips are instant (raise from
          // the vertical-feed challenger: the next record is one flip away).
          void this.preloadNeighbours(summary.id);
        } catch (cause) {
          // A stale open's FAILURE must not hijack the newer selection
          // (review fix): no error line, no route revert, no flip rollback —
          // the newer open owns all of that state now.
          if (this.selectedId !== id) return;
          this.detailError =
            cause instanceof BackendError || cause instanceof Error
              ? cause.message
              : "Opening the record failed.";
          this.selectedId = previous;
          // URL and selection must agree (review fix): the deep link was
          // already pushed for the record that failed to open — replace it
          // with the reverted selection (the plain list when nothing was
          // selected before).
          useUiStore().syncRoute("replace");
          this.cancelMarkRead(); // the open failed — the flip rolls back
          return;
        } finally {
          // detailLoading belongs to the LATEST open (openSeq) — a stale
          // fetch never clears the newer open's flag, and the latest open
          // always clears its own (review fix, Greptile P1).
          if (this.openSeq === open) this.detailLoading = false;
        }
        // Stale open: the fetch landed for an open the user abandoned —
        // the cached detail stays (prefetch value), but the read handling
        // below belongs to the newer selection (review fix: abandoned
        // records must never get marked read).
        if (this.selectedId !== id) return;
      } else {
        // A cached answer never shows a skeleton: clear a stale in-flight
        // flag left by a superseded open (review fix, Greptile P1).
        this.detailLoading = false;
        void this.preloadNeighbours(id);
      }
      // Drafts are the composer's material, not reading material: no
      // mark-as-read on open, no conversation panel.
      if (this.selectedIsDraft) {
        this.cancelMarkRead();
        return;
      }
      this.scheduleMarkRead(id);
      void this.loadThread();
      // WP 2.2: the raw headers trail the open (one lazy call per record);
      // failures stay silent — the headers viewer simply doesn't appear.
      void this.loadHeaders(id, via ?? this.fromGroupRow(id) ?? undefined);
    },

    /** Prefetch on intent (second edition): a row hover/focus fires the
     *  detail fetch into the cache without selecting — opening a
     *  prefetched record is instant. Silent by contract: a failed prefetch
     *  means nothing, the real open fetches (and reports) honestly. */
    async prefetch(row: MessageRef) {
      if (this.detailById.has(row.id) || this.selectedId === row.id || this.writeBusy) return;
      try {
        const detail = await getBackend().getMessage(row.id, row.folderPath);
        this.cacheDetail(this.withFolderPath(detail, row.folderPath));
      } catch {
        /* nothing owed — the open path owns the error surface */
      }
    },

    /** Fire-and-forget headers fetch (List-Unsubscribe + raw viewer). */
    async loadHeaders(id: string, via?: MessageSummary) {
      const backend = getBackend();
      if (typeof backend.getMessageHeaders !== "function" || this.headersById.has(id)) return;
      const summary = this.messages.find((m) => m.id === id)
        ?? this.fromGroupRow(id)
        ?? via;
      if (!summary) return;
      try {
        this.headersById.set(id, await backend.getMessageHeaders(id, summary.folderPath));
      } catch {
        /* an errored headers read renders nothing — never a lie */
      }
    },

    headersFor(id: string | null): MessageHeaders | undefined {
      return id ? this.headersById.get(id) : undefined;
    },

    /* ---- W1 organize (Round 3): mark-as-read on open ---- */

    /** The optimistic read-flip (second edition): the opened row READS as
     *  read the moment it opens — the perceived-speed win. All gates
     *  (actions visible, actually unread, not a draft, per-account
     *  mark-on-open pref) are checked synchronously; the WRITE still waits
     *  for the dwell delay in scheduleMarkRead. Every exit path rolls the
     *  flip back honestly — a row never stays visually read that the
     *  backend did not accept. */
    armReadFlip(id: string) {
      const settings = useSettingsStore();
      const accounts = useAccountsStore();
      const summary = this.messages.find((m) => m.id === id);
      if (!summary || summary.read) return;
      if (!this.actionsVisible) return;
      if (accounts.folderByPath(summary.folderPath)?.kind === "drafts") return;
      if (!settings.markReadOnOpenFor(accounts.accountOfFolder(summary.folderPath))) return;
      this.markReadFlipped = this.rowsById(id).filter((row) => !row.read);
      for (const row of this.markReadFlipped) row.read = true;
    },

    /** Arm the delayed mark-as-read write for the opened record. If the
     *  optimistic flip hasn't happened yet (this is the only entry point —
     *  the unit-tested seam), it flips here under the same gates. The addon
     *  is stateless — "accepted" is not durability; the next folder refresh
     *  reconciles. A refused write rolls the flip back silently (the entry
     *  returns to unread; the honest state wins).
     *
     *  OWNERSHIP (review fix — CodeRabbit major + two Greptile P1s): the
     *  write binds to THIS open operation — the selection snapshot, the
     *  flip rows it armed, and the record it serves. A selection that moved
     *  on cancels (and un-flips) via cancelMarkRead; the fired timer
     *  re-verifies ownership before writing, so an abandoned open can never
     *  mark a record read, and an explicit read write (readPatchSeq) always
     *  outranks the automatic one. */
    scheduleMarkRead(id: string) {
      // A stale open's fetch must not arm (or re-arm) an auto-read for a
      // record the user has since abandoned (review fix, Greptile P1 —
      // "Abandoned emails get marked read").
      if (this.selectedId !== id) return;
      if (!this.actionsVisible || this.markReadFlipped.length === 0) this.armReadFlip(id);
      if (!this.actionsVisible || this.markReadFlipped.length === 0) return;
      if (this.markReadTimer) clearTimeout(this.markReadTimer); // one live auto-read at a time
      const owner = this.selectedId;
      const seq = this.readPatchSeq;
      const rows = [...this.markReadFlipped];
      const target = this.messages.find((m) => m.id === id) ?? this.selectedSummary ?? null;
      this.markReadTimer = setTimeout(async () => {
        this.markReadTimer = null;
        // the write now owns the flip — a later cancel must not un-flip it
        this.markReadFlipped = [];
        if (this.selectedId !== owner) return; // stale — the newer cancel already un-flipped
        if (!target) {
          for (const row of rows) row.read = false;
          return;
        }
        if (this.readPatchSeq !== seq) return; // an explicit read write happened meanwhile
        // NOTE: target.read is true by now — that is OUR OWN optimistic
        // flip, not a reason to skip the write. (cancelMarkRead is the path
        // that undoes a flip whose open was abandoned; reaching a fired
        // timer means the open held.)
        const backend = getBackend();
        if (typeof backend.updateMessages !== "function") {
          for (const row of rows) row.read = false;
          return;
        }
        try {
          const result = await backend.updateMessages([{ id: target.id, folderPath: target.folderPath }], { read: true });
          if (result.notFound.length > 0) {
            // gone or moved between open and write — un-flip honestly
            // (unless an explicit read write owns the rows now)
            if (this.readPatchSeq === seq) for (const row of rows) row.read = false;
          } else if (this.readPatchSeq === seq) {
            // Reconcile the CURRENT copies at write time (review fix): a
            // thread load or register replacement that landed after the
            // flip carries its own unread row object — the success updates
            // it through rowsById, and a later refresh cannot undo this.
            for (const row of this.rowsById(target.id)) row.read = true;
          }
          void useAccountsStore().refreshUnread();
        } catch {
          if (this.readPatchSeq === seq) for (const row of rows) row.read = false;
        }
      }, MARK_READ_DELAY_MS);
    },

    cancelMarkRead() {
      if (this.markReadTimer) {
        clearTimeout(this.markReadTimer);
        this.markReadTimer = null;
      }
      // an abandoned open un-flips — the write never happened
      if (this.markReadFlipped.length > 0) {
        for (const row of this.markReadFlipped) row.read = false;
        this.markReadFlipped = [];
      }
    },

    resetThread() {
      this.threadSummaries = [];
      this.threadDetails = new Map();
      this.threadError = null;
      this.threadExpanded = false;
    },

    /** getMessage answers carry no folderPath — always pair a record with
     *  the folder path of the summary it was opened from. */
    withFolderPath(detail: MessageDetail, fallback: string): MessageDetail {
      return detail.folderPath ? detail : { ...detail, folderPath: fallback };
    },

    /** A minimal ref for a group row's newest member (conversations mode:
     *  the register carries no message rows to find it in). */
    fromGroupRow(id: string): MessageSummary | null {
      const group = this.groupRows.find((g) => g.latestId === id);
      if (!group) return null;
      return {
        id,
        folderPath: group.latestFolderPath,
        subject: group.kind === "thread" ? group.label : group.detail,
        author: group.kind === "thread" ? group.detail : group.label,
        recipients: "",
        ccList: "",
        date: group.latestDate,
        read: group.unread === 0,
        flagged: false,
        tags: [],
        preview: "",
      };
    },

    /** Load the conversation the selected message belongs to. */
    async loadThread() {
      const detail = this.selectedDetail;
      if (!detail) return;
      const summary = this.selectedSummary;
      const folderPath = summary?.folderPath || detail.folderPath;
      this.threadLoading = true;
      this.threadError = null;
      try {
        const result = await getBackend().getThread(detail.id, folderPath);
        if (this.selectedId !== detail.id) return; // selection moved on meanwhile
        this.threadSummaries = result.messages;
        if (result.messages.length > 1) {
          const missing = result.messages
            .filter((m) => !this.threadDetails.has(m.id) && !this.detailById.has(m.id))
            .map((m) => ({ id: m.id, folderPath: m.folderPath }));
          if (missing.length > 0) {
            const details = await getBackend().getMessages(missing);
            for (const d of details) {
              this.threadDetails.set(d.id, d);
              this.noteAttachments(d);
            }
          }
          // Reuse already-cached details (selected + preloaded neighbours).
          for (const m of result.messages) {
            const cached = this.detailById.get(m.id);
            if (cached && !this.threadDetails.has(m.id)) this.threadDetails.set(m.id, cached);
          }
        }
      } catch (cause) {
        this.threadError =
          cause instanceof Error ? cause.message : "The conversation could not be loaded.";
      } finally {
        this.threadLoading = false;
      }
    },

    toggleThreadExpanded() {
      this.threadExpanded = !this.threadExpanded;
    },

    async preloadNeighbours(id: string) {
      const index = this.messages.findIndex((m) => m.id === id);
      for (const offset of [-1, 1]) {
        const neighbour = this.messages[index + offset];
        if (neighbour && !this.detailById.has(neighbour.id)) {
          try {
            const detail = await getBackend().getMessage(neighbour.id, neighbour.folderPath);
            this.cacheDetail(this.withFolderPath(detail, neighbour.folderPath));
          } catch {
            /* preload failures are silent — the row loads on demand */
          }
        }
      }
    },

    noteAttachments(detail: MessageDetail) {
      this.attachmentsKnown.set(detail.id, detail.attachments.length > 0);
    },

    cacheDetail(detail: MessageDetail) {
      this.detailById.set(detail.id, detail);
      if (!this.detailOrder.includes(detail.id)) this.detailOrder.push(detail.id);
      while (this.detailOrder.length > DETAIL_CACHE_MAX) {
        const evicted = this.detailOrder.shift();
        if (evicted && evicted !== this.selectedId) this.detailById.delete(evicted);
      }
      this.noteAttachments(detail);
    },

    /** Fetch the rest of a truncated body via `bodyOffset` paging and splice
     *  it into the cached record — no full refetch needed. */
    async loadMoreBody() {
      const detail = this.selectedDetail;
      if (!detail || !detail.bodyTruncated || this.loadingMoreBody) return;
      this.loadingMoreBody = true;
      this.bodyError = null;
      try {
        const backend = getBackend();
        const summary = this.selectedSummary;
        const folderPath = summary?.folderPath || detail.folderPath;
        let body = detail.body;
        let next: number | undefined = detail.nextBodyOffset;
        let truncated: boolean = detail.bodyTruncated;
        let guard = 0;
        while (truncated && next && guard++ < 20) {
          const chunk: BodyChunk = await backend.getMessageBodyChunk(detail.id, folderPath, next);
          body += chunk.text;
          next = chunk.nextBodyOffset;
          truncated = chunk.bodyTruncated;
        }
        this.cacheDetail({ ...detail, body, bodyTruncated: truncated, nextBodyOffset: next });
      } catch {
        this.bodyError = "Loading the rest of this record failed.";
      } finally {
        this.loadingMoreBody = false;
      }
    },

    selectPrev(opts: { keyboard?: boolean } = {}) {
      const prev = this.prevId;
      // WP 2.1: walking prev/next replaces the entry — history keeps the
      // step before the first open, not every j/k.
      if (prev) void this.select(prev, undefined, { route: "replace", keyboard: opts.keyboard });
    },
    selectNext(opts: { keyboard?: boolean } = {}) {
      const next = this.nextId;
      if (next) void this.select(next, undefined, { route: "replace", keyboard: opts.keyboard });
    },
    clearSelection() {
      this.cancelMarkRead();
      this.selectedId = null;
      // WP 2.1: keep the URL honest (replace — Escape is not a navigation).
      useUiStore().syncRoute("replace", { messageId: undefined, viaMessage: undefined });
    },

    /* ---- W1 organize (Round 3): the reversible write tier ---- */

    /**
     * Drop rows the server still echoes under their OLD folder shortly
     * after a move (IMAP copies settle asynchronously). A row that already
     * shows up under its new home is kept.
     */
    filterMoveEchoes(rows: MessageSummary[]): MessageSummary[] {
      if (this.pendingMoves.size === 0) return rows;
      const now = Date.now();
      for (const [id, entry] of this.pendingMoves) {
        if (entry.until < now) this.pendingMoves.delete(id);
      }
      if (this.pendingMoves.size === 0) return rows;
      return rows.filter((m) => {
        const pending = this.pendingMoves.get(m.id);
        return !pending || m.folderPath === pending.to;
      });
    },

    /** Optimistic read/unread change with rollback; confirms via toast
     *  unless silent (mark-as-read-on-open degrades quietly). */
    async setRead(items: MessageRef[], read: boolean, opts: { silent?: boolean } = {}) {
      await this.applyPatch(items, { read }, opts, read ? "Marked read" : "Marked unread");
    },

    /** Optimistic flag change with rollback (confirmation-free: reversible). */
    async setFlagged(items: MessageRef[], flagged: boolean) {
      await this.applyPatch(items, { flagged }, {}, flagged ? "Flagged" : "Flag cleared");
    },

    /** WP 4.1: optimistic tag add/remove with rollback; the addon's
     *  known-tags warning surfaces via the same path. */
    async setTags(items: MessageRef[], change: { add?: string[]; remove?: string[] }, okLabel = "Tags updated") {
      await this.applyPatch(items, { addTags: change.add, removeTags: change.remove }, {}, okLabel);
    },

    /** Shared optimistic patch: flip rows (and the open record's summaries)
     *  immediately, then settle with the backend; any failure restores the
     *  previous values and reports via toast. */
    async applyPatch(
      items: MessageRef[],
      patch: { read?: boolean; flagged?: boolean; addTags?: string[]; removeTags?: string[] },
      opts: { silent?: boolean },
      okLabel: string,
    ) {
      const backend = getBackend();
      // An explicit read-state write cancels the pending automatic mark-read
      // (review fix, Greptile P1): from this moment the user's hand owns the
      // flag — the auto-read must never overwrite an explicit mark-unread
      // that lands inside the 900 ms dwell. Cancel BEFORE the busy gate so
      // even a refused patch retires the timer.
      if (patch.read !== undefined && this.markReadTimer !== null) {
        // An explicit read write cancels the pending automatic mark-read —
        // but ONLY when the write touches the open message itself (review
        // fix, Greptile P1 — "Other rows cancel automatic read"): marking a
        // different row during the dwell must not cancel the record the
        // user is actually reading.
        const touchesOpen = items.some((item) => item.id === this.selectedId);
        if (touchesOpen) {
          this.readPatchSeq++;
          this.cancelMarkRead();
        }
      }
      if (!backend.updateMessages || items.length === 0 || this.writeBusy) return;
      const toast = useToastStore();
      // Capture + optimistic flip on every visible copy of each row — the
      // register/thread summaries AND the cached record sheets (the reader's
      // tag chips render from the detail).
      const before: Array<{ row: MessageSummary; read: boolean; flagged: boolean; tags: string[] }> = [];
      const beforeDetails: Array<{ detail: MessageDetail; tags: string[] }> = [];
      for (const item of items) {
        const detail = this.detailById.get(item.id) ?? this.threadDetails.get(item.id);
        if (detail) beforeDetails.push({ detail, tags: [...detail.tags] });
        for (const row of this.rowsById(item.id)) {
          before.push({ row, read: row.read, flagged: row.flagged, tags: [...row.tags] });
          if (patch.read !== undefined) row.read = patch.read;
          if (patch.flagged !== undefined) row.flagged = patch.flagged;
          if (patch.addTags?.length || patch.removeTags?.length) {
            const tags = new Set(row.tags);
            for (const tag of patch.addTags ?? []) tags.add(tag);
            for (const tag of patch.removeTags ?? []) tags.delete(tag);
            row.tags = [...tags];
          }
        }
      }
      for (const entry of beforeDetails) {
        if (patch.addTags?.length || patch.removeTags?.length) {
          const tags = new Set(entry.detail.tags);
          for (const tag of patch.addTags ?? []) tags.add(tag);
          for (const tag of patch.removeTags ?? []) tags.delete(tag);
          entry.detail.tags = [...tags];
        }
      }
      this.writeBusy = true;
      try {
        const result = await backend.updateMessages(items, patch);
        if (result.notFound.length > 0 && !opts.silent) {
          toast.ok(`${okLabel} · ${result.notFound.length} of ${items.length} not found (already moved?)`);
        } else if (!opts.silent) {
          toast.ok(items.length > 1 ? `${okLabel} · ${result.updated}` : okLabel);
        }
        if (result.warning) {
          toast.err(`Note: ${result.warning}`);
          // Session-cache growth: anything the seam just applied is by
          // definition a known tag on this account — the picker offers it.
          const known = new Set(this.knownTags);
          let grew = false;
          for (const tag of [...(patch.addTags ?? [])]) {
            if (!known.has(tag)) {
              known.add(tag);
              grew = true;
            }
          }
          if (grew) this.knownTags = [...known];
        }
        void useAccountsStore().refreshUnread();
      } catch (cause) {
        for (const entry of before) {
          entry.row.read = entry.read;
          entry.row.flagged = entry.flagged;
          entry.row.tags = entry.tags;
        }
        for (const entry of beforeDetails) {
          entry.detail.tags = entry.tags;
        }
        if (!opts.silent) {
          toast.err(cause instanceof Error ? cause.message : "The change was rolled back.");
        }
      } finally {
        this.writeBusy = false;
      }
    },

    /**
     * Drop rows filed under a hidden account (Stage 2 per-account
     * visibility — client-side filtering; the backend keeps indexing the
     * account, so a folder-scoped refresh is still authoritative).
     */
    filterHiddenAccounts(rows: MessageSummary[]): MessageSummary[] {
      const accounts = useAccountsStore();
      if (!accounts.hasHiddenAccounts) return rows;
      return rows.filter((m) => accounts.accountOfFolder(m.folderPath) !== null);
    },

    /** Select the first unread row (keyboard j/k with no selection, phone). */
    selectFirstUnread(): boolean {
      const target = this.messages.find((m) => !m.read) ?? this.messages[0];
      if (!target) return false;
      void this.select(target.id);
      return true;
    },

    /* ---- Stage 2: remote-image consent ---- */

    /** The open message may render remote images for the rest of the session. */
    allowRemoteImages(id: string) {
      this.remoteImagesAllowed.add(id);
    },

    remoteImagesAllowedFor(id: string | null): boolean {
      return id !== null && this.remoteImagesAllowed.has(id);
    },

    /** Every visible copy of a row: the register, the thread panel. */
    rowsById(id: string): MessageSummary[] {
      const rows: MessageSummary[] = [];
      const main = this.messages.find((m) => m.id === id);
      if (main) rows.push(main);
      const thread = this.threadSummaries.find((m) => m.id === id);
      if (thread) rows.push(thread);
      return rows;
    },

    /**
     * Move entries to a folder: optimistic removal from the register (with
     * a local echo-suppression window), refresh + tally on success,
     * re-insert + refresh on failure. No confirmation dialog — the picker
     * click IS the confirmation, and moves are reversible. WP 4.4: the
     * settled slip carries an Undo action (7 s) unless the caller declines
     * (the composer's discard is final by design).
     */
    async moveTo(items: MessageRef[], target: Folder, opts: { undoable?: boolean } = {}) {
      const backend = getBackend();
      if (!backend.updateMessages || items.length === 0 || this.writeBusy) return;
      const toast = useToastStore();
      const moving = new Set(items.map((i) => i.id));
      if (this.selectedId && moving.has(this.selectedId)) this.clearSelection();
      if (this.selectMode) this.exitSelectMode();

      // Optimistic removal (descending so the captured indexes stay valid).
      const originals: Array<{ index: number; row: MessageSummary }> = [];
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const row = this.messages[i]!;
        if (moving.has(row.id) && row.folderPath !== target.path) {
          originals.push({ index: i, row });
          this.messages.splice(i, 1);
        }
      }
      for (const item of items) {
        if (!originals.some((o) => o.row.id === item.id)) continue;
        this.pendingMoves.set(item.id, { until: Date.now() + MOVE_ECHO_MS, to: target.path });
      }
      this.totalMatches = Math.max(0, this.totalMatches - originals.length);

      // WP 4.4: the origin folder per moved id — the undo map.
      const origins = new Map<string, string>();
      for (const item of items) {
        const origin = items.find((i) => i.id === item.id)?.folderPath;
        if (origin) origins.set(item.id, origin);
      }

      this.writeBusy = true;
      try {
        const result = await backend.updateMessages(items, { moveTo: target.path });
        const moved = result.updated - result.notFound.length;
        if (moved > 0) {
          // WP 4.5: the moved bodies are stale in the offline cache —
          // evicted by id (the captured ids are what the cache holds).
          void evictMessageCache(items.map((item) => item.id));
          const label = `Filed ${moved > 1 ? `${moved} entries` : "entry"} under ${target.name}`;
          if (opts.undoable === false) {
            toast.ok(label);
          } else {
            toast.okWithAction(label, { label: "Undo", run: () => this.undoMove(origins, target.path) });
          }
        }
        if (result.notFound.length > 0) {
          toast.err(`${result.notFound.length} not found — already moved?`);
        }
        if (result.warning) toast.err(`Note: ${result.warning}`);
      } catch (cause) {
        // Roll back: re-insert at the captured positions (ascending).
        for (const { index, row } of originals.reverse()) {
          this.messages.splice(index, 0, row);
        }
        this.totalMatches += originals.length;
        for (const item of items) this.pendingMoves.delete(item.id);
        toast.err(cause instanceof Error ? cause.message : "The move was rolled back.");
      } finally {
        this.writeBusy = false;
      }
      // Resync with the server's view (IMAP moves settle asynchronously) and
      // refresh the tallies — both flow through refreshSeq, so a pending
      // user query still wins. IMAP copies can take tens of seconds to land
      // (and arrive under a NEW message id), so two settle passes catch the
      // server's view without the user doing anything.
      void this.refresh();
      this.scheduleRefresh(5_000);
      this.scheduleSettleRefresh(20_000);
      void useAccountsStore().refreshUnread();
    },

    /**
     * WP 4.4: undo the last move — re-file the touched ids from the
     * destination back to their origin folders. The moved ids are the
     * CAPTURED ids (IMAP copies settle under new ids; the captured ones
     * still point at the rows we moved). pendingMoves entries for the
     * destination are deleted, else the 20 s echo suppression would hide
     * the restored rows. Failure toasts honestly and leaves rows moved.
     */
    async undoMove(origins: Map<string, string>, movedTo: string) {
      const backend = getBackend();
      if (!backend.updateMessages) return;
      const toast = useToastStore();
      // Group by origin folder (updateMessage takes one folderPath per call).
      const byOrigin = new Map<string, string[]>();
      for (const [id, origin] of origins) {
        if (!origin) continue;
        const ids = byOrigin.get(origin) ?? [];
        if (!ids.includes(id)) ids.push(id);
        byOrigin.set(origin, ids);
      }
      this.writeBusy = true;
      try {
        for (const [origin, ids] of byOrigin) {
          await backend.updateMessages(
            ids.map((id) => ({ id, folderPath: movedTo })),
            { moveTo: origin },
          );
          for (const id of ids) {
            this.pendingMoves.delete(id);
          }
        }
        // WP 4.5: the restored bodies re-validate under their origins —
        // evict so the next open re-reads.
        void evictMessageCache([...origins.keys()]);
        toast.ok("Move undone");
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : "The undo failed — the entries stay where they are.");
      } finally {
        this.writeBusy = false;
      }
      void this.refresh();
      this.scheduleRefresh(5_000);
      this.scheduleSettleRefresh(20_000);
      void useAccountsStore().refreshUnread();
    },

    /** WP 2.10: file the entries into their account's Archive — one move
     *  per distinct archive, the proven moveTo path wholesale. An account
     *  without an Archive answers with the honest error toast; mixed
     *  batches move what can move and say what stayed. */
    async archiveItems(items: MessageRef[]) {
      const accounts = useAccountsStore();
      const toast = useToastStore();
      if (!this.actionsVisible || items.length === 0 || this.writeBusy) return;
      const byArchive = new Map<string, { folder: Folder; batch: MessageRef[] }>();
      const missing: MessageRef[] = [];
      for (const item of items) {
        const archive = accounts.archiveOfFolderPath(item.folderPath);
        if (!archive) {
          missing.push(item);
          continue;
        }
        const entry = byArchive.get(archive.path) ?? { folder: archive, batch: [] };
        entry.batch.push(item);
        byArchive.set(archive.path, entry);
      }
      if (missing.length === items.length) {
        toast.err("No Archive folder in this account — file it in Thunderbird.");
        return;
      }
      for (const { folder, batch } of byArchive.values()) {
        await this.moveTo(batch, folder);
      }
      if (missing.length > 0) {
        toast.err(
          `No Archive folder for ${missing.length} of ${items.length} — those ${missing.length === 1 ? "entry stays" : "entries stay"} where they are.`,
        );
      }
    },

    /* ---- WP 7.2: delete to Trash (rides the always-enabled trash flag) ---- */

    /**
     * Delete entries: Trash semantics via updateMessage { trash: true } —
     * moved to Trash, recoverable via the Discarded section and the undo
     * slip. Optimistic removal mirroring moveTo, with the same echo
     * suppression and settle passes. Refused inside the Discarded scopes
     * (WP 1.7): permanence there belongs to WP 7.3's explicit dialog.
     */
    async deleteItems(items: MessageRef[], opts: { undoable?: boolean } = {}) {
      const backend = getBackend();
      const accounts = useAccountsStore();
      if (!backend.updateMessages || items.length === 0 || this.writeBusy) return;
      if (accounts.scopeIsDiscarded) return;
      const toast = useToastStore();
      const accountsOf = items.map((item) => ({ item, trash: accounts.trashOfFolderPath(item.folderPath) }));
      const unknownTrash = accountsOf.filter((entry) => !entry.trash);
      if (unknownTrash.length === items.length) {
        toast.err("This account's Trash folder is unknown — delete it in Thunderbird.");
        return;
      }
      const deleting = new Set(items.map((i) => i.id));
      if (this.selectedId && deleting.has(this.selectedId)) this.clearSelection();
      if (this.selectMode) this.exitSelectMode();

      // Optimistic removal (descending so the captured indexes stay valid).
      const originals: Array<{ index: number; row: MessageSummary }> = [];
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const row = this.messages[i]!;
        if (deleting.has(row.id) && row.folderPath !== accountsOf.find((e) => e.item.id === row.id)?.trash?.path) {
          originals.push({ index: i, row });
          this.messages.splice(i, 1);
        }
      }
      const sentToTrash: MessageRef[] = [];
      const origins = new Map<string, string>();
      for (const entry of accountsOf) {
        if (!entry.trash) continue;
        sentToTrash.push(entry.item);
        origins.set(entry.item.id, entry.item.folderPath);
        this.pendingMoves.set(entry.item.id, { until: Date.now() + MOVE_ECHO_MS, to: entry.trash.path });
      }
      this.totalMatches = Math.max(0, this.totalMatches - originals.length);

      this.writeBusy = true;
      try {
        const result = await backend.updateMessages(sentToTrash, { trash: true });
        const deleted = result.updated - result.notFound.length;
        if (deleted > 0) {
          // WP 4.5: deleted bodies are stale in the offline cache.
          void evictMessageCache(sentToTrash.map((item) => item.id));
          const label = `Deleted ${deleted > 1 ? `${deleted} entries` : "entry"}`;
          if (opts.undoable === false) {
            toast.ok(label);
          } else {
            toast.okWithAction(label, { label: "Undo", run: () => this.undoDelete(origins) });
          }
        }
        if (result.notFound.length > 0) {
          toast.err(`${result.notFound.length} not found — already moved?`);
        }
        if (result.warning) toast.err(`Note: ${result.warning}`);
      } catch (cause) {
        for (const { index, row } of originals.reverse()) {
          this.messages.splice(index, 0, row);
        }
        this.totalMatches += originals.length;
        for (const item of items) this.pendingMoves.delete(item.id);
        toast.err(cause instanceof Error ? cause.message : "The delete was rolled back.");
      } finally {
        this.writeBusy = false;
      }
      // Same settle discipline as a move: IMAP deletes settle asynchronously.
      void this.refresh();
      this.scheduleRefresh(5_000);
      this.scheduleSettleRefresh(20_000);
      void accounts.refreshUnread();
    },

    /** WP 7.2 undo: re-file the deleted ids from Trash back to their origin
     *  folders (plain moveTo — the Trash copy is the source of truth). */
    async undoDelete(origins: Map<string, string>) {
      const backend = getBackend();
      const accounts = useAccountsStore();
      if (!backend.updateMessages) return;
      const toast = useToastStore();
      const byOrigin = new Map<string, string[]>();
      for (const [id, origin] of origins) {
        if (!origin) continue;
        const trash = accounts.trashOfFolderPath(origin);
        if (!trash) continue;
        const ids = byOrigin.get(`${trash.path}\n${origin}`) ?? [];
        if (!ids.includes(id)) ids.push(id);
        byOrigin.set(`${trash.path}\n${origin}`, ids);
      }
      this.writeBusy = true;
      try {
        for (const [key, ids] of byOrigin) {
          const [trashPath, origin] = key.split("\n");
          await backend.updateMessages(
            ids.map((id) => ({ id, folderPath: trashPath! })),
            { moveTo: origin! },
          );
          for (const id of ids) this.pendingMoves.delete(id);
        }
        // WP 4.5: the restored bodies re-validate under their origins.
        void evictMessageCache([...origins.keys()]);
        toast.ok("Delete undone");
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : "The undo failed — the entries stay in Trash.");
      } finally {
        this.writeBusy = false;
      }
      void this.refresh();
      this.scheduleRefresh(5_000);
      this.scheduleSettleRefresh(20_000);
      void accounts.refreshUnread();
    },

    /** Create a folder inline from the move picker; the tree refetches and
     *  the folder appears once the server confirms (null path = pending). */
    async createFolderUnder(parentPath: string, name: string): Promise<boolean> {
      const backend = getBackend();
      if (!backend.createFolder || this.writeBusy) return false;
      const toast = useToastStore();
      const trimmed = name.trim();
      if (!trimmed) return false;
      this.writeBusy = true;
      try {
        const result = await backend.createFolder(parentPath, trimmed);
        await useAccountsStore().loadFolders();
        toast.ok(
          result.path
            ? `Folder ${trimmed} created`
            : `Folder ${trimmed} requested — appears when the server confirms`,
        );
        return true;
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : "The folder could not be created.");
        return false;
      } finally {
        this.writeBusy = false;
      }
    },

    /* ---- WP 4.2: run the account's manually-run filters on the scope ---- */

    /** Batch consequence = reversible moves → marginalia with an explicit
     *  verb (DESIGN.md posture), never a dialog. */
    async runFilters() {
      const backend = getBackend();
      const accounts = useAccountsStore();
      const toast = useToastStore();
      const folderPath = accounts.scopeFolder;
      if (typeof backend.runFilters !== "function" || !folderPath || this.writeBusy) return;
      this.writeBusy = true;
      try {
        const result = await backend.runFilters(folderPath);
        const name = accounts.folderByPath(folderPath)?.name ?? "the folder";
        if (result.warning) {
          toast.err(`Note: ${result.warning}`);
        } else {
          const skipped = result.skipped?.length ?? 0;
          toast.ok(
            skipped > 0
              ? `Filters ran on ${name} · ${skipped} rule${skipped === 1 ? "" : "s"} skipped — ${result.skipped!.slice(0, 2).join("; ")}`
              : `Filters ran on ${name}`,
          );
        }
        void this.refresh();
        void accounts.refreshUnread();
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : "The filter run failed.");
      } finally {
        this.writeBusy = false;
      }
    },

    /* ---- WP 4.5: apply read/flag to EVERY match of the current query ---- */

    /** The honest count beside the "Match all" button (countOnly totals,
     *  debounced, never during a load — a different shape than the register
     *  page's own number, and never mixed with it). */
    async refreshMatchCount() {
      const backend = getBackend();
      if (typeof backend.countMessages !== "function") {
        this.matchCount = null;
        return;
      }
      if (this.listLoading || this.listAppending) return;
      const seq = ++this.matchCountSeq;
      try {
        const { count } = await backend.countMessages(
          this.buildArgs({ maxResults: 1, offset: 0 }),
        );
        // Only a count from the CURRENT query generation may land — a slow
        // count for a query the user already left is dropped (the comment
        // used to claim this guard; now the code has it).
        if (seq !== this.matchCountSeq) return;
        this.matchCount = count;
      } catch {
        if (seq !== this.matchCountSeq) return;
        this.matchCount = null;
      }
    },

    /**
     * Page through every match of the current query (cap 2 000 with an
     * honest stop), applying one patch in UPDATE_CHUNK-sized batches with
     * progress in the head bar. Reversible — the undo of record is a
     * second click (mark unread), so no dialog.
     */
    async collectAllMatching(cap = 2_000): Promise<MessageRef[]> {
      const collected: MessageRef[] = [];
      let offset = 0;
      while (offset < cap) {
        const result = await getBackend().searchMessages(
          this.buildArgs({ maxResults: 200, offset }),
        );
        for (const row of result.messages) collected.push({ id: row.id, folderPath: row.folderPath });
        if (!result.hasMore || result.messages.length === 0) break;
        offset += result.messages.length;
      }
      if (collected.length >= cap) {
        useToastStore().err(`Stopped at ${cap.toLocaleString()} — narrow the query.`);
      }
      return collected.slice(0, cap);
    },

    /** Mark every match read/flagged (or reverse it), chunked + progress. */
    async applyToAllMatching(patch: { read?: boolean; flagged?: boolean }) {
      const backend = getBackend();
      if (!backend.updateMessages || this.writeBusy || this.matchAllBusy) return;
      const accounts = useAccountsStore();
      // WP 1.7 discipline: bulk writes stay out of the Discarded scopes.
      if (accounts.scopeIsDiscarded) return;
      const toast = useToastStore();
      this.matchAllBusy = true;
      try {
        const all = await this.collectAllMatching();
        if (all.length === 0) {
          toast.ok("Nothing matched — nothing to file.");
          return;
        }
        let done = 0;
        for (let i = 0; i < all.length; i += UPDATE_CHUNK_SIZE) {
          const chunk = all.slice(i, i + UPDATE_CHUNK_SIZE);
          await backend.updateMessages(chunk, patch);
          done += chunk.length;
          this.matchAllProgress = `${done.toLocaleString()} of ${all.length.toLocaleString()}`;
        }
        const okLabel = patch.read === false ? "Marked unread" : patch.read ? "Marked read" : "Flagged";
        toast.ok(`${okLabel} · ${all.length.toLocaleString()} entries`);
        void this.refresh();
        this.scheduleSettleRefresh(5_000);
        void accounts.refreshUnread();
      } catch (cause) {
        toast.err(cause instanceof Error ? cause.message : "The batch change failed part-way — refresh to see what stuck.");
        void this.refresh();
      } finally {
        this.matchAllBusy = false;
        this.matchAllProgress = "";
      }
    },

    /* ---- W1 organize: batch selection mode ---- */

    toggleSelectMode() {
      this.selectMode = !this.selectMode;
      if (!this.selectMode) this.checkedIds = [];
    },
    exitSelectMode() {
      this.selectMode = false;
      this.checkedIds = [];
      this.selectAnchorId = null;
    },
    toggleChecked(id: string) {
      this.checkedIds = this.checkedIds.includes(id)
        ? this.checkedIds.filter((c) => c !== id)
        : [...this.checkedIds, id];
      // WP 2.7: every plain check re-anchors the range.
      this.selectAnchorId = id;
    },
    /** WP 2.7: shift-click — union the anchor→target window into the
     *  selection WITHOUT moving the anchor (continuation semantics). */
    checkRange(targetId: string) {
      if (!this.selectMode) this.toggleSelectMode();
      const anchor = this.selectAnchorId;
      if (!anchor) {
        this.toggleChecked(targetId);
        return;
      }
      const union = new Set(this.checkedIds);
      for (const id of rangeIds(this.messages, anchor, targetId)) union.add(id);
      // Page order — the batch bar reads the selection like the register does.
      this.checkedIds = this.messages.filter((m) => union.has(m.id)).map((m) => m.id);
    },
    /** WP 2.8: check every LOADED row from one sender (honest label — the
     *  beyond-page escalation stays the "Load more … of N" affordance). */
    checkAllFrom(email: string) {
      const target = email.toLowerCase();
      if (!this.selectMode) this.toggleSelectMode();
      const union = new Set(this.checkedIds);
      for (const row of this.messages) {
        if (parseAddress(row.author).email.toLowerCase() === target) union.add(row.id);
      }
      this.checkedIds = this.messages.filter((m) => union.has(m.id)).map((m) => m.id);
    },
    checkAllVisible() {
      this.checkedIds = this.messages.map((m) => m.id);
    },

    /** Hydrate from a /api/bootstrap answer (Round-2 perf): the recent first
     *  page + the sidecar's global unread for the folio. */
    applyBoot(boot: Pick<BootstrapData, "recent" | "unread" | "generatedAt">) {
      this.applyRecentPage(boot.recent);
      if (boot.unread !== null) this.seedFolio(boot.unread, boot.generatedAt);
    },

    /** Render the persisted snapshot instantly (pre-bootstrap paint). */
    applySnapshot(recent: SearchResult, unread: number | null, generatedAt: string) {
      this.applyRecentPage(recent);
      if (unread !== null) this.seedFolio(unread, generatedAt);
    },

    applyRecentPage(result: SearchResult) {
      this.messages = this.filterHiddenAccounts(this.filterMoveEchoes(result.messages));
      this.groupRows = [];
      this.totalMatches = result.totalMatches;
      this.hasMore = result.hasMore;
      this.listIncomplete = result.incomplete === true;
      this.listError = null;
      this.listLoading = false;
      this.listAppending = false;
      // Boot/snapshot hydration renders in place at the top — no banner.
      this.pendingNewIds = [];
    },

    /** Seed the folio from bootstrap/snapshot data (same device as the SSE
     *  hello: folder tallies alone undercount until the first mail event). */
    seedFolio(unread: number, ts: string) {
      const previous = this.lastMailEvent?.unread ?? unread;
      this.lastMailEvent = { unread, previous, ts };
      this.lastMailEventAt = Date.now();
    },

    onMailEvent(event: MailEvent) {
      this.lastMailEvent = event;
      this.lastMailEventAt = Date.now();
      // WP 4.7: the hello's feed status lands here once, then rides every
      // reconnect (and, later, the leader rebroadcast in multi-tab mode).
      if (event.pollMs !== undefined) this.feedPollMs = event.pollMs;
      if (event.pollError !== undefined) this.feedPollError = event.pollError;
      // The connect-time hello (and every SSE reconnect) only seeds the
      // folio — refreshing the register on it duplicated the boot search
      // and gated first paint behind a second full scan (Round-2 perf fix).
      // The tallies ARE re-checked though (headers-only, cheap): the SSE
      // baseline must reconcile into the rail, which the folio now reads.
      if (event.isHello) {
        void useAccountsStore().refreshUnread();
        return;
      }
      // WP 4.2: a SCOPED event refreshes only what it touches — the
      // current query (typed scope, or the rail's folder scope when
      // browsing) when it overlaps, the folder tallies otherwise. An
      // event without `changed` keeps today's full behavior.
      if (event.changed) {
        const accounts = useAccountsStore();
        const scope = (this.searchText ? this.typedScopeFolder : accounts.scopeFolder) ?? null;
        if (eventOverlapsScope(event.changed, scope)) {
          this.scheduleRefresh(1_200);
          void accounts.refreshUnread();
        } else {
          void accounts.refreshUnread();
        }
        return;
      }
      // Re-file the current page promptly; the sidecar's own poll already
      // throttled the change, so this only costs one search call.
      this.scheduleRefresh(1_200);
      void useAccountsStore().refreshUnread();
    },

    reset() {
      this.messages = [];
      this.groupRows = [];
      this.totalMatches = 0;
      this.hasMore = false;
      this.selectedId = null;
      this.listError = null;
      this.listIncomplete = false;
      this.attachmentType = null;
      this.tagFilter = null;
      this.urlCommitPending = false;
      this.pendingNewIds = [];
      this.resetThread();
      this.cancelMarkRead();
      this.exitSelectMode();
      this.pendingMoves.clear();
    },
  },
});
