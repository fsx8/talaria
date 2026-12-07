<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getBackend } from "../api";
import type { Folder } from "../api/types";
import AgendaWidget from "./AgendaWidget.vue";
import InitialAvatar from "./ui/InitialAvatar.vue";
import SectionHeading from "./ui/SectionHeading.vue";
import IconGlyph, { type IconName } from "./IconGlyph.vue";
import { groupCount } from "../composables/format";
import { useConnectionHealth } from "../composables/connectionHealth";
import { MOVABLE_KINDS } from "../composables/moveTargets";
import { useDelayedFlag } from "../composables/pending";
import { DISCARDED_KINDS, useAccountsStore } from "../stores/accounts";
import { useComposeStore } from "../stores/compose";
import { useMailStore } from "../stores/mail";
import { useSearchesStore } from "../stores/searches";
import { useToastStore } from "../stores/toast";
import { useSettingsStore } from "../stores/settings";
import { useUiStore, type ActiveView } from "../stores/ui";
import type { MessageRef } from "../api";

const ui = useUiStore();
const accounts = useAccountsStore();
const settings = useSettingsStore();
const searches = useSearchesStore();
const toast = useToastStore();
const mail = useMailStore();
const compose = useComposeStore();

/** P3 item 10: the register metaphor stays in code and docs, never in UI
 *  copy — the mail view's nav label is "Mail" everywhere. */
const switcher: Array<{ view: ActiveView; icon: "book" | "people" | "calendar"; label: string }> = [
  { view: "mail", icon: "book", label: "Mail" },
  { view: "contacts", icon: "people", label: "Contacts" },
  { view: "agenda", icon: "calendar", label: "Agenda" },
];

/* The shared health probe (composables/connectionHealth.ts): the status
 * chip lives in the top bar now; this pane only triggers the first probe
 * on mount and re-reads the shared module-level answer. */
const { checkHealth } = useConnectionHealth();

/* ---- Item A: collapsible rail sections. One id per section; the
 * collapsed ids persist device-locally in the settings snapshot. Default:
 * everything EXPANDED. The account list and the "All mail" scope row are
 * the rail's core and never collapse. ---- */

type RailSection = "folders" | "virtual" | "searches" | "agenda";

function sectionCollapsed(id: RailSection): boolean {
  return settings.isRailSectionCollapsed(id);
}

function toggleSection(id: RailSection) {
  settings.setRailSectionCollapsed(id, !settings.isRailSectionCollapsed(id));
}

/** Rail feature toggles (Settings → Appearance → Rail, default OFF): the
 *  virtual-folder section and the docked agenda render only when on. */
const railVirtualVisible = computed(() => settings.showRailVirtual);
const railAgendaVisible = computed(() => settings.showRailAgenda);

/* The rail's boot pending state (delayed per the vocabulary): while the
 * accounts + folders walks run, the tree renders skeleton rows that mirror
 * its real rhythm — mark + line for accounts, indent + icon + line for
 * folders. A fast sidecar never flickers it. */
const railPending = useDelayedFlag(() => accounts.loading && accounts.accounts.length === 0);

onMounted(() => {
  void accounts.load();
  void accounts.loadSavedSearches(); // WP 3.2 — feature-detected
  void checkHealth();
  // A drag cancelled anywhere still clears the ring (dragend fires on the
  // source element, which lives in the register pane).
  window.addEventListener("dragend", clearDrag);
  window.addEventListener("drop", clearDrag);
  document.addEventListener("pointerdown", onDocumentPointerdown, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("dragend", clearDrag);
  window.removeEventListener("drop", clearDrag);
  document.removeEventListener("pointerdown", onDocumentPointerdown, true);
});

const folders = computed(() => accounts.visibleFolders);

/** Review #10: the account's total entries — the same agate ink number a
 *  folder row carries, so the rail's right column means one thing per
 *  column: totals, then unread. */
function accountTotal(accountId: string): number {
  return (accounts.foldersByAccount[accountId] ?? []).reduce((sum, folder) => sum + folder.total, 0);
}

/** Item 4: the Discarded section is gone — junk and trash render as
 *  ordinary rows at the list's bottom (the comparator places them there),
 *  muted. The WP 1.7 behavioral protections are untouched: no batch
 *  select / no match-all in those scopes, single-message delete hidden. */
function isDiscarded(folder: Folder): boolean {
  return DISCARDED_KINDS.has(folder.kind);
}

/** WP 3.3: one drawn glyph per folder kind (trash keeps its bin). */
function folderIcon(kind: string): IconName {
  switch (kind) {
    case "inbox":
      return "inbox";
    case "sent":
      return "folder-sent";
    case "drafts":
      return "folder-drafts";
    case "archive":
      return "folder-archive";
    case "junk":
      return "folder-junk";
    case "trash":
      return "trash";
    case "savedsearch":
      return "search";
    default:
      return "folder";
  }
}

/** WP 3.1: Sync-now is a quiet per-row control (feature-detected). */
const canSync = computed(() => typeof getBackend().refreshFolder === "function");

function syncFolder(path: string) {
  void accounts.syncFolder(path);
}

function selectScope(scope: "all" | string) {
  void accounts.selectScope(scope);
  ui.closeRailDrawer();
}

function selectAccount(id: string) {
  void accounts.selectAccount(id);
  ui.closeRailDrawer();
}

/* ---- WP 2.6: drop targets on the rail's folder rows (desktop HTML5 DnD;
 *  touch has no emulation — the long-press menu and the Move picker stay).
 *  Delete-ish ends and the register's current scope never highlight. ---- */

const dragOverPath = ref<string | null>(null);

function canDrop(folder: Folder): boolean {
  return MOVABLE_KINDS.has(folder.kind) && !DISCARDED_KINDS.has(folder.kind) && folder.path !== accounts.scopeFolder;
}

function onDragOver(event: DragEvent, folder: Folder) {
  if (!canDrop(folder)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  dragOverPath.value = folder.path;
}

function clearDrag() {
  dragOverPath.value = null;
}

function onDrop(event: DragEvent, folder: Folder) {
  clearDrag();
  if (!canDrop(folder)) return;
  event.preventDefault();
  const raw =
    event.dataTransfer?.getData("application/x-talaria-rows") || event.dataTransfer?.getData("text/plain");
  if (!raw) return;
  let items: MessageRef[] = [];
  try {
    const parsed = JSON.parse(raw) as { items?: unknown };
    items = Array.isArray(parsed.items)
      ? parsed.items.filter(
          (item): item is MessageRef =>
            typeof item === "object" && item !== null && typeof (item as MessageRef).id === "string" && typeof (item as MessageRef).folderPath === "string",
        )
      : [];
  } catch {
    return; // a foreign payload is simply not ours
  }
  // Origins gate like the pickers do: movable kinds only, no self-drops.
  const movable = items.filter((item) => {
    const origin = accounts.folderByPath(item.folderPath);
    return origin && MOVABLE_KINDS.has(origin.kind) && !DISCARDED_KINDS.has(origin.kind) && item.folderPath !== folder.path;
  });
  if (movable.length === 0) return;
  void mail.moveTo(movable, folder);
}

/* ---- WP 3.3: collapse + rail-side create ---- */

function toggleCollapse(folder: Folder) {
  accounts.toggleCollapsed(folder.path);
}

const creatingPath = ref<string | null>(null);
const creatingName = ref("");
const creatingInput = ref<HTMLInputElement | null>(null);

function openCreate(path: string) {
  creatingPath.value = path;
  creatingName.value = "";
  requestAnimationFrame(() => creatingInput.value?.focus());
}

function cancelCreate() {
  creatingPath.value = null;
  creatingName.value = "";
}

async function submitCreate() {
  const parent = creatingPath.value;
  const name = creatingName.value.trim();
  if (!parent || !name) return;
  const ok = await mail.createFolderUnder(parent, name);
  if (ok) cancelCreate();
}

/* ---- Stage 2: saved searches ---- */

/** WP 2.15: the agate suffix describing what a run restores — captured
 *  toggles and the scope folder (a gone folder says so up front). */
function searchSuffix(entry: { unreadOnly?: boolean; flaggedOnly?: boolean; scopeFolder?: string | null }): string {
  const parts: string[] = [];
  if (entry.unreadOnly) parts.push("unread");
  if (entry.flaggedOnly) parts.push("flagged");
  if (entry.scopeFolder) {
    const folder = accounts.folderByPath(entry.scopeFolder);
    parts.push(folder?.name ?? "gone folder");
  }
  return parts.join(" · ");
}

function searchSuffixTitle(entry: { scopeFolder?: string | null }): string | undefined {
  if (entry.scopeFolder && !accounts.folderByPath(entry.scopeFolder)) {
    return "The saved folder no longer resolves — the run falls back to All mail.";
  }
  return undefined;
}

/** Re-run a saved search — the store action (shared with the WP 2.21
 *  palette) restores the capture and lands the query. */
function runSearch(id: string) {
  searches.run(id);
}

/** Right-click or long-press removes the bookmark (client-side, no confirm —
 *  recreating it is one keystroke; a toast reports it). */
function removeSearch(id: string) {
  const entry = searches.items.find((item) => item.id === id);
  searches.remove(id);
  if (entry) toast.ok(`Search “${searches.displayName(entry)}” removed`);
}

/* ---- WP 3.2: the Thunderbird virtual folders (feature-detected) ---- */

const canCreateSavedSearch = computed(() => typeof getBackend().createSavedSearch === "function");

const savedSearchForm = ref(false);
const savedSearchName = ref("");
const savedSearchTerm = ref("");

/** Review #6: the creation form is a flow item below the virtual-folder
 *  list and DIES on any navigation — a scope switch or a view change must
 *  never leave it hanging open over the pinned rail sections. Finding 1:
 *  an outside pointerdown cancels it too (the shared dismissal contract;
 *  the rail-side folder-create form follows along). */
watch([() => accounts.scopeFolder, () => ui.activeView], () => {
  cancelSavedSearchForm();
});

function cancelSavedSearchForm() {
  savedSearchForm.value = false;
  savedSearchName.value = "";
  savedSearchTerm.value = "";
}

/** Any pointerdown outside the create forms cancels them — clicking away
 *  is the same dismissal as Escape (the forms' inputs answer Escape
 *  themselves) or navigating. */
function onDocumentPointerdown(event: PointerEvent) {
  const target = event.target as HTMLElement | null;
  if (!target || target.closest("[data-create-form]")) return;
  if (savedSearchForm.value) cancelSavedSearchForm();
  if (creatingPath.value) cancelCreate();
}

function openSavedSearchForm() {
  // A collapsed section hides the form body (v-show) — expand it first,
  // or the create click would open the form invisibly and leave the
  // button in its disabled "cancel" state (review fix, Greptile P2 +
  // CodeRabbit). Expanding an open section is a no-op.
  if (sectionCollapsed("virtual")) toggleSection("virtual");
  savedSearchForm.value = true;
  savedSearchName.value = "";
  savedSearchTerm.value = "";
  requestAnimationFrame(() => savedSearchInput.value?.focus());
}

const savedSearchInput = ref<HTMLInputElement | null>(null);

/** The minimal honest template: one scope folder + one "subject contains".
 *  Scope = the register's current folder scope (a virtual folder over the
 *  whole corpus is not a thing the addon schema can express honestly). */
async function submitSavedSearch() {
  const name = savedSearchName.value.trim();
  const term = savedSearchTerm.value.trim();
  const scope = accounts.scopeFolder;
  if (!name || !term || !scope) return;
  const backend = getBackend();
  try {
    await backend.createSavedSearch!(name, [scope], [{ field: "subject", op: "contains", value: term }]);
    await accounts.loadSavedSearches();
    toast.ok(`Saved search “${name}” created`);
    savedSearchForm.value = false;
  } catch (cause) {
    toast.err(cause instanceof Error ? cause.message : "The saved search could not be created.");
  }
}

function openSavedSearch(path: string) {
  ui.openView("mail");
  void accounts.selectScope(path);
  ui.closeRailDrawer();
}

const PRESS_MS = 550;
let pressTimer: ReturnType<typeof setTimeout> | null = null;

function pressStart(id: string) {
  pressTimer = setTimeout(() => {
    pressTimer = null;
    removeSearch(id);
  }, PRESS_MS);
}

function pressCancel() {
  if (pressTimer) {
    clearTimeout(pressTimer);
    pressTimer = null;
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- fixed header areas: compose + switcher + scope + accounts (item 3:
         they stay put while the folder list below scrolls on its own) -->
    <div class="flex-none px-3 pt-4">
      <!-- review #28: the drawer covers 68% of the phone and its header
           replaced the top bar — an explicit exit lives IN the drawer -->
      <!-- P4 item 16: the drawer title (this row) already names the
           section — the repeated FOLDERS heading below it is gone. The
           collapse toggle further down still owns the section body. -->
      <div
        v-if="ui.railDrawerOpen"
        class="mb-1 flex items-center justify-end px-1 lg:hidden"
      >
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-circle touch-target"
          aria-label="Close folders"
          title="Close"
          @click="ui.closeRailDrawer()"
        >
          <IconGlyph name="close" :size="15" />
        </button>
      </div>

      <!-- the compose pill: the rail's one action anchor (the chrome's
           solid-primary lives in forms; here it is the quiet tint) -->
      <button
        v-if="compose.entryVisible"
        type="button"
        class="mb-3 flex h-10 w-full items-center justify-center gap-2 rounded-full bg-primary/10 px-3 text-[14px] font-semibold text-primary transition-colors hover:bg-primary/15"
        title="New message — saves as a draft (C)"
        @click="compose.openNew()"
      >
        <IconGlyph name="compose" :size="16" />
        Compose
      </button>

      <!-- switcher: the four views — a segmented control, the active view
           a raised surface pill. Second-edition compaction (item D): the
           tabs are icon-only; the accessible name and the `:has-text` /
           role-tab pins survive via aria-label + the sr-only label span.
           P4 item 16 (B3): hidden below md — the phone bottom nav owns
           views there; md–lg (drawer without bottom nav) keeps it.
           P3 item 11: the gear tab is gone from the switcher (Settings
           lives in the phone nav + the header gear); the grid runs 3. -->
      <div role="tablist" aria-label="Views" class="mb-2 hidden w-full grid-cols-3 gap-0.5 rounded-full bg-base-300/40 p-1 md:grid">
        <button
          v-for="entry in switcher"
          :key="entry.view"
          role="tab"
          class="flex items-center justify-center rounded-full py-1.5 transition-colors"
          :class="ui.activeView === entry.view ? 'bg-base-100 font-semibold text-base-content shadow-[0_1px_3px_var(--sheet-shadow)]' : 'text-base-content/65 hover:text-base-content'"
          :aria-label="entry.label"
          :title="entry.label"
          :aria-current="ui.activeView === entry.view ? 'page' : undefined"
          @click="ui.openView(entry.view)"
        >
          <IconGlyph :name="entry.icon" :size="16" />
          <span class="sr-only">{{ entry.label }}</span>
        </button>
      </div>

      <!-- scope: the whole register -->
      <button
        class="flex w-full items-center gap-2 rounded-full px-2.5 py-2 text-left text-[13px] transition-colors"
        :class="!accounts.scopeFolder && ui.activeView === 'mail' ? 'bg-primary/10 font-semibold' : 'text-base-content/70 hover:bg-base-300/50'"
        :aria-current="!accounts.scopeFolder && ui.activeView === 'mail' ? 'true' : undefined"
        @click="selectScope('all')"
      >
        <IconGlyph name="book" :size="15" class="text-base-content/55" />
        <span class="flex-1 truncate">All mail</span>
        <span v-if="accounts.registerUnread > 0" class="tabular text-[12px] font-semibold text-primary">
          {{ groupCount(accounts.registerUnread) }}
        </span>
      </button>

      <!-- accounts (visible only — Stage 2 per-account visibility). Item 1:
           selecting an account scopes the register to its INBOX. -->
      <div class="mt-5">
        <!-- boot skeleton: avatar + line, the account row's own rhythm -->
        <div v-if="railPending" class="space-y-0.5" aria-hidden="true" data-testid="rail-accounts-skeleton">
          <div v-for="i in 2" :key="i" class="flex items-center gap-2 px-2.5 py-1.5">
            <span class="skeleton h-[22px] w-[22px] !rounded-full" />
            <span class="skeleton h-3" :style="{ width: `${76 + i * 22}px` }" />
          </div>
        </div>
        <button
          v-for="account in accounts.visibleAccounts"
          :key="account.id"
          class="flex w-full items-center gap-2 rounded-full px-2 py-2 text-left text-[13px] transition-colors"
          :class="accounts.selectedAccountId === account.id ? 'bg-primary/10 font-semibold' : 'text-base-content/70 hover:bg-base-300/50'"
          :aria-current="accounts.selectedAccountId === account.id ? 'true' : undefined"
          :title="settings.accountLabel(account) + (settings.accountLabel(account) !== account.email ? ` · ${account.email}` : '')"
          data-testid="account-row"
          @click="selectAccount(account.id)"
        >
          <InitialAvatar :name="settings.accountLabel(account)" :hue="settings.accountHue(account)" size="xs" />
          <span class="flex-1 truncate">{{ settings.accountLabel(account) }}</span>
          <!-- review #10: one semantic per column pair — totals in meta
               ink (folders read the same way), the working unread number
               in primary. -->
          <span
            v-if="accountTotal(account.id) > 0"
            class="agate min-w-fit tabular"
            :title="`${accountTotal(account.id)} messages in total`"
          >{{ groupCount(accountTotal(account.id)) }}</span>
          <span
            v-if="accounts.accountUnread(account.id) > 0"
            class="agate min-w-fit text-base-content/65"
            aria-hidden="true"
          >·</span>
          <span
            v-if="accounts.accountUnread(account.id) > 0"
            class="tabular min-w-fit text-[12px] font-semibold text-primary"
          >
            {{ groupCount(accounts.accountUnread(account.id)) }}
          </span>
        </button>
      </div>
    </div>

    <!-- item A: the FOLDERS section — a collapsible rail section. The whole
         header row is the hit area (a real button stretched over it, the
         heading stays a heading outside the button); the tree inside
         toggles visibility WITHOUT height animation (the virtualizer-
         adjacent tree never animates height). P4 item 16: in the drawer
         this heading duplicates the drawer title — hidden there (lg-). -->
    <div v-if="folders.length" class="mb-2 mt-4 flex min-h-0 flex-1 flex-col">
      <div class="relative flex-none">
        <SectionHeading tag="h2" class="pointer-events-none flex-1 py-1 pl-2 pr-8">Folders</SectionHeading>
        <button
          type="button"
          class="absolute inset-0 hidden items-center gap-1 rounded-field px-2 text-left transition-colors hover:bg-base-300/40 lg:flex"
          :aria-expanded="!sectionCollapsed('folders')"
          aria-controls="rail-folders-body"
          :aria-label="sectionCollapsed('folders') ? 'Show folders section' : 'Hide folders section'"
          :title="sectionCollapsed('folders') ? 'Show folders' : 'Hide folders'"
          @click="toggleSection('folders')"
        >
          <IconGlyph
            name="chevron-down"
            :size="11"
            class="flex-none text-base-content/55 transition-transform"
            :class="sectionCollapsed('folders') ? '-rotate-90' : ''"
          />
        </button>
      </div>
      <div
        v-show="!sectionCollapsed('folders')"
        id="rail-folders-body"
        data-testid="folder-scroll"
        class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
      <div
        v-for="folder in folders"
        :key="folder.path"
        class="group/folder flex w-full items-center rounded-full pr-0.5 transition-colors"
        :class="accounts.scopeFolder === folder.path ? 'bg-primary/10' : ''"
      >
        <!-- collapse chevron (parents only) -->
        <button
          v-if="accounts.folderHasChildren(folder.path)"
          type="button"
          class="btn btn-ghost btn-xs btn-circle h-6 w-6 flex-none touch-target [--hit-inset:-5px]"
          :aria-label="accounts.collapsedPaths.has(folder.path) ? `Expand ${folder.name}` : `Collapse ${folder.name}`"
          :aria-expanded="!accounts.collapsedPaths.has(folder.path)"
          @click.stop="toggleCollapse(folder)"
        >
          <IconGlyph :name="accounts.collapsedPaths.has(folder.path) ? 'chevron-right' : 'chevron-down'" :size="11" class="text-base-content/55" />
        </button>
        <span v-else class="ml-3 flex-none" aria-hidden="true" />

        <button
          class="flex min-w-0 flex-1 items-center gap-2 rounded-full py-2 text-left text-[13px] transition-colors"
          :class="[accounts.scopeFolder === folder.path ? 'font-semibold' : isDiscarded(folder) ? 'text-base-content/65 hover:bg-base-300/50' : 'text-base-content/70 hover:bg-base-300/50', dragOverPath === folder.path ? 'drop-target arrive-step' : '']"
          :aria-current="accounts.scopeFolder === folder.path ? 'true' : undefined"
          @click="selectScope(folder.path)"
          @dragover="onDragOver($event, folder)"
          @dragleave="clearDrag"
          @drop="onDrop($event, folder)"
        >
          <IconGlyph :name="folderIcon(folder.kind)" :size="14" class="text-base-content/55" />
          <span class="flex-1 truncate">{{ folder.name }}</span>
          <!-- round 2 finding 6c: the SAME column pair as the account rows —
               totals in meta ink, then "·", then the working unread in
               primary (folders used to render bare "12 4" next to "30 · 5") -->
          <span class="agate">{{ groupCount(folder.total) }}</span>
          <span v-if="folder.unread > 0" class="agate" aria-hidden="true">·</span>
          <span
            v-if="folder.unread > 0"
            class="tabular min-w-fit text-[12px] font-semibold text-primary"
          >
            {{ folder.unread }}
          </span>
        </button>

        <!-- per-row quiet controls: Sync now + create subfolder -->
        <span class="flex flex-none items-center gap-0.5">
          <button
            v-if="canSync"
            type="button"
            class="btn btn-ghost btn-xs btn-circle opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100 touch-target [--hit-inset:-5px]"
            :class="accounts.isSyncing(folder.path) ? 'opacity-100' : ''"
            :disabled="accounts.isSyncing(folder.path)"
            :title="accounts.isSyncing(folder.path) ? `Checking ${folder.name}…` : `Sync now — check ${folder.name} for new mail`"
            :aria-label="`Sync now: ${folder.name}`"
            @click.stop="syncFolder(folder.path)"
          >
            <IconGlyph name="refresh" :size="12" :class="accounts.isSyncing(folder.path) ? 'animate-spin' : ''" />
          </button>
          <button
            v-if="creatingPath !== folder.path"
            type="button"
            class="btn btn-ghost btn-xs btn-circle opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100 touch-target [--hit-inset:-5px]"
            :aria-label="`New folder under ${folder.name}`"
            :title="`New folder under ${folder.name}`"
            @click.stop="openCreate(folder.path)"
          >
            <IconGlyph name="folder-plus" :size="12" />
          </button>
        </span>
      </div>

      <!-- inline create (rail-side, WP 3.3) -->
      <div
        v-if="creatingPath"
        data-create-form
        class="mb-1 ml-3 flex items-center gap-1 rounded-field border border-primary/40 bg-primary/5 px-1.5 py-1"
      >
        <IconGlyph name="folder-plus" :size="13" class="text-primary" />
        <input
          ref="creatingInput"
          v-model="creatingName"
          type="text"
          class="input input-ghost input-xs h-6 min-h-6 w-full px-1 text-[12.5px]"
          placeholder="Name of the new folder"
          aria-label="New folder name"
          @keydown.enter.prevent="submitCreate"
          @keydown.escape.prevent="cancelCreate"
        />
        <button type="button" class="btn btn-primary btn-xs btn-circle" :disabled="!creatingName.trim() || mail.writeBusy" aria-label="Create folder" @click.prevent="submitCreate">
          <IconGlyph name="check" :size="12" />
        </button>
        <button type="button" class="btn btn-ghost btn-xs btn-circle" aria-label="Cancel" @click.prevent="cancelCreate">
          <IconGlyph name="close" :size="12" />
        </button>
      </div>
      </div>
    </div>

    <!-- boot skeleton for the tree itself: indent + icon + line, the
         folder row's own rhythm (a slow sidecar earns it, a fast one
         never sees it) -->
    <div
      v-else-if="railPending"
      class="mb-2 mt-3 min-h-0 flex-1 space-y-1 border-t border-base-300 px-2 pt-2"
      aria-hidden="true"
      data-testid="rail-skeleton"
    >
      <div
        v-for="i in 8"
        :key="i"
        class="flex items-center gap-2 rounded-field py-1.5"
        :style="{ paddingLeft: `${8 + ((i - 1) % 3) * 16}px` }"
      >
        <span class="skeleton h-3.5 w-3.5 flex-none" />
        <span class="skeleton h-3 flex-1" :style="{ maxWidth: `${88 + ((i * 23) % 72)}px` }" />
      </div>
      <span class="sr-only">Loading folders…</span>
    </div>

    <!-- item 3: the pinned below-sections — virtual folders, searches,
         agenda. Bounded to their own share of the rail with an internal
         scroll, so a long folder list above never pushes them (and the
         footer) into the page scroll. Item A: the virtual-folder section
         renders only when its Settings toggle is on (default OFF) and is
         collapsible like the others; Searches stays (core) but collapses
         the same way. -->
    <div class="flex min-h-0 flex-none max-h-[45%] flex-col overflow-y-auto overscroll-contain" data-testid="rail-pinned">
      <!-- WP 3.2: the account's Thunderbird virtual folders (feature-detected;
           click scopes the register, creation is the honest minimal template).
           Item A: opt-in via Settings → Appearance → Rail (default OFF). -->
      <div v-if="railVirtualVisible && (accounts.savedSearches.length || canCreateSavedSearch)" class="mb-2 mt-1 flex-none px-2 pt-3">
      <div class="relative">
        <SectionHeading class="pointer-events-none flex-1 py-1 pl-2 pr-9">Virtual folders</SectionHeading>
        <button
          type="button"
          class="absolute inset-0 z-10 flex items-center gap-1 rounded-field px-2 text-left transition-colors hover:bg-base-300/40"
          :aria-expanded="!sectionCollapsed('virtual')"
          aria-controls="rail-virtual-body"
          :aria-label="sectionCollapsed('virtual') ? 'Show virtual folders section' : 'Hide virtual folders section'"
          :title="sectionCollapsed('virtual') ? 'Show virtual folders' : 'Hide virtual folders'"
          @click="toggleSection('virtual')"
        >
          <IconGlyph
            name="chevron-down"
            :size="11"
            class="flex-none text-base-content/55 transition-transform"
            :class="sectionCollapsed('virtual') ? '-rotate-90' : ''"
          />
        </button>
        <button
          v-if="canCreateSavedSearch"
          type="button"
          class="btn btn-ghost btn-xs btn-circle absolute right-0 top-0.5 z-20"
          :aria-label="savedSearchForm ? 'Cancel new virtual folder' : 'New virtual folder over the scoped folder'"
          :title="accounts.scopeFolder
            ? `New virtual folder — subject contains X over ${accounts.folderByPath(accounts.scopeFolder)?.name ?? 'the scoped folder'}`
            : 'Scope the register to a folder first, then create a virtual folder'"
          :disabled="savedSearchForm"
          @click.stop="savedSearchForm ? (savedSearchForm = false) : openSavedSearchForm()"
        >
          <IconGlyph name="folder-plus" :size="12" />
        </button>
      </div>
      <div v-show="!sectionCollapsed('virtual')" id="rail-virtual-body">
      <p class="agate mb-1 px-2 text-base-content/65">Created in Thunderbird</p>
      <div class="max-h-40 overflow-y-auto overscroll-contain">
        <button
          v-for="folder in accounts.savedSearches"
          :key="folder.path"
          class="flex w-full items-center gap-2 rounded-full py-1.5 pr-2 pl-2.5 text-left text-[13px] transition-colors"
          :class="accounts.scopeFolder === folder.path ? 'bg-primary/10 font-semibold' : 'text-base-content/70 hover:bg-base-300/50'"
          :aria-current="accounts.scopeFolder === folder.path ? 'true' : undefined"
          @click="openSavedSearch(folder.path)"
        >
          <IconGlyph name="search" :size="14" class="text-base-content/55" />
          <span class="flex-1 truncate">{{ folder.name }}</span>
        </button>
      </div>

      <!-- the minimal creation form: name + subject-contains over the scope -->
      <div v-if="savedSearchForm" data-create-form class="mb-1 mt-1 flex flex-col gap-1 rounded-field border border-primary/40 bg-primary/5 px-2 py-1.5">
        <input
          ref="savedSearchInput"
          v-model="savedSearchName"
          type="text"
          class="input input-ghost input-xs h-6 min-h-6 w-full px-1 text-[12.5px]"
          placeholder="Name of the virtual folder"
          aria-label="Virtual folder name"
          @keydown.escape.prevent="savedSearchForm = false"
        />
        <div class="flex items-center gap-1">
          <span class="agate flex-none">subject contains</span>
          <input
            v-model="savedSearchTerm"
            type="text"
            class="input input-ghost input-xs h-6 min-h-6 w-full px-1 text-[12.5px]"
            placeholder="Rechnung…"
            aria-label="Subject contains"
            @keydown.enter.prevent="submitSavedSearch"
            @keydown.escape.prevent="savedSearchForm = false"
          />
        </div>
        <p class="agate text-base-content/65">
          {{
            accounts.scopeFolder
              ? `Over ${accounts.folderByPath(accounts.scopeFolder)?.name ?? "the scoped folder"} — edited in Thunderbird afterwards.`
              : "Scope the register to a folder first."
          }}
        </p>
        <div class="flex justify-end gap-1">
          <button type="button" class="btn btn-ghost btn-xs" @click="savedSearchForm = false">Cancel</button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            :disabled="!savedSearchName.trim() || !savedSearchTerm.trim() || !accounts.scopeFolder"
            @click="submitSavedSearch"
          >
            Create
          </button>
        </div>
      </div>
      </div>
    </div>

    <!-- saved searches (Stage 2): click re-runs; the ✕ is a real button
         (own tab stop, revealed on focus) — right-click / long-press still
         removes; hover-only controls have no keyboard, no touch. Item 3:
         pinned below the scroll area; bounded on its own when long.
         Item A: the header row is a collapse toggle; Searches is core and
         stays visible by default. -->
    <div v-if="searches.sorted.length" class="mt-1 flex-none px-2 pt-3">
      <div class="relative">
        <SectionHeading class="pointer-events-none flex-1 py-1 pl-2 pr-8">Searches</SectionHeading>
        <button
          type="button"
          class="absolute inset-0 flex items-center gap-1 rounded-field px-2 text-left transition-colors hover:bg-base-300/40"
          :aria-expanded="!sectionCollapsed('searches')"
          aria-controls="rail-searches-body"
          :aria-label="sectionCollapsed('searches') ? 'Show searches section' : 'Hide searches section'"
          :title="sectionCollapsed('searches') ? 'Show searches' : 'Hide searches'"
          @click="toggleSection('searches')"
        >
          <IconGlyph
            name="chevron-down"
            :size="11"
            class="flex-none text-base-content/55 transition-transform"
            :class="sectionCollapsed('searches') ? '-rotate-90' : ''"
          />
        </button>
      </div>
      <div v-show="!sectionCollapsed('searches')" id="rail-searches-body" class="max-h-40 overflow-y-auto overscroll-contain" data-testid="searches-scroll">
        <div
          v-for="entry in searches.sorted"
          :key="entry.id"
          class="group/entry flex w-full items-center gap-0.5 rounded-full pr-0.5"
          :class="mail.searchText.trim() === entry.query ? 'bg-primary/10' : ''"
          @contextmenu.prevent="removeSearch(entry.id)"
          @touchstart.passive="pressStart(entry.id)"
          @touchend.passive="pressCancel"
          @touchmove.passive="pressCancel"
          @touchcancel.passive="pressCancel"
        >
          <button
            class="flex min-w-0 flex-1 items-center gap-2 rounded-full px-2.5 py-2 text-left text-[13px] text-base-content/70 transition-colors hover:bg-base-300/50"
            :class="mail.searchText.trim() === entry.query ? 'font-semibold text-base-content' : ''"
            :aria-current="mail.searchText.trim() === entry.query ? 'true' : undefined"
            :title="`${entry.query} — right-click or long-press to remove${searchSuffixTitle(entry) ? ` · ${searchSuffixTitle(entry)}` : ''}`"
            @click="runSearch(entry.id)"
          >
            <IconGlyph name="search" :size="14" class="text-base-content/55" />
            <span class="min-w-0 flex-1 truncate">{{ searches.displayName(entry) }}</span>
            <span v-if="searchSuffix(entry)" class="agate max-w-[14ch] flex-none truncate text-base-content/65">{{ searchSuffix(entry) }}</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-xs btn-circle flex-none text-base-content/65 touch-target"
            :class="mail.searchText.trim() === entry.query ? 'opacity-100' : 'opacity-0 group-hover/entry:opacity-100 group-focus-within/entry:opacity-100 focus-visible:opacity-100'"
            aria-label="Remove saved search"
            @click.stop="removeSearch(entry.id)"
          >
            <IconGlyph name="close" :size="12" />
          </button>
        </div>
      </div>
    </div>

    <!-- docked agenda: the week at a glance (full page behind the
         switcher). Item 3: pinned — it never scrolls away. Item A:
         opt-in via Settings → Appearance → Rail (default OFF); the full
         AgendaView page is unaffected by the toggle. -->
      <AgendaWidget v-if="railAgendaVisible" class="flex-none" />
    </div>
  </div>

  <!-- footer: poll cadence + demo label (item C moved the connection row
       up into the top bar's status chip). When neither line applies the
       footer renders nothing — that empty space is the point. -->
  <div v-if="mail.feedLine || ui.backendKind === 'mock'" class="border-t border-base-300 px-3 py-2">
    <!-- the quiet agate feed line — cadence in plain words when healthy,
         the poll error (in red, its one honest use) when degraded -->
    <div
      v-if="mail.feedLine"
      class="agate truncate"
      :class="mail.feedPollError ? 'text-error' : 'text-base-content/65'"
      data-testid="feed-line"
      :title="mail.feedLine"
    >
      {{ mail.feedPollError ? mail.feedLine : mail.feedPollMs !== null ? `New-mail checks run every ${Math.round(mail.feedPollMs / 1000)} s` : mail.feedLine }}
    </div>
    <div v-if="ui.backendKind === 'mock'" class="agate text-warning" :class="mail.feedLine ? 'mt-1' : ''">
      Demo data — mock backend
    </div>
  </div>
</template>
