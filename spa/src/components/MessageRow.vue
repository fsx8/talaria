<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { computed, onBeforeUnmount, ref } from "vue";
import IconGlyph, { type IconName } from "./IconGlyph.vue";
import InitialAvatar from "./ui/InitialAvatar.vue";
import { listDate, parseAddress, selfRecipientKind, senderName } from "../composables/format";
import { INITIAL_SWIPE, swipeMove, swipeShouldCommit, swipeTravel } from "../composables/swipe";
import type { GroupRow, MessageSummary } from "../api";
import { useAccountsStore } from "../stores/accounts";
import { useMailStore } from "../stores/mail";
import { useSettingsStore } from "../stores/settings";
import { useUiStore } from "../stores/ui";

/**
 * One register row. W1 organize (Round 3): hover-revealed read/flag
 * toggles (overlay — the row grid never shifts, the virtualizer keeps its
 * measurements) and, in batch mode, a leading checkbox column. Stage 3:
 * drafts-folder rows file under the recipient's name — the author of a
 * draft is always you. WP 1.2/1.6 add the agate extras (matched attachment
 * names, ×N copies). WP 1.5 adds the compact group-row variant
 * (conversations/senders modes — a group is not a message: no hover
 * actions, no checkbox).
 */

const props = defineProps<{
  summary?: MessageSummary;
  group?: GroupRow;
  selected: boolean;
  derivedAttachments?: boolean;
}>();
const emit = defineEmits<{
  open: [];
  context: [payload: { x: number; y: number; phone: boolean }];
}>();

const mail = useMailStore();
const accounts = useAccountsStore();
const settings = useSettingsStore();
const ui = useUiStore();

/* ---- WP 2.5/2.20: the row's phone gesture — ONE classifier owns it.
 * Vertical scroll wins (touch-action: pan-y); the long-press owns the
 * sub-8px hold; horizontal travel beyond engages the swipe. Every
 * listener stays passive — no preventDefault needed with pan-y. ---- */

const PRESS_MS = 550;
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let snapTimer: ReturnType<typeof setTimeout> | null = null;
const gestureStart = ref<{ x: number; y: number } | null>(null);

/** The swipe tier needs the organize gates: actions visible, not in batch
 *  selection, on the phone. The long-press menu stays outside this gate
 *  (it degrades to copy/search in read-only mode). */
const swipeActive = computed(() => ui.isPhone && !mail.selectMode && mail.actionsVisible);

const swipe = ref(INITIAL_SWIPE);
const snappingBack = ref(false);

function cancelPressTimer() {
  if (pressTimer) {
    clearTimeout(pressTimer);
    pressTimer = null;
  }
}

function onTouchStart(event: TouchEvent) {
  cancelPressTimer();
  if (snapTimer) {
    clearTimeout(snapTimer);
    snapTimer = null;
  }
  snappingBack.value = false;
  swipe.value = INITIAL_SWIPE;
  gestureStart.value = null;
  if (!ui.isPhone || event.touches.length !== 1) return;
  const touch = event.touches[0]!;
  gestureStart.value = { x: touch.clientX, y: touch.clientY };
  const target = event.currentTarget as HTMLElement;
  pressTimer = setTimeout(() => {
    pressTimer = null;
    target.focus?.();
    const rect = target.getBoundingClientRect();
    emit("context", { x: rect.left + rect.width / 2, y: rect.bottom, phone: true });
  }, PRESS_MS);
}

function onTouchMove(event: TouchEvent) {
  if (!gestureStart.value || event.touches.length !== 1) return;
  const touch = event.touches[0]!;
  const dx = touch.clientX - gestureStart.value.x;
  const dy = touch.clientY - gestureStart.value.y;
  if (!swipeActive.value) return;
  const next = swipeMove(swipe.value, dx, dy);
  if (next.engaged && !swipe.value.engaged) cancelPressTimer(); // the swipe owns the gesture now
  swipe.value = next;
}

function releaseSwipe(committed: boolean) {
  const state = swipe.value;
  gestureStart.value = null;
  cancelPressTimer();
  if (state.engaged && swipeActive.value && committed && swipeShouldCommit(state.dx)) {
    commitSwipe(state.dx);
  } else if (state.engaged) {
    // Snap back inside the motion rule (≤120 ms two-frame step).
    snappingBack.value = true;
    snapTimer = setTimeout(() => {
      snapTimer = null;
      snappingBack.value = false;
    }, 140);
  }
  swipe.value = INITIAL_SWIPE;
}

function commitSwipe(dx: number) {
  if (!props.summary) return;
  const ref = { id: props.summary.id, folderPath: props.summary.folderPath };
  if (dx > 0) {
    void mail.setRead([ref], !props.summary.read);
  } else {
    void mail.archiveItems([ref]); // WP 2.10: fallback toast when no Archive
  }
}

function onTouchEnd() {
  releaseSwipe(true);
}

function onTouchCancel() {
  releaseSwipe(false);
}

/** The tracked translate + the snap-back transition (never while tracking). */
const swipeStyle = computed(() => {
  if (!swipe.value.engaged) return snappingBack.value ? { transition: "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)" } : {};
  return { transform: `translateX(${swipeTravel(swipe.value.dx)}px)`, transition: "none" };
});

/** The reveal hint at the edge the swipe opens — neutral tint, no red. */
const swipeHint = computed(() => {
  if (!swipe.value.engaged) return null;
  return swipe.value.dx > 0 ? (props.summary?.read ? "mail" : "mail-open") : "archive";
});

/** Armed: travel past the commit threshold — the hint scales up and takes
 *  its action tint so the thumb knows the gesture will land. */
const swipeArmed = computed(() => swipe.value.engaged && swipeShouldCommit(swipe.value.dx));

function onContextmenu(event: MouseEvent) {
  (event.currentTarget as HTMLElement)?.focus?.();
  emit("context", { x: event.clientX, y: event.clientY, phone: false });
}

/** Keyboard: Shift+F10 or the Menu key opens on the focused row. */
function onRowKeydown(event: KeyboardEvent) {
  const menuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
  if (!menuKey) return;
  event.preventDefault();
  const el = event.currentTarget as HTMLElement;
  el?.focus?.();
  const rect = el.getBoundingClientRect();
  emit("context", { x: rect.left + rect.width / 2, y: rect.bottom, phone: ui.isPhone });
}

const isDraft = computed(() =>
  props.summary ? accounts.folderByPath(props.summary.folderPath)?.kind === "drafts" : false,
);

/* Second edition: the avatar IS the identity column — the hue-tinted
 * initial carries whose mail this is (the account hue rides it, so the
 * All-mail provenance chip retired). The unread mark moves ONTO the
 * avatar (weight + dot — never color alone). */
const avatarName = computed(() => {
  if (props.group) return props.group.label;
  if (!props.summary) return "?";
  if (isDraft.value) {
    const first = props.summary.recipients.split(/[,;]+/)[0]?.trim();
    return first ? parseAddress(first).name : "?";
  }
  return senderName(props.summary.author);
});
const avatarHue = computed<number | null>(() => {
  if (!props.summary) return 1;
  // Scoped views file under one account — the hue would carry no
  // provenance (second edition intent, review fix: it was never actually
  // enforced; the disc stays, hue-less). The tier2 avatar probe pins it.
  if (accounts.scopeFolder !== null) return null;
  const accountId = accounts.accountOfFolder(props.summary.folderPath);
  const account = accounts.accounts.find((a) => a.id === accountId);
  return account ? settings.accountHue(account) : 1;
});

/** The hover quick-actions overlay is rendered at all? (Drives review
 *  #22's date fade: the date gives way while the cluster is up.) */
const showRowActions = computed(
  () => mail.canDelete && !accounts.scopeIsDiscarded && !mail.selectMode,
);

/** WP 2.7: shift-click on the checkbox checks the anchor→clicked range.
 *  The click event (which carries shiftKey) fires BEFORE the change event —
 *  remember the modifier there, act on the store in the change handler, and
 *  let the store-driven :checked paint the result. */
let checkboxShift = false;
function onCheckboxClick(event: MouseEvent) {
  checkboxShift = event.shiftKey;
}
function onCheckboxChange() {
  if (!props.summary) return;
  if (checkboxShift && mail.selectAnchorId) mail.checkRange(props.summary.id);
  else mail.toggleChecked(props.summary.id);
}

/** WP 2.2: the provenance chip — only in the unified All-mail view with
 *  more than one visible account; drafts rows skip it (they are yours). */
const accountChip = computed(() => {
  if (!props.summary || isDraft.value) return null;
  if (accounts.scopeFolder !== null || accounts.visibleAccounts.length <= 1) return null;
  const accountId = accounts.accountOfFolder(props.summary.folderPath);
  return accounts.accounts.find((a) => a.id === accountId) ?? null;
});

/** WP 2.9 (amended by review #21): only the NON-OBVIOUS self case carries
 *  a badge — "Cc me" is information ("why am I on this?"); "To me" on
 *  eight of ten rows was noise. The matcher keeps its to/cc/none shape
 *  (selfMatch.spec pins it); the row shows the cc case only. */
const selfCc = computed(() => {
  if (!props.summary || isDraft.value) return false;
  return selfRecipientKind(props.summary.recipients, props.summary.ccList, accounts.selfAddresses) === "cc";
});
const line1 = computed(() => {
  if (props.group) return props.group.label;
  if (!props.summary) return "";
  if (isDraft.value) {
    const to = props.summary.recipients.trim();
    return to ? `To: ${parseAddress(to.split(/[,;]+/)[0]!.trim()).name}` : "To: (no recipient)";
  }
  return senderName(props.summary.author);
});

/** The row option's accessible NAME (review fix): sender/subject/state
 *  only. Without an explicit label the name accumulated every descendant —
 *  including the hover action cluster ("Delete entry (moves to Trash) Flag
 *  Mark read…"). The visuals keep their own texts; this names the row. */
const rowAriaLabel = computed(() => {
  if (!props.summary) return "";
  const state = [
    props.summary.read ? null : "unread",
    props.summary.flagged ? "flagged" : null,
    hasClip.value ? "has attachments" : null,
  ]
    .filter(Boolean)
    .join(", ");
  const subject = props.summary.subject || "(no subject)";
  return state ? `${line1.value} — ${subject} (${state})` : `${line1.value} — ${subject}`;
});
const dateLabel = computed(() => listDate(props.group?.latestDate ?? props.summary?.date ?? ""));
const hasClip = computed(() =>
  props.summary ? (props.summary.hasAttachments ?? props.derivedAttachments) : false,
);

/** WP 1.6: where the other copies live, resolved to folder names. */
const copiesLabel = computed(() => {
  const locs = props.summary?.dupLocations;
  if (!locs || locs.length === 0) return null;
  const names = locs.map((p) => accounts.folderByPath(p)?.name ?? p);
  return { count: locs.length, names: names.join(", ") };
});

/* ---- WP 2.6: the drag payload — the row alone, or the whole checked
 *  batch when the dragged row is itself checked (select mode). Carries
 *  MessageRef pairs as application/x-talaria-rows with a text/plain
 *  fallback; the rail's drop targets resolve and gate them. ---- */
function onDragstart(event: DragEvent) {
  if (!props.summary || ui.isPhone) return;
  const draggedChecked = mail.checkedItems.some((item) => item.id === props.summary!.id);
  const items = mail.selectMode && draggedChecked
    ? mail.checkedItems
    : [{ id: props.summary.id, folderPath: props.summary.folderPath }];
  const payload = JSON.stringify({ items });
  event.dataTransfer?.setData("application/x-talaria-rows", payload);
  event.dataTransfer?.setData("text/plain", payload);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function toggleRead() {
  if (!props.summary) return;
  mail.setRead([{ id: props.summary.id, folderPath: props.summary.folderPath }], !props.summary.read);
}
function toggleFlag() {
  if (!props.summary) return;
  mail.setFlagged([{ id: props.summary.id, folderPath: props.summary.folderPath }], !props.summary.flagged);
}

/* ---- Second edition: prefetch on intent. A desktop hover/focus dwell of
 *  250 ms fires the detail fetch into the mail store's cache, so opening
 *  the row is instant (the reader shows the skeleton only when the answer
 *  genuinely outran the pointer). Never on touch — no hover there. ---- */
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

/** Leaving the row before the dwell cancels the pending fetch (review
 *  fix, Greptile P2 + CodeRabbit): a fast pointer sweep across many rows
 *  used to fire every body it crossed, 250 ms after each entry. */
function cancelPrefetch() {
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
}
onBeforeUnmount(cancelPrefetch);

function queuePrefetch(event: PointerEvent | FocusEvent) {
  if (!props.summary || ui.isPhone) return;
  if ("pointerType" in event && event.pointerType === "touch") return;
  if (prefetchTimer) clearTimeout(prefetchTimer);
  const row = { id: props.summary.id, folderPath: props.summary.folderPath };
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void mail.prefetch(row);
  }, 250);
}
</script>

<template>
  <!-- group row (WP 1.5): avatar · label · count · unread · latest date -->
  <button
    v-if="group"
    class="register-row grid w-full grid-cols-[38px_1fr] gap-x-3 px-4 text-left transition-colors"
    :class="selected ? 'bg-primary/10 active-rule' : 'bg-transparent'"
    role="option"
    :aria-selected="selected"
    @click="mail.openGroupLatest(group)"
  >
    <span class="relative flex justify-center pt-[2px]" aria-hidden="true">
      <InitialAvatar :name="avatarName" :hue="1" size="md" />
      <span v-if="group.unread > 0" class="unread-dot absolute right-0 top-[1px] ring-2 ring-[var(--color-base-100)]" />
    </span>
    <span class="min-w-0">
      <span class="flex items-baseline gap-2">
        <span
          class="min-w-0 flex-1 truncate text-[14px] leading-[1.45]"
          :class="group.unread > 0 ? 'font-medium' : 'font-normal text-base-content/70'"
        >{{ group.label }}</span>
        <span class="badge badge-ghost badge-sm agate flex-none gap-1 !font-normal" :title="`${group.count} entries in this group`">
          {{ group.count }}
        </span>
        <time class="agate flex-none" :datetime="group.latestDate">{{ dateLabel }}</time>
      </span>
      <span class="mt-0.5 block truncate text-[12.5px] leading-[1.4] text-base-content/65">{{ group.detail }}</span>
    </span>
  </button>

  <div
    v-else-if="summary"
    class="group/row relative transition-colors"
    :class="[selected ? 'bg-primary/10 active-rule' : 'bg-transparent hover:bg-base-200/60']"
    role="option"
    :aria-selected="selected"
    :aria-label="rowAriaLabel"
  >
    <!-- the swipe reveal edge (WP 2.20): a full-height action strip behind
         the row on the edge the gesture opens — primary tint for the
         read/unread side, secondary for archive; red stays reserved -->
    <span
      v-if="swipe.engaged"
      class="absolute inset-y-1 z-0 w-1 rounded-full"
      :class="swipe.dx > 0 ? 'left-0 bg-primary/50' : 'right-0 bg-secondary/60'"
      aria-hidden="true"
    />
    <!-- the swipe reveal hint: the glyph scales up when the gesture is
         armed (past the commit threshold) -->
    <span
      v-if="swipeHint"
      class="swipe-hint transition-transform"
      :class="[swipe.dx > 0 ? 'left-2' : 'right-2', swipeArmed ? 'scale-125 bg-primary/15 text-primary' : '']"
      aria-hidden="true"
    >
      <IconGlyph :name="swipeHint as IconName" :size="16" />
    </span>
    <button
      class="register-row relative z-[1] grid w-full gap-x-3 px-4 text-left"
      :class="mail.selectMode ? 'grid-cols-[38px_20px_1fr]' : 'grid-cols-[38px_1fr]'"
      :data-row-id="summary.id"
      :data-folder-path="summary.folderPath"
      :data-sender-email="parseAddress(summary.author).email"
      :draggable="!ui.isPhone"
      :style="swipeStyle"
      @click="mail.selectMode ? mail.toggleChecked(summary.id) : emit('open')"
      @contextmenu.prevent="onContextmenu"
      @keydown="onRowKeydown"
      @dragstart="onDragstart"
      @pointerenter="queuePrefetch"
      @pointerleave="cancelPrefetch"
      @focus="queuePrefetch"
      @blur="cancelPrefetch"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd()"
      @touchmove.passive="onTouchMove"
      @touchcancel.passive="onTouchCancel()"
    >
      <!-- the avatar column: hue-tinted identity disc; the unread mark
           rides its corner (dot + heavier ink — never color alone) -->
      <span
        class="relative flex justify-center pt-[2px]"
        :data-account-chip="accountChip ? accountChip.id : null"
        :title="accountChip ? `Filed under ${settings.accountLabel(accountChip)}` : undefined"
      >
        <InitialAvatar :name="avatarName" :hue="avatarHue" size="md" />
        <span v-if="!summary.read" class="unread-dot absolute right-0 top-0 ring-2 ring-[var(--color-base-100)]" aria-hidden="true" />
      </span>

      <!-- batch checkbox column (selection mode only) -->
      <span
        v-if="mail.selectMode"
        class="flex justify-center pt-[10px]"
        @click.stop.prevent
      >
        <input
          type="checkbox"
          class="checkbox checkbox-xs"
          :checked="mail.checkedIds.includes(summary.id)"
          :aria-label="mail.checkedIds.includes(summary.id) ? 'Remove from selection' : 'Add to selection'"
          @click.stop="onCheckboxClick"
          @change.stop="onCheckboxChange"
        />
      </span>

      <span class="min-w-0">
        <!-- line 1: sender [draft chip] [cc-me] · glyphs · date -->
        <span class="flex items-baseline gap-2">
          <span
            class="min-w-0 flex-1 truncate text-[14px] leading-[1.5]"
            :class="summary.read ? 'font-normal text-base-content/70' : 'font-medium'"
          >{{ line1 }}</span>
          <span
            v-if="isDraft"
            class="badge badge-soft badge-warning agate flex-none !font-semibold uppercase tracking-[0.04em]"
            title="A draft — opening it opens the composer"
          >
            Draft
          </span>
          <span
            v-if="selfCc"
            class="badge badge-ghost badge-sm agate flex-none !font-normal"
            title="Your address is on the Cc line"
          >
            Cc me
          </span>
          <span class="flex flex-none items-center gap-1.5">
            <IconGlyph
              v-if="summary.flagged"
              name="flag"
              :size="13"
              class="text-warning"
              aria-label="Flagged"
            />
            <IconGlyph
              v-if="hasClip"
              name="paperclip"
              :size="13"
              class="text-base-content/55"
              aria-label="Has attachments"
            />
            <!-- review #22: the date fades out while the quick-action
                 cluster (pinned over the date slot) is visible on
                 hover/focus — no more reading "10:17 PM" through three
                 circular buttons -->
            <time
              class="agate"
              :class="showRowActions ? 'transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0' : ''"
              :datetime="summary.date"
            >{{ dateLabel }}</time>
          </span>
        </span>

        <!-- line 2: subject (semibold when unread) -->
        <span
          class="mt-1 block truncate text-[14px] leading-[1.5]"
          :class="summary.read ? 'font-normal text-base-content/85' : 'font-semibold'"
        >{{ summary.subject }}</span>

        <!-- line 3: preview (+ matched attachments / copies, WP 1.2/1.6) -->
        <span class="row-preview mt-1 block truncate text-[12.5px] leading-[1.5] text-base-content/65">
          <template v-if="summary.matchedAttachments && summary.matchedAttachments.length > 0">
            <IconGlyph name="paperclip" :size="11" class="mr-0.5 inline align-[-1px] text-base-content/55" />
            Matched: {{ summary.matchedAttachments.map((a) => a.name).join(", ") }} — {{ summary.preview }}
          </template>
          <template v-else>{{ summary.preview }}</template>
        </span>

        <!-- WP 1.6: the copies line (explicit queries only — the field is
             not requested on the default view, keeping its cache key) -->
        <span
          v-if="copiesLabel"
          class="agate mt-0.5 block truncate"
          :title="`Also filed under: ${copiesLabel.names}`"
        >
          ×{{ copiesLabel.count + 1 }} copies — also under {{ copiesLabel.names }}
        </span>
      </span>
    </button>

    <!-- quick actions: hover overlay, right-aligned over the date slot.
         Confirmation-free by design — both toggles are reversible, and so
         is delete (WP 7.2: Trash semantics + undo slip). Hidden entirely
         in the Discarded scopes (WP 1.7). -->
    <div
      v-if="showRowActions"
      class="row-actions absolute right-1 top-1/2 z-[2] flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100"
    >
      <button
        type="button"
        class="btn btn-ghost btn-circle h-8 w-8 touch-target border-base-300 bg-base-100/90 [--hit-inset:-6px] text-base-content/65 hover:text-error"
        title="Delete — moves to Trash (undo from the slip)"
        aria-label="Delete entry (moves to Trash)"
        @click.stop="mail.deleteItems([{ id: summary.id, folderPath: summary.folderPath }])"
      >
        <IconGlyph name="trash" :size="14" />
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-circle h-8 w-8 touch-target border-base-300 bg-base-100/90 [--hit-inset:-6px]"
        :class="summary.flagged ? 'text-warning' : 'text-base-content/65'"
        :title="summary.flagged ? 'Remove flag' : 'Flag'"
        :aria-label="summary.flagged ? 'Remove flag' : 'Flag'"
        @click.stop="toggleFlag"
      >
        <IconGlyph name="flag" :size="14" />
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-circle h-8 w-8 touch-target border-base-300 bg-base-100/90 [--hit-inset:-6px]"
        :class="summary.read ? 'text-base-content/65' : 'text-primary'"
        :title="summary.read ? 'Mark unread' : 'Mark read'"
        :aria-label="summary.read ? 'Mark unread' : 'Mark read'"
        @click.stop="toggleRead"
      >
        <IconGlyph :name="summary.read ? 'mail' : 'mail-open'" :size="14" />
      </button>
    </div>
  </div>
</template>
