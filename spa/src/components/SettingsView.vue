<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computed, onMounted, ref } from "vue";
import IconGlyph from "./IconGlyph.vue";
import ThemePicker from "./ThemePicker.vue";
import { getBackend } from "../api";
import type { CacheSnapshotInfo, FilterRule, HealthInfo } from "../api";
import { useAccountsStore } from "../stores/accounts";
import { useCapabilitiesStore } from "../stores/capabilities";
import { useComposeStore } from "../stores/compose";
import { useMailStore } from "../stores/mail";
import { useToastStore } from "../stores/toast";
import { useSettingsStore, type AccountLabelMode, type Density, type ReaderTextScale, type SearchScope } from "../stores/settings";
import { themeEntry } from "../theming";
import { useUiStore } from "../stores/ui";

/**
 * Settings (Round 2): Appearance (theme, account labels, density) and
 * About & status (app version, sidecar/commonpost health, poll cadence,
 * the read-only notice). Preferences persist via the settings store.
 * Round 3 (W1 organize) adds the Actions section. Stage 2 adds Search
 * (typed-query scope), Privacy (remote-image consent) and Accounts
 * (per-account visibility, client-side). Stage 3 (W2 drafts) adds the
 * drafts-composer switch to Actions.
 */

const settings = useSettingsStore();
const ui = useUiStore();
const mail = useMailStore();
const accounts = useAccountsStore();
const toast = useToastStore();
const compose = useComposeStore();

const appVersion = __APP_VERSION__;

const health = ref<HealthInfo | null>(null);
const healthChecking = ref(false);

async function checkHealth() {
  healthChecking.value = true;
  try {
    health.value = await getBackend().getHealth();
  } catch {
    health.value = { ok: false };
  } finally {
    healthChecking.value = false;
  }
}

/* ---- WP 4.7: the answer-cache widget (feature-detected) ---- */

const canCacheInfo = typeof getBackend().getCacheSnapshot === "function";
const cacheInfo = ref<CacheSnapshotInfo | null>(null);
const cacheChecking = ref(false);

async function refreshCacheInfo() {
  cacheChecking.value = true;
  try {
    cacheInfo.value = (await getBackend().getCacheSnapshot?.()) ?? null;
  } catch {
    cacheInfo.value = null;
  } finally {
    cacheChecking.value = false;
  }
}

/** Human "oldest cached answer" for the widget line (null when empty). */
const cacheOldestSeconds = computed(() => {
  const ages = cacheInfo.value?.entries.map((e) => e.ageMs) ?? [];
  return ages.length > 0 ? Math.round(Math.max(...ages) / 1000) : null;
});

/* ---- WP 4.3: the read-only incoming-rules card ---- */

const filterRules = ref<FilterRule[] | null>(null);

onMounted(() => {
  void checkHealth();
  // WP 4.7: the cache widget refreshes once here and on demand (button).
  if (canCacheInfo) void refreshCacheInfo();
  // Feature-detected; an errored read hides the card (never a lie).
  const backend = getBackend();
  if (typeof backend.listFilters !== "function") return;
  backend
    .listFilters!()
    .then((rules) => {
      filterRules.value = rules;
    })
    .catch(() => {
      filterRules.value = null;
    });
});

/* ---- WP 6.1: the capability matrix ---- */

const capabilities = useCapabilitiesStore();

/** One lazily-probed report drives the matrix; failure renders nothing. */
void capabilities.ensureProbed();

interface ToolRow {
  name: string;
  label: string;
  /** The disabled rows Talaria knows the addon gates off (named honestly). */
  disabledLabel?: string;
}

const TOOL_GROUPS: Array<{ label: string; rows: ToolRow[] }> = [
  {
    label: "Reads",
    rows: [
      { name: "listAccounts", label: "List accounts" },
      { name: "listFolders", label: "List folders" },
      { name: "searchMessages", label: "Search the register" },
      { name: "getMessage", label: "Read a record" },
      { name: "getMessages", label: "Batch-read records" },
      { name: "getRecentMessages", label: "Recent entries digest" },
      { name: "getAccountAccess", label: "Account access" },
    ],
  },
  {
    label: "Organize",
    rows: [
      { name: "updateMessage", label: "Mark read / flag / move / tag" },
      { name: "createFolder", label: "Create folders & saved searches" },
      { name: "applyFilters", label: "Run mail filters" },
      { name: "listFilters", label: "List mail filters" },
    ],
  },
  {
    label: "Compose",
    rows: [
      { name: "saveDraft", label: "Save drafts" },
      { name: "replyToMessage", label: "Reply (addon tool)", disabledLabel: "refused by the sidecar — replies are composed client-side" },
      { name: "forwardMessage", label: "Forward (addon tool)", disabledLabel: "refused by the sidecar — forwards are composed client-side" },
      { name: "sendMail", label: "Send mail", disabledLabel: "disabled in Thunderbird's add-on settings" },
    ],
  },
  {
    // Review fix: delete/permanence tools are not calendar or contacts —
    // they get their own group (presentation stays probe-gated).
    label: "Send & permanence",
    rows: [
      { name: "deleteMessages", label: "Delete messages", disabledLabel: "disabled in Thunderbird's add-on settings" },
      { name: "emptyTrash", label: "Empty Trash", disabledLabel: "disabled in Thunderbird's add-on settings" },
      { name: "emptyJunk", label: "Empty Junk", disabledLabel: "disabled in Thunderbird's add-on settings" },
      { name: "displayMessage", label: "Open in Thunderbird's window", disabledLabel: "disabled in Thunderbird's add-on settings" },
    ],
  },
  {
    label: "Calendar & contacts",
    rows: [
      { name: "listCalendars", label: "List calendars" },
      { name: "listEvents", label: "List events" },
      { name: "listTasks", label: "List tasks" },
      { name: "listCategories", label: "List categories" },
      { name: "listAddressBooks", label: "List address books" },
      { name: "searchContacts", label: "Search contacts" },
      { name: "getContact", label: "Read a contact" },
    ],
  },
];

/** The honest posture line, mirroring the TopBar chip. */
const capabilityPosture = computed(() => {
  if (!mail.canOrganize) {
    return { label: "read-only view", hint: "File, flag and send live in Thunderbird." };
  }
  if (capabilities.hasTool("sendMail")) {
    return { label: "send enabled (probe)", hint: "The add-on lists sendMail — the Send affordance follows this probe." };
  }
  if (mail.actionsVisible && compose.entryVisible) {
    return { label: "drafts enabled", hint: "Compose, reply, reply-all and forward save drafts. Sending stays in Thunderbird." };
  }
  if (mail.actionsVisible) {
    return { label: "organize enabled", hint: "Mark read/unread, flag, move to folder, create folder." };
  }
  return { label: "controls hidden", hint: "The courtesy switches in Actions hide the controls; the add-on keeps its tools enabled." };
});

const capMode = computed(() => capabilities.mode);

const labelModes: Array<{ value: AccountLabelMode; label: string; hint: string }> = [
  {
    value: "email",
    label: "Email address",
    hint: "Distinct even where several accounts share one identity name — the default",
  },
  {
    value: "identity",
    label: "Identity name",
    hint: "The display name of each account's default identity",
  },
];

const densities: Array<{ value: Density; label: string; hint: string }> = [
  { value: "comfortable", label: "Comfortable", hint: "Full rows with preview lines" },
  { value: "compact", label: "Compact", hint: "Tighter rows, previews hidden" },
];

/* ---- Tier 2 (WP 2.23) ---- */

const proseScales: Array<{ value: ReaderTextScale; label: string; hint: string }> = [
  { value: "s", label: "Small", hint: "14.5 px" },
  { value: "m", label: "Default", hint: "15.5 px" },
  { value: "l", label: "Large", hint: "17 px" },
];

/* ---- Stage 2 ---- */

const scopeModes: Array<{ value: SearchScope; label: string; hint: string }> = [
  { value: "all", label: "All mail", hint: "Every visible account — Trash and Junk skipped. The default." },
  { value: "account", label: "Current account", hint: "Whatever the register rail has selected" },
  { value: "folder", label: "Current folder", hint: "The folder the rail is filed under (All mail when none)" },
];

/* ---- WP 4.3: the push enrichment opt-in (a push-capable backend only) ---- */

const canRichPush = getBackend().push !== undefined;

/** Hide one account client-side; guardrail refuses the last visible one. */
function toggleAccountHidden(accountId: string, event: Event) {
  // The toggle's checked state means VISIBLE — hidden is its negation.
  const hidden = !(event.target as HTMLInputElement).checked;
  const ok = settings.setAccountHidden(accountId, hidden, accounts.accounts.length);
  if (!ok) {
    // Refused: the checkbox must snap back to its true state (still visible).
    (event.target as HTMLInputElement).checked = true;
    toast.err("At least one account must stay visible.");
    return;
  }
  accounts.reconcileVisibility();
  if (mail.messages.length > 0) void mail.refresh();
}

/** The honest posture line in About & status, per the active tier. WP 7.1:
 *  a send-enabled state when the sendMail probe passed. */
const posture = computed<"read-only" | "organize" | "organize-drafts" | "organize-hidden" | "send-enabled">(() => {
  if (compose.canSend) return "send-enabled";
  if (!mail.canOrganize) return "read-only";
  if (!settings.showActions) return "organize-hidden";
  return compose.available && settings.showComposer ? "organize-drafts" : "organize";
});

/* ---- Item 6 (owner feedback): the Appearance group COLLAPSES by
 *  default; its summary names the current choices so the collapsed card
 *  still answers "what am I looking at". ---- */
const appearanceOpen = ref(false);

const densityLabel = computed(() => densities.find((d) => d.value === settings.density)?.label ?? settings.density);
const themeName = computed(() => themeEntry(settings.resolvedThemeId)?.name ?? settings.resolvedThemeId);
const appearanceSummary = computed(
  () => `Theme: ${themeName.value} · Density: ${densityLabel.value}`,
);
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-base-200" aria-label="Settings">
    <!-- page head -->
    <div class="flex h-10 flex-none items-center gap-2 border-b border-base-300 px-3">
      <button
        type="button"
        class="btn btn-ghost btn-sm gap-1 px-2 lg:hidden"
        aria-label="Back to the register"
        @click="ui.openView('mail')"
      >
        <IconGlyph name="arrow-left" :size="14" />
      </button>
      <h2 class="flex-none text-[13px] font-semibold">Settings</h2>
      <span class="badge badge-ghost badge-sm agate ml-auto font-normal">
        v{{ appVersion }}
      </span>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div class="mx-auto w-full max-w-[680px] px-4 pb-10 pt-4">
        <!-- Appearance — COLLAPSED by default (item 6): the summary names
             the current theme and density so the closed card still says
             what it holds. -->
        <details class="card border border-base-300 bg-base-100" :open="appearanceOpen || undefined" data-testid="appearance-group">
          <summary
            class="card-body cursor-pointer list-none gap-1 p-4 md:p-5 [&::-webkit-details-marker]:hidden"
            aria-label="Appearance — expand or collapse"
            @click.prevent="appearanceOpen = !appearanceOpen"
          >
            <div class="flex items-center gap-2">
              <IconGlyph name="chevron-down" :size="13" :class="appearanceOpen ? '' : '-rotate-90'" class="text-base-content/55 transition-transform" />
              <h3 class="card-title flex-1 text-[13px] font-semibold">Appearance</h3>
            </div>
            <p class="agate pl-6 text-base-content/60" data-testid="appearance-summary">{{ appearanceSummary }}</p>
          </summary>
          <div class="card-body gap-4 border-t border-base-300 p-4 md:p-5">
            <!-- theme -->
            <fieldset class="space-y-2">
              <legend class="text-[12.5px] font-medium">Theme</legend>
              <ThemePicker />
            </fieldset>

            <hr class="border-base-300" />

            <!-- account labels -->
            <fieldset class="space-y-2">
              <legend class="text-[12.5px] font-medium">Account labels</legend>
              <p class="agate">How accounts are named in the register rail.</p>
              <div class="space-y-1.5">
                <label
                  v-for="mode in labelModes"
                  :key="mode.value"
                  class="flex cursor-pointer items-start gap-2.5 rounded-field border px-3 py-2 transition-colors"
                  :class="
                    settings.accountLabelMode === mode.value
                      ? 'border-primary bg-primary/5'
                      : 'border-base-300 hover:bg-base-300/50'
                  "
                >
                  <input
                    class="radio radio-primary radio-sm mt-0.5"
                    type="radio"
                    name="talaria-account-label-mode"
                    :value="mode.value"
                    :checked="settings.accountLabelMode === mode.value"
                    @change="settings.setAccountLabelMode(mode.value)"
                  />
                  <span class="min-w-0">
                    <span class="block text-[12.5px] font-medium">{{ mode.label }}</span>
                    <span class="agate block">{{ mode.hint }}</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <hr class="border-base-300" />

            <!-- density -->
            <fieldset class="space-y-2">
              <legend class="text-[12.5px] font-medium">List density</legend>
              <div class="flex flex-wrap gap-2">
                <label
                  v-for="option in densities"
                  :key="option.value"
                  class="flex cursor-pointer items-center gap-2.5 rounded-field border px-3 py-2 transition-colors"
                  :class="
                    settings.density === option.value
                      ? 'border-primary bg-primary/5'
                      : 'border-base-300 hover:bg-base-300/50'
                  "
                >
                  <input
                    class="radio radio-primary radio-sm"
                    type="radio"
                    name="talaria-density"
                    :value="option.value"
                    :checked="settings.density === option.value"
                    @change="settings.setDensity(option.value)"
                  />
                  <span class="min-w-0">
                    <span class="block text-[12.5px] font-medium">{{ option.label }}</span>
                    <span class="agate block">{{ option.hint }}</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <hr class="border-base-300" />

            <!-- WP 2.22: the PWA app-icon badge (feature-detected; the
                 control stays, the API quietly does nothing where absent) -->
            <label
              class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
              :class="settings.showAppBadge ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
            >
              <span class="min-w-0">
                <span class="block text-[12.5px] font-medium">Unread badge on the app icon</span>
                <span class="agate block">Mirrors the folio count onto the installed app's icon where the browser supports it. Purely cosmetic.</span>
              </span>
              <input
                class="toggle toggle-primary toggle-sm flex-none"
                type="checkbox"
                :checked="settings.showAppBadge"
                :aria-label="settings.showAppBadge ? 'The app icon badge is on' : 'The app icon badge is off'"
                data-testid="app-badge-toggle"
                @change="settings.setShowAppBadge(($event.target as HTMLInputElement).checked)"
              />
            </label>
          </div>
        </details>

        <!-- Reading & mail (item 6): the reader and the actions the
             register offers, one group. -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Reading &amp; mail</h3>

            <!-- WP 2.23: the reader's prose scale — the register never scales -->
            <fieldset class="space-y-2">
              <legend class="text-[12.5px] font-medium">Reading text size</legend>
              <p class="agate">Scales the reader and composer body only — the register keeps its columns.</p>
              <div class="flex flex-wrap gap-2">
                <label
                  v-for="option in proseScales"
                  :key="option.value"
                  class="flex cursor-pointer items-center gap-2.5 rounded-field border px-3 py-2 transition-colors"
                  :class="
                    settings.readerTextScale === option.value
                      ? 'border-primary bg-primary/5'
                      : 'border-base-300 hover:bg-base-300/50'
                  "
                >
                  <input
                    class="radio radio-primary radio-sm"
                    type="radio"
                    name="talaria-reader-text-scale"
                    :value="option.value"
                    :checked="settings.readerTextScale === option.value"
                    @change="settings.setReaderTextScale(option.value)"
                  />
                  <span class="min-w-0">
                    <span class="block text-[12.5px] font-medium">{{ option.label }}</span>
                    <span class="agate block">{{ option.hint }}</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <hr class="border-base-300" />

            <fieldset class="space-y-2" :disabled="!mail.canOrganize">
              <legend class="sr-only">Organize actions</legend>

              <label
                class="flex cursor-pointer items-center justify-between gap-3 rounded-field border border-base-300 px-3 py-2 transition-colors hover:bg-base-300/50"
              >
                <span class="min-w-0">
                  <span class="block text-[12.5px] font-medium">Mark as read on open</span>
                  <span class="agate block">Opening a record files it as read after a moment; if that fails it simply stays unread.</span>
                </span>
                <input
                  class="toggle toggle-primary toggle-sm flex-none"
                  type="checkbox"
                  :checked="settings.markReadOnOpen"
                  :aria-label="settings.markReadOnOpen ? 'Mark as read on open is on' : 'Mark as read on open is off'"
                  @change="settings.setMarkReadOnOpen(($event.target as HTMLInputElement).checked)"
                />
              </label>

              <label
                class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
                :class="settings.showActions ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
              >
                <span class="min-w-0">
                  <span class="block text-[12.5px] font-medium">Show move &amp; organize controls</span>
                  <span class="agate block">Read/unread, flag, move to folder, new folder. Turn off to return to a pure reading view — the Thunderbird add-on keeps its tools enabled either way; this switch hides the controls only.</span>
                </span>
                <input
                  class="toggle toggle-primary toggle-sm flex-none"
                  type="checkbox"
                  :checked="settings.showActions"
                  :aria-label="settings.showActions ? 'Organize controls are shown' : 'Organize controls are hidden'"
                  @change="settings.setShowActions(($event.target as HTMLInputElement).checked)"
                />
              </label>

              <label
                class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
                :class="settings.showComposer ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
              >
                <span class="min-w-0">
                  <span class="block text-[12.5px] font-medium">Drafts composer</span>
                  <span class="agate block" data-testid="composer-toggle-copy">
                    {{
                      capabilities.hasTool("sendMail")
                        ? "Compose, reply, reply-all and forward — every path saves into the Drafts folder, and Send hands the message to Thunderbird directly (the Sent copy is the durable one). Off hides the compose entry points, Send included."
                        : "Compose, reply, reply-all and forward — every path saves into the Drafts folder. Sending follows the add-on's capability probe: where sendMail is not listed, the footer says where sending happens instead."
                    }}
                  </span>
                </span>
                <input
                  class="toggle toggle-primary toggle-sm flex-none"
                  type="checkbox"
                  :checked="settings.showComposer"
                  :aria-label="settings.showComposer ? 'The drafts composer is shown' : 'The drafts composer is hidden'"
                  @change="settings.setShowComposer(($event.target as HTMLInputElement).checked)"
                />
              </label>
            </fieldset>

            <div v-if="!mail.canOrganize" class="alert alert-soft py-2.5" role="note">
              <IconGlyph name="book" :size="16" class="text-base-content/60" />
              <span class="text-[12.5px]">
                This backend does not carry the write tier — actions stay off.
              </span>
            </div>

            <div v-else class="alert alert-soft py-2.5" role="note">
              <IconGlyph :name="compose.available && settings.showComposer ? 'compose' : 'folder-in'" :size="16" class="text-base-content/60" />
              <span class="text-[12.5px]">
                <template v-if="compose.available && settings.showComposer">
                  <strong class="font-semibold">W1 organize + W2 drafts enabled</strong> — moves, folders,
                  flags, delete-to-Trash and draft composition from the register and the reader.
                  {{
                    capabilities.hasTool("sendMail")
                      ? "Send is live (probe): the composer hands mail to Thunderbird directly."
                      : "Sending follows the capability probe — where sendMail is not listed, the composer stays drafts-only."
                  }}
                </template>
                <template v-else>
                  <strong class="font-semibold">W1 organize enabled</strong> — moves, folders and
                  flags are available from the register and the reader. Deletion remains
                  Thunderbird-only: trash, junk and drafts are never offered as move targets.
                </template>
              </span>
            </div>
          </div>
        </div>

        <!-- WP 6.1: the capability matrix — what this register may do,
             straight from the probes, consistent with the posture chip -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">What this register may do</h3>

            <template v-if="capabilities.report">
              <div class="flex flex-wrap items-center gap-2">
                <span class="badge badge-ghost badge-sm agate gap-1 !font-normal" :title="capabilityPosture.hint">
                  {{ capabilityPosture.label }}
                </span>
                <span v-if="capMode" class="agate">add-on access mode: {{ capMode }}</span>
                <span class="agate ml-auto tabular">{{ capabilities.report.tools.length }} tools enabled</span>
              </div>

              <div class="grid gap-x-6 gap-y-3 md:grid-cols-2">
                <div v-for="group in TOOL_GROUPS" :key="group.label">
                  <h4 class="agate mb-1 font-semibold uppercase tracking-[0.08em] text-base-content/55">{{ group.label }}</h4>
                  <ul class="space-y-0.5">
                    <li
                      v-for="row in group.rows"
                      :key="row.name"
                      class="flex items-center gap-2 rounded-sm px-1 py-0.5 text-[12.5px]"
                    >
                      <span
                        class="status flex-none"
                        :class="capabilities.hasTool(row.name) ? 'status-success' : 'status-neutral'"
                        aria-hidden="true"
                      />
                      <span
                        class="min-w-0 flex-1 truncate"
                        :class="capabilities.hasTool(row.name) ? '' : 'text-base-content/55'"
                        :title="`${row.name} — ${capabilities.hasTool(row.name) ? 'enabled' : row.disabledLabel ?? 'not enabled'}`"
                      >
                        {{ row.label }}
                      </span>
                      <span
                        v-if="!capabilities.hasTool(row.name)"
                        class="agate flex-none max-w-[18ch] truncate text-right text-base-content/55"
                      >
                        {{ row.disabledLabel ?? "not enabled" }}
                      </span>
                    </li>
                  </ul>
                </div>
              </div>

              <p class="agate">
                Enabled tools answer the probes above; anything disabled in
                Thunderbird's add-on settings never lights up here. The legend
                mirrors the posture chip in the top bar.
              </p>

              <div v-if="capabilities.report.accounts.length" class="space-y-1">
                <h4 class="agate font-semibold uppercase tracking-[0.08em] text-base-content/55">Account access</h4>
                <p v-for="account in capabilities.report.accounts" :key="account.id" class="agate">
                  {{ account.name }} · {{ account.type }}
                </p>
              </div>
            </template>
            <p v-else-if="capabilities.probeFailed" class="agate">
              The capability probe could not be read — the matrix stays empty rather than guessing.
            </p>
            <p v-else class="agate" role="status">Asking the register what it may do…</p>
          </div>
        </div>

        <!-- Search (Stage 2): the implicit scope of typed queries -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Search</h3>

            <fieldset class="space-y-2">
              <legend class="text-[12.5px] font-medium">Search scope</legend>
              <p class="agate">Where a typed query is filed — the chip next to the results shows it.</p>
              <div class="space-y-1.5">
                <label
                  v-for="mode in scopeModes"
                  :key="mode.value"
                  class="flex cursor-pointer items-start gap-2.5 rounded-field border px-3 py-2 transition-colors"
                  :class="
                    settings.searchScope === mode.value
                      ? 'border-primary bg-primary/5'
                      : 'border-base-300 hover:bg-base-300/50'
                  "
                >
                  <input
                    class="radio radio-primary radio-sm mt-0.5"
                    type="radio"
                    name="talaria-search-scope"
                    :value="mode.value"
                    :checked="settings.searchScope === mode.value"
                    @change="settings.setSearchScope(mode.value)"
                  />
                  <span class="min-w-0">
                    <span class="block text-[12.5px] font-medium">{{ mode.label }}</span>
                    <span class="agate block">{{ mode.hint }}</span>
                  </span>
                </label>
              </div>
            </fieldset>

            <p class="agate">
              Searches you keep from the search field live in this browser (“Searches” in the
              rail, right-click removes). Virtual folders created in Thunderbird — or the
              minimal subject-contains ones created in the rail — appear under “Virtual folders”.
            </p>
          </div>
        </div>

        <!-- Privacy (Stage 2): the remote-image consent gate -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Privacy</h3>

            <label
              class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
              :class="settings.alwaysLoadRemoteImages ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
            >
              <span class="min-w-0">
                <span class="block text-[12.5px] font-medium">Always load remote images</span>
                <span class="agate block">Render external images in every record without asking. Tracking pixels declared at 2 px or smaller are never requested; pixels that only reveal their size on load are removed from the record.</span>
              </span>
              <input
                class="toggle toggle-primary toggle-sm flex-none"
                type="checkbox"
                :checked="settings.alwaysLoadRemoteImages"
                :aria-label="settings.alwaysLoadRemoteImages ? 'Remote images always load' : 'Remote images load per message'"
                @change="settings.setAlwaysLoadRemoteImages(($event.target as HTMLInputElement).checked)"
              />
            </label>

            <label
              class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
              :class="settings.neverAskRemoteImages ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
            >
              <span class="min-w-0">
                <span class="block text-[12.5px] font-medium">Never ask</span>
                <span class="agate block">Keep remote images stripped silently — no placeholder card, no per-message “Load images”.</span>
              </span>
              <input
                class="toggle toggle-primary toggle-sm flex-none"
                type="checkbox"
                :checked="settings.neverAskRemoteImages"
                :aria-label="settings.neverAskRemoteImages ? 'Remote images never load, no prompt' : 'Remote images ask per message'"
                @change="settings.setNeverAskRemoteImages(($event.target as HTMLInputElement).checked)"
              />
            </label>

            <p class="agate">
              Default: images are blocked per record with a “Load images” button —
              consent lasts for the session, then the record asks again.
            </p>

            <!-- Owner decision (item 7): the per-sender-domain whitelist —
                 "Always allow from <domain>" from the consent card lands here;
                 entries load images WITHOUT asking, tracked pixels included. -->
            <div
              v-if="settings.remoteImageDomains.length"
              class="space-y-1.5"
              data-testid="remote-image-whitelist"
            >
              <h4 class="agate font-semibold uppercase tracking-[0.08em] text-base-content/55">
                Senders whose images always load
              </h4>
              <div
                v-for="domain in settings.remoteImageDomains"
                :key="domain"
                class="flex items-center gap-2 rounded-field border border-base-300 px-3 py-1.5"
              >
                <IconGlyph name="image" :size="13" class="flex-none text-base-content/55" />
                <span class="min-w-0 flex-1 truncate text-[12.5px]">{{ domain }}</span>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs btn-circle flex-none"
                  :aria-label="`Forget ${domain} — ask for consent again`"
                  :title="`Forget ${domain}`"
                  @click="settings.removeSenderDomain(domain)"
                >
                  <IconGlyph name="close" :size="12" />
                </button>
              </div>
              <p class="agate text-base-content/55">
                Exact domain match only — github.com never covers mail.github.com.
                Removing an entry asks for consent again on the next record.
              </p>
            </div>
            <p v-else class="agate text-base-content/55">
              No sender is remembered yet — “Always allow from …” in the record sheet
              adds a domain here. Its images then load without asking, tracked pixels
              included; remove an entry to ask again.
            </p>

            <!-- WP 4.3: the push enrichment opt-in (count-only is the default) -->
            <hr class="border-base-300" />
            <label
              v-if="canRichPush"
              class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
              :class="settings.richPush ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
            >
              <span class="min-w-0">
                <span class="block text-[12.5px] font-medium">Sender and subject in push notifications</span>
                <span class="agate block">Push notifications normally carry an unread count only. Turn this on to include the sender and subject — this text is visible on the lock screen before you unlock the device. Clicking the notification opens that record.</span>
              </span>
              <input
                class="toggle toggle-primary toggle-sm flex-none"
                type="checkbox"
                :checked="settings.richPush"
                :aria-label="settings.richPush ? 'Push notifications include sender and subject' : 'Push notifications carry an unread count only'"
                data-testid="rich-push-toggle"
                @change="settings.setRichPush(($event.target as HTMLInputElement).checked)"
              />
            </label>
            <p v-if="canRichPush" class="agate">
              Default: count only. The choice applies to this browser's push subscription
              and updates the stored record right away.
            </p>

            <!-- WP 4.5: the offline body cache opt-in (privacy: bodies
                 persist in the browser profile's disk storage) -->
            <hr class="border-base-300" />
            <label
              class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
              :class="settings.offlineBodyCache ? 'border-primary bg-primary/5' : 'border-base-300 hover:bg-base-300/50'"
            >
              <span class="min-w-0">
                <span class="block text-[12.5px] font-medium">Keep opened records for offline</span>
                <span class="agate block">Opened records stay readable without a connection (PWA on a phone, flaky links). The record texts persist in this browser's profile storage — up to 100 entries, oldest evicted. Filing or deleting a record clears its copy; switching this off clears all of them.</span>
              </span>
              <input
                class="toggle toggle-primary toggle-sm flex-none"
                type="checkbox"
                :checked="settings.offlineBodyCache"
                :aria-label="settings.offlineBodyCache ? 'Opened records are kept for offline' : 'Opened records are not kept offline'"
                data-testid="offline-body-toggle"
                @change="settings.setOfflineBodyCache(($event.target as HTMLInputElement).checked)"
              />
            </label>
            <p class="agate">
              Default: off — records always come from the register. The cache holds the
              records as Thunderbird stored them; image consent still applies on every
              render, online and offline.
            </p>
          </div>
        </div>

        <!-- WP 4.3: Incoming rules (read-only) — sits between Privacy and
             Accounts; hidden when the seam lacks the read or it errored -->
        <div v-if="filterRules !== null" class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Incoming rules</h3>
            <p class="agate">
              The mail filters Thunderbird applies on arrival — the ones marked
              “manual” answer the register’s “Run filters” button.
            </p>

            <div class="overflow-x-auto">
              <table class="table table-sm">
                <thead>
                  <tr class="agate">
                    <th>Rule</th>
                    <th>Status</th>
                    <th>Runs on button</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="rule in filterRules" :key="rule.name">
                    <td class="max-w-[22ch]">
                      <span class="block truncate text-[12.5px] font-medium">{{ rule.name }}</span>
                      <span v-if="rule.conditions?.length" class="agate block truncate">{{ rule.conditions.join(" · ") }}</span>
                    </td>
                    <td>
                      <span class="flex items-center gap-1.5">
                        <span class="status" :class="rule.enabled ? 'status-success' : 'status-neutral'" aria-hidden="true" />
                        <span class="agate">{{ rule.enabled ? "enabled" : "disabled" }}</span>
                      </span>
                    </td>
                    <td>
                      <span v-if="rule.manual" class="badge badge-outline badge-sm agate !h-auto !py-0.5 !font-normal">manual</span>
                      <span v-else class="agate text-base-content/55">on arrival</span>
                    </td>
                    <td class="max-w-[18ch]">
                      <span class="agate block truncate">{{ rule.actions?.join(" · ") || "—" }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="alert alert-soft py-2.5" role="note">
              <IconGlyph name="eye-off" :size="16" class="text-base-content/60" />
              <span class="text-[12.5px]">
                Rules are edited in Thunderbird — nothing here writes.
              </span>
            </div>
          </div>
        </div>

        <!-- Accounts (Stage 2): per-account visibility -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-4 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Accounts</h3>
            <p class="agate">
              Hidden accounts drop out of the rail, the register and the tallies —
              in this browser only. Thunderbird keeps indexing them; a search or
              the live tally can still surface their mail elsewhere.
            </p>

            <div class="space-y-1.5">
              <label
                v-for="account in accounts.accounts"
                :key="account.id"
                class="flex cursor-pointer items-center justify-between gap-3 rounded-field border px-3 py-2 transition-colors"
                :class="
                  settings.hiddenAccountIds.includes(account.id)
                    ? 'border-base-300 bg-base-300/40 opacity-75'
                    : 'border-base-300 hover:bg-base-300/50'
                "
              >
                <!-- contain:inline-size: the label line must never set the
                     card's intrinsic width (truncate keeps it on one line) -->
                <span class="flex min-w-0 flex-1 items-center gap-2 [contain:inline-size]">
                  <span
                    class="account-chip flex-none"
                    :style="{ background: `var(--acct-${account.colorIndex})` }"
                    aria-hidden="true"
                  />
                  <span class="min-w-0">
                    <span class="block truncate text-[12.5px] font-medium">{{ settings.accountLabel(account) }}</span>
                    <span class="agate block truncate">{{ account.email }} · {{ accounts.accountUnread(account.id) }} unread</span>
                  </span>
                </span>
                <input
                  class="toggle toggle-sm flex-none"
                  type="checkbox"
                  :checked="!settings.hiddenAccountIds.includes(account.id)"
                  :aria-label="settings.hiddenAccountIds.includes(account.id) ? `Show ${account.email}` : `Hide ${account.email}`"
                  @change="toggleAccountHidden(account.id, $event)"
                />
              </label>
            </div>

            <div v-if="accounts.hasHiddenAccounts" class="alert alert-soft py-2.5" role="note">
              <IconGlyph name="eye-off" :size="16" class="text-base-content/60" />
              <span class="text-[12.5px]">
                {{ settings.hiddenAccountIds.length }} of {{ accounts.accounts.length }} accounts hidden.
                The folio in the top bar counts visible accounts only; the sidecar’s
                live feed still sees everything.
              </span>
            </div>
          </div>
        </div>

        <!-- Status (item 6): the live ops facts — versions, backend
             health, feed cadence, cache. -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-3 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">Status</h3>

            <!-- minmax(0,1fr): the value column must shrink below the
                 longest line (truncate handles the rest) — an auto minimum
                 here blew the card past the phone viewport -->
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5">
              <template v-if="health?.version">
                <dt class="agate w-28 text-right">Sidecar</dt>
                <dd class="min-w-0 text-[12.5px] tabular">
                  v{{ health.version }}
                  <template v-if="health.imageTag"> · image {{ health.imageTag }}</template>
                </dd>
              </template>

              <dt class="agate w-28 text-right">Backend</dt>
              <dd class="flex min-w-0 items-center gap-2">
                <span
                  v-if="health"
                  class="status"
                  :class="health.commonpost?.reachable ? 'status-success' : 'status-error'"
                  aria-hidden="true"
                />
                <span class="min-w-0 truncate text-[12.5px]">
                  <template v-if="health?.commonpost?.reachable">
                    sidecar up · {{ health.commonpost.serverInfo?.name ?? "commonpost" }}
                    <template v-if="health.commonpost.serverInfo?.version">
                      v{{ health.commonpost.serverInfo.version }}</template>
                    <template v-if="health.commonpost.port"> · port {{ health.commonpost.port }}</template>
                  </template>
                  <template v-else-if="health">sidecar unreachable</template>
                  <template v-else>checking…</template>
                </span>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs btn-circle"
                  :aria-label="healthChecking ? 'Checking backend' : 'Check backend status'"
                  :title="healthChecking ? 'Checking…' : 'Check status'"
                  @click="checkHealth"
                >
                  <IconGlyph name="refresh" :size="12" :class="healthChecking ? 'animate-spin' : ''" />
                </button>
              </dd>

              <dt class="agate w-28 text-right">Live updates</dt>
              <dd class="min-w-0 text-[12.5px]" data-testid="feed-status">
                <span v-if="mail.feedLine && mail.feedPollError" class="text-error">{{ mail.feedLine }}</span>
                <template v-else-if="mail.feedLine">{{ mail.feedLine }}</template>
                <template v-else>
                  SSE stream with a 15 s heartbeat; the unread tally is re-checked every 60 s.
                </template>
              </dd>

              <dt class="agate w-28 text-right">Uptime</dt>
              <dd class="min-w-0 text-[12.5px] tabular">
                <template v-if="health?.uptime">{{ Math.round(health.uptime / 60) }} min sidecar uptime</template>
                <template v-else>—</template>
              </dd>
            </dl>

            <!-- WP 4.7: what the sidecar currently holds cached answers for
                 (tool names + ages, refreshed on demand — never payloads) -->
            <div v-if="canCacheInfo" class="space-y-1">
              <div class="flex items-center gap-2">
                <h4 class="agate flex-1 font-semibold uppercase tracking-[0.08em] text-base-content/55">Cached answers</h4>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs btn-circle"
                  :aria-label="cacheChecking ? 'Reading cache stats' : 'Refresh cache stats'"
                  :title="cacheChecking ? 'Reading…' : 'Refresh'"
                  @click="refreshCacheInfo"
                >
                  <IconGlyph name="refresh" :size="12" :class="cacheChecking ? 'animate-spin' : ''" />
                </button>
              </div>
              <p v-if="cacheInfo" class="agate" data-testid="cache-widget">
                cached answers: {{ cacheInfo.size }}<template v-if="cacheOldestSeconds !== null">, oldest {{ cacheOldestSeconds }} s</template>
              </p>
              <p v-else class="agate" role="status">Reading the cache stats…</p>
            </div>
          </div>
        </div>

        <!-- About (item 6): the app version and the honest posture notice. -->
        <div class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body gap-3 p-4 md:p-5">
            <h3 class="card-title text-[13px] font-semibold">About</h3>

            <p class="text-[12.5px] tabular">Talaria v{{ appVersion }}</p>

            <div class="alert alert-soft py-2.5" role="note">
              <IconGlyph name="book" :size="16" class="text-base-content/60" />
              <span v-if="posture === 'send-enabled'" class="text-[12.5px]">
                <strong class="font-semibold">Send + organize + drafts.</strong>
                The add-on lists sendMail — the composer's Send button hands the
                message to Thunderbird's outbox (replies sent this way carry no
                threading headers yet). Organize, drafts and the delete-to-Trash
                flow keep their documented behavior.
              </span>
              <span v-else-if="posture === 'organize-drafts'" class="text-[12.5px]">
                <strong class="font-semibold">Organize + drafts tier (W1 + W2).</strong>
                Read/unread, flag, move, folder creation and draft-only composition
                (reply, reply-all, forward, new mail) are enabled. Sending is not part
                of Talaria — drafts wait in your mailbox for Thunderbird or your phone.
                Deletion stays in Thunderbird.
              </span>
              <span v-else-if="posture === 'organize'" class="text-[12.5px]">
                <strong class="font-semibold">Organize tier (W1).</strong>
                Mark read/unread, flag, move and folder creation are enabled
                server-side and in this view. Compose, drafts and every kind of
                deletion stay in Thunderbird.
              </span>
              <span v-else-if="posture === 'organize-hidden'" class="text-[12.5px]">
                <strong class="font-semibold">Reading view.</strong>
                The organize controls are hidden (Actions, above); send, drafts
                and deletion stay in Thunderbird regardless.
              </span>
              <span v-else class="text-[12.5px]">
                <strong class="font-semibold">Read-only view.</strong>
                Every write tool is disabled server-side. Reading, searching and
                filing views only — compose, move and delete stay in Thunderbird.
              </span>
            </div>

            <p v-if="ui.backendKind === 'mock'" class="agate text-warning" role="status">
              Demo data — mock backend. Settings still persist, but nothing here
              talks to Thunderbird.
            </p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
