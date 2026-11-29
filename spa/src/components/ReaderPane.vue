<script setup lang="ts">
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { marked } from "marked";
import { computed, nextTick, ref, watch } from "vue";
import AccountIcon from "./AccountIcon.vue";
import IconGlyph from "./IconGlyph.vue";
import MoveMenu from "./MoveMenu.vue";
import TagPicker from "./TagPicker.vue";
import ThreadSection from "./ThreadSection.vue";
import { byteSize, fullDate, groupCount, initials, parseAddress, selfRecipientKind } from "../composables/format";
import { vDismiss } from "../composables/dismiss";
import type { AttachmentInfo, MessageRef } from "../api";
import { getBackend } from "../api";
import { parseIcsSummary, type IcsSummary } from "../api/ics";
import { countRemoteImages, isTrackingPixel } from "../api/mime";
import { sanitizeMailHtml } from "../api/sanitize";
import { useDelayedFlag } from "../composables/pending";
import { isSenderWhitelisted, senderDomainOf } from "../composables/senderDomain";
import { useAccountsStore } from "../stores/accounts";
import { useComposeStore } from "../stores/compose";
import { useMailStore } from "../stores/mail";
import { useSettingsStore } from "../stores/settings";
import { useToastStore } from "../stores/toast";

const mail = useMailStore();
const accounts = useAccountsStore();
const settings = useSettingsStore();
const toast = useToastStore();
const compose = useComposeStore();

/* The record-skeleton is earned, not flashed: a cached or fast record
 * never shows it (the 300 ms rule — composables/pending.ts). The
 * nothing-selected branch still hides INSTANTLY on selection, so a slow
 * open shows a quiet sheet, never the empty state blinking back. */
const detailPending = useDelayedFlag(() => mail.detailLoading);

// Sanitized rendering: the HTML gate lives in api/sanitize.ts (item 8:
// inline style attributes pass with their content sanitized; scripts,
// handlers, forms and <style> tags stay dead). Remote images are
// consent-gated (Stage 2) with the per-sender-domain whitelist (owner
// decision, item 7): blocked by default, per-message "Load images"
// opt-in, "always allow from <domain>", "always" / "never ask" in
// Settings → Privacy. Tracking-pixel-sized images (≤2px) stay stripped
// even when allowed — no read-receipts over Access. Inline cid: images
// (WP 2.1) are PARTS of the message, not remote fetches: they render
// outside the consent gate and are excluded from the blocked-image count.

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/* ---- Stage 2: the remote-image consent gate ---- */

/** silent = keep stripping without a placeholder ("never ask"); blocked =
 *  strip + placeholder + per-message buttons; allowed = render (minus
 *  pixels). Owner decision (item 7): a per-sender-domain whitelist joins
 *  the per-message consent — a whitelisted sender's domain loads without
 *  asking, exact match only. */
const remoteImages = computed<"silent" | "blocked" | "allowed">(() => {
  const detail = mail.selectedDetail;
  if (!detail || settings.neverAskRemoteImages) return "silent";
  if (
    settings.alwaysLoadRemoteImages ||
    isSenderWhitelisted(settings.remoteImageDomains, detail.author) ||
    mail.remoteImagesAllowedFor(detail.id)
  ) {
    return "allowed";
  }
  return "blocked";
});

/** The sender's domain for the "Always allow from …" offer (null when the
 *  From line parses to nothing usable — the offer then stays honest and
 *  simply doesn't render; the images load anyway once whitelisted, since
 *  the gate checks the whitelist before the card ever shows). */
const senderDomain = computed<string | null>(() => {
  const detail = mail.selectedDetail;
  return detail ? senderDomainOf(detail.author) : null;
});

/** Remote, non-pixel images in the raw body — the number the card reports. */
const blockedImageCount = computed<number>(() => {
  const detail = mail.selectedDetail;
  if (!detail || remoteImages.value !== "blocked") return 0;
  return countRemoteImages(rawBodyHtml(detail));
});

function allowImages() {
  const detail = mail.selectedDetail;
  if (detail) mail.allowRemoteImages(detail.id);
}

/** Owner decision (item 7): remember this sender's domain — its images
 *  load without asking from now on (exact domain match only). */
function allowSenderDomain() {
  const domain = senderDomain.value;
  if (domain) settings.allowSenderDomain(domain);
}

/** Markdown/plain → HTML, before sanitization (for image counting). */
function rawBodyHtml(detail: { body: string; bodyFormat: "markdown" | "text" | "html" }): string {
  if (detail.bodyFormat === "html") {
    // Raw HTML from the sidecar (bodyIsHtml) — the sanitizer is the gate.
    return detail.body;
  }
  if (detail.bodyFormat === "markdown") {
    return marked.parse(detail.body, { async: false, gfm: true, breaks: true }) as string;
  }
  return `<p>${escapeHtml(detail.body).replaceAll("\n", "<br />")}</p>`;
}

/** Remove tracking-pixel images (≤2px) from sanitized HTML. */
function stripTrackingPixels(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const img of [...doc.querySelectorAll("img")]) {
      if (isTrackingPixel(img)) img.remove();
    }
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

/* ---- WP 2.1: inline cid: images, spliced client-side ---- */

/** The seam carries the inline-image tier? */
const canInlineImages = computed(() => typeof getBackend().getMessageInlineImages === "function");

/** cid → blob-object URL for the open record (revoked on selection change). */
const cidImages = ref<Record<string, string>>({});

/** True while the inline parts fetch: the splicer marks those images
 *  "arriving" instead of "missing" — a slow part fetch reads as pending,
 *  never as unrecoverable (the pending vocabulary at the part level). */
const cidLoading = ref(false);

function revokeCidImages() {
  for (const url of Object.values(cidImages.value)) URL.revokeObjectURL(url);
  cidImages.value = {};
}

watch(
  () => [mail.selectedId, mail.selectedDetail?.body] as const,
  async ([id]) => {
    const detail = mail.selectedDetail;
    revokeCidImages();
    if (!detail || !canInlineImages.value || mail.selectedId !== id) return;
    if (!/src=["']cid:/i.test(rawBodyHtml(detail))) return;
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    cidLoading.value = true;
    try {
      const images = await getBackend().getMessageInlineImages!(detail.id, folderPath);
      if (mail.selectedId !== detail.id) return; // the reader moved on
      const map: Record<string, string> = {};
      for (const [cid, bytes] of Object.entries(images)) {
        const buffer = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(buffer).set(bytes);
        map[cid] = URL.createObjectURL(new Blob([buffer]));
      }
      cidImages.value = map;
    } catch {
      /* no splice — the body renders its alt texts; honest */
    } finally {
      cidLoading.value = false;
    }
  },
  { immediate: true },
);

/** Blocked mode: every non-cid image goes (the consent gate); cid: hrefs
 *  never survive as links. Allowed mode: tracking pixels go instead. */
function consentPass(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const img of [...doc.querySelectorAll("img")]) {
      const src = (img.getAttribute("src") ?? "").trim();
      if (!/^cid:/i.test(src)) img.remove();
    }
    for (const a of [...doc.querySelectorAll("a[href]")]) {
      if (/^cid:/i.test((a.getAttribute("href") ?? "").trim())) a.removeAttribute("href");
    }
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

/** Post-sanitize splice: img[src^="cid:"] → blob URLs. A missing part gets
 *  a data marker — the sheet renders a broken indicator for it. */
function spliceCidImages(html: string): string {
  if (!Object.keys(cidImages.value).length && !html.includes("cid:")) return html;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    let touched = false;
    for (const img of [...doc.querySelectorAll("img")]) {
      const src = (img.getAttribute("src") ?? "").trim();
      if (!/^cid:/i.test(src)) continue;
      touched = true;
      const cid = src.slice(4).replace(/^<|>$/g, "");
      const url = cidImages.value[cid];
      if (url) {
        img.setAttribute("src", url);
        // Marked: an inline part is message content, not a remote pixel —
        // the loaded-pixel stripper must never eat it.
        img.setAttribute("data-cid-spliced", cid);
        img.removeAttribute("data-cid-missing");
      } else if (cidLoading.value) {
        // the part's fetch is still in flight — "arriving", not "missing"
        img.removeAttribute("src");
        img.setAttribute("data-cid-loading", cid);
        img.removeAttribute("data-cid-missing");
      } else {
        img.removeAttribute("src");
        img.setAttribute("data-cid-missing", cid);
      }
    }
    return touched ? doc.body.innerHTML : html;
  } catch {
    return html;
  }
}

const bodyHtml = computed(() => {
  const detail = mail.selectedDetail;
  if (!detail) return "";
  const raw = rawBodyHtml(detail);
  const sanitized = sanitizeMailHtml(raw);
  let html = remoteImages.value === "allowed" ? stripTrackingPixels(sanitized) : consentPass(sanitized);
  html = spliceCidImages(html);
  return html;
});

/** Item 8: table-heavy mail bodies escape the 68ch prose measure — the
 *  register's reading width stays for text mails (DESIGN.md). */
const bodyHasTables = computed(() => /<table[\s>]/i.test(bodyHtml.value));

/** Agate note for inline parts the raw source didn't carry. */
const cidMissingVisible = computed(() => /<img [^>]*data-cid-missing/i.test(bodyHtml.value));

/* Pixels that only reveal their size on load (no width/height attributes)
 * are removed after the render pass — the sheet never keeps them visible. */
const sheetRef = ref<HTMLElement | null>(null);

function stripLoadedPixels() {
  const article = sheetRef.value;
  if (!article) return;
  for (const img of [...article.querySelectorAll("img")]) {
    // cid: parts are message content, not remote pixels — never stripped.
    if (img.hasAttribute("data-cid-missing") || img.hasAttribute("data-cid-spliced")) continue;
    const check = () => {
      if (img.isConnected && img.naturalWidth > 0 && img.naturalWidth <= 2 && img.naturalHeight > 0 && img.naturalHeight <= 2) {
        img.remove();
      }
    };
    if (img.complete) check();
    else img.addEventListener("load", check, { once: true });
  }
}

watch(bodyHtml, () => {
  void nextTick(stripLoadedPixels);
});

const sender = computed(() => parseAddress(mail.selectedDetail?.author ?? ""));
const recipients = computed(() => parseAddress(mail.selectedDetail?.recipients ?? "").name);

/** WP 2.9 (amended by review #21): only the "Cc me" case is badge-worthy —
 *  "To me" was on eight of ten rows and carried nothing. */
const selfCc = computed(() => {
  const detail = mail.selectedDetail;
  if (!detail) return false;
  return selfRecipientKind(detail.recipients, detail.ccList, accounts.selfAddresses) === "cc";
});

/** The account the open record is filed under (null when unresolvable). */
const readerAccount = computed(() => {
  const folderPath = mail.selectedDetail?.folderPath;
  if (!folderPath) return null;
  for (const folders of Object.values(accounts.foldersByAccount)) {
    const hit = folders.find((f) => folderPath.startsWith(f.path));
    if (hit) {
      const account = accounts.accounts.find((a) => a.id === hit.accountId);
      if (account) return account;
    }
  }
  return null;
});

/** The chip tint — the account's pinned hue when set, the auto index else. */
const accountColor = computed(() => {
  if (readerAccount.value) return settings.accountHue(readerAccount.value);
  return 5;
});

type Verdict = "pass" | "fail" | "other";

function verdict(result?: string): Verdict {
  if (!result) return "other";
  const r = result.toLowerCase();
  if (r === "pass") return "pass";
  if (r === "fail" || r === "hardfail") return "fail";
  return "other";
}

function dkimVerdict(): { verdict: Verdict; domains: string } {
  const dkim = mail.selectedDetail?.authentication?.dkim ?? [];
  if (dkim.length === 0) return { verdict: "other", domains: "no DKIM signature" };
  const domains = dkim.map((d) => d.domain ?? "?").join(", ");
  if (dkim.some((d) => verdict(d.result) === "fail")) return { verdict: "fail", domains };
  if (dkim.some((d) => verdict(d.result) === "pass")) return { verdict: "pass", domains };
  return { verdict: "other", domains };
}

const seals = computed(() => {
  const auth = mail.selectedDetail?.authentication;
  if (!auth) return [];
  const dkim = dkimVerdict();
  return [
    { label: "SPF", verdict: verdict(auth.spf?.result), detail: auth.spf?.domain ?? "no record" },
    { label: "DKIM", verdict: dkim.verdict, detail: dkim.domains },
    { label: "DMARC", verdict: verdict(auth.dmarc?.result), detail: auth.dmarc?.domain ?? "no record" },
  ];
});

/** Review #14: the quiet trust line. Everything passing reads as one
 *  "Verified · …"; any non-pass names itself instead. */
const allSealsPass = computed(() => seals.value.every((seal) => seal.verdict === "pass"));
const sealsLine = computed(() => {
  if (allSealsPass.value) return `Verified · ${seals.value.map((s) => s.label).join(" ")}`;
  return seals.value.map((s) => `${s.label} ${s.verdict}`).join(" · ");
});

const position = computed(() =>
  mail.selectedIndex >= 0 ? `${mail.selectedIndex + 1} of ${groupCount(mail.messages.length)} shown` : "",
);

function retryDetail() {
  const summary = mail.selectedSummary;
  if (summary) void mail.select(summary.id);
}

/* ---- W1 organize (Round 3): reader-side write affordances ---- */

/** The open record as a movable reference (summary carries the folder). */
const currentRef = computed<MessageRef[]>(() => {
  const detail = mail.selectedDetail;
  if (!detail) return [];
  return [{ id: detail.id, folderPath: mail.selectedSummary?.folderPath || detail.folderPath }];
});

/** Read/flag state as visible in the register or the thread panel. */
const currentRow = computed(() => {
  const id = mail.selectedDetail?.id;
  if (!id) return null;
  return mail.messages.find((m) => m.id === id) ?? mail.threadSummaries.find((m) => m.id === id) ?? null;
});

const isRead = computed(() => currentRow.value?.read ?? false);
const isFlagged = computed(() => currentRow.value?.flagged ?? false);

function toggleRead() {
  void mail.setRead(currentRef.value, !isRead.value);
}
function toggleFlag() {
  void mail.setFlagged(currentRef.value, !isFlagged.value);
}

/* ---- Stage 3 (W2 drafts): reply / reply-all / forward entry points ----
 * Draft-only: the composer opens prefilled; nothing is ever sent here. */

const canCompose = computed(() => compose.entryVisible);
const isDraftRecord = computed(() => mail.selectedIsDraft);

/* ---- Stage 2: export, print, attachment download ---- */

/** The seam carries the read-for-export tier? */
const canExport = computed(() => typeof getBackend().getMessageSource === "function");
const canDownload = computed(() => typeof getBackend().getAttachment === "function");
/** WP 2.2/2.3: the seam carries the raw-headers tier? */
const canHeaders = computed(() => typeof getBackend().getMessageHeaders === "function");

const exporting = ref(false);
const downloadingName = ref<string | null>(null);

/** ~25 MB comfort cap before we refuse (paged raw-source reads are costly). */
const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** Filesystem-safe name: separators and control chars out, length capped. */
function sanitizeFilename(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|]/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .trim();
  return cleaned || fallback;
}

function saveBlob(bytes: Uint8Array, filename: string, contentType: string) {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const url = URL.createObjectURL(new Blob([buffer], { type: contentType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Export .eml: exact RFC 2822 bytes, named from subject (+ date). */
async function exportEml() {
  const detail = mail.selectedDetail;
  if (!detail || !canExport.value || exporting.value) return;
  exporting.value = true;
  try {
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    const { bytes } = await getBackend().getMessageSource!(detail.id, folderPath);
    const stamp = detail.date ? ` — ${detail.date.slice(0, 10)}` : "";
    const filename = `${sanitizeFilename(detail.subject, "message")}${stamp}.eml`;
    saveBlob(bytes, filename, "message/rfc822");
    toast.ok(`Record exported as ${filename}`);
  } catch (cause) {
    toast.err(cause instanceof Error ? cause.message : "The export failed.");
  } finally {
    exporting.value = false;
  }
}

/** Download one attachment via the raw-source extraction (≤25 MB guard). */
async function downloadAttachment(attachment: AttachmentInfo) {
  const detail = mail.selectedDetail;
  if (!detail || !canDownload.value || downloadingName.value) return;
  if ((attachment.size ?? 0) > DOWNLOAD_MAX_BYTES) {
    toast.err(`“${attachment.name}” is over the 25 MB download limit — use Thunderbird.`);
    return;
  }
  downloadingName.value = attachment.name;
  try {
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    const { bytes } = await getBackend().getAttachment!(detail.id, folderPath, attachment);
    saveBlob(
      bytes,
      sanitizeFilename(attachment.name, "attachment"),
      attachment.contentType || "application/octet-stream",
    );
    toast.ok(`Saved ${sanitizeFilename(attachment.name, "attachment")}`);
  } catch (cause) {
    toast.err(cause instanceof Error ? cause.message : "The download failed.");
  } finally {
    downloadingName.value = null;
  }
}

/* ---- WP 2.5: inline previews + Save all ---- */

interface Preview {
  name: string;
  contentType: string;
  url: string;
}
const preview = ref<Preview | null>(null);
const previewOverlay = ref<HTMLElement | null>(null);

const isPreviewable = (attachment: AttachmentInfo): boolean =>
  /^(image\/|application\/pdf)/i.test(attachment.contentType ?? "");

async function openPreview(attachment: AttachmentInfo) {
  const detail = mail.selectedDetail;
  if (!detail || !canDownload.value || preview.value) return;
  if ((attachment.size ?? 0) > DOWNLOAD_MAX_BYTES) {
    toast.err(`“${attachment.name}” is over the 25 MB preview limit — download it instead.`);
    return;
  }
  downloadingName.value = attachment.name;
  try {
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    const { bytes } = await getBackend().getAttachment!(detail.id, folderPath, attachment);
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const url = URL.createObjectURL(
      new Blob([buffer], { type: attachment.contentType || "application/octet-stream" }),
    );
    preview.value = {
      name: attachment.name,
      contentType: attachment.contentType || "application/octet-stream",
      url,
    };
    void nextTick(() => previewOverlay.value?.focus());
  } catch (cause) {
    toast.err(cause instanceof Error ? cause.message : "The preview could not be read.");
  } finally {
    downloadingName.value = null;
  }
}

function closePreview() {
  if (preview.value) URL.revokeObjectURL(preview.value.url);
  preview.value = null;
}

/** "Save all": one getAttachment loop at a time (the single downloading
 *  guard stays), reusing the cached raw source. Oversize files are skipped
 *  with an honest note; a failure names the file and stops. */
const saveAllBusy = ref(false);

async function saveAllAttachments() {
  const detail = mail.selectedDetail;
  if (!detail || !canDownload.value || saveAllBusy.value) return;
  const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
  const attachments = detail.attachments;
  if (attachments.length === 0) return;
  saveAllBusy.value = true;
  let saved = 0;
  let skipped = 0;
  try {
    for (const attachment of attachments) {
      if ((attachment.size ?? 0) > DOWNLOAD_MAX_BYTES) {
        skipped += 1;
        continue;
      }
      downloadingName.value = attachment.name;
      const { bytes } = await getBackend().getAttachment!(detail.id, folderPath, attachment);
      saveBlob(
        bytes,
        sanitizeFilename(attachment.name, "attachment"),
        attachment.contentType || "application/octet-stream",
      );
      saved += 1;
    }
    if (saved > 0) toast.ok(`Saved ${saved} attachment${saved === 1 ? "" : "s"}`);
    if (skipped > 0) toast.err(`${skipped} over the 25 MB limit — use Thunderbird for ${skipped === 1 ? "it" : "them"}.`);
  } catch (cause) {
    toast.err(
      `${downloadingName.value ?? "An attachment"} failed: ${cause instanceof Error ? cause.message : "read error"}`,
    );
  } finally {
    downloadingName.value = null;
    saveAllBusy.value = false;
  }
}

/* ---- WP 2.7: read-only .ics invite cards ---- */

const icsSummaries = ref<Map<string, IcsSummary | null>>(new Map());

watch(
  () => mail.selectedDetail?.attachments,
  async (attachments) => {
    const detail = mail.selectedDetail;
    icsSummaries.value = new Map();
    if (!detail || !canDownload.value) return;
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    for (const attachment of attachments ?? []) {
      if ((attachment.contentType ?? "").toLowerCase() !== "text/calendar") continue;
      try {
        const { bytes } = await getBackend().getAttachment!(detail.id, folderPath, attachment);
        if (mail.selectedId !== detail.id) return; // moved on
        icsSummaries.value.set(attachment.name, parseIcsSummary(bytes));
      } catch {
        icsSummaries.value.set(attachment.name, null);
      }
    }
  },
  { immediate: true },
);

/* ---- WP 2.2: List-Unsubscribe routes ---- */

const unsubscribe = computed(() => mail.headersFor(mail.selectedId)?.unsubscribe);

/** mailto route → a prefilled DRAFT (never a send — Talaria drafts only). */
function unsubscribeByMail() {
  const mailto = unsubscribe.value?.mailto;
  if (!mailto || !compose.entryVisible) return;
  const address = mailto.replace(/^mailto:/i, "").split("?")[0]!.trim();
  if (!address) return;
  compose.openNew();
  if (!compose.open) return;
  compose.to = [{ name: "", email: address }];
  compose.subject = "unsubscribe";
  compose.body = "<p>unsubscribe</p>";
  compose.markDirty();
}

function unsubscribeByLink() {
  const url = unsubscribe.value?.https;
  if (!url) return;
  window.open(url, "_blank", "noopener");
}

/* ---- WP 2.3: the raw-headers viewer ---- */

const headersText = computed(() => mail.headersFor(mail.selectedId)?.headers ?? "");

async function copyHeaders() {
  if (!headersText.value) return;
  try {
    await navigator.clipboard.writeText(headersText.value);
    toast.ok("Headers copied");
  } catch {
    toast.err("The clipboard refused this copy — select the text instead.");
  }
}

/* ---- WP 2.4: the raw-source viewer ---- */

const sourceOpen = ref(false);
const sourceText = ref("");
const sourceLoading = ref(false);
const sourceError = ref<string | null>(null);
const sourceOverlay = ref<HTMLElement | null>(null);

async function openSource() {
  const detail = mail.selectedDetail;
  if (!detail || !canExport.value || sourceOpen.value) return;
  sourceOpen.value = true;
  sourceLoading.value = true;
  sourceError.value = null;
  try {
    const folderPath = mail.selectedSummary?.folderPath || detail.folderPath;
    const { bytes } = await getBackend().getMessageSource!(detail.id, folderPath);
    sourceText.value = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch (cause) {
    sourceError.value = cause instanceof Error ? cause.message : "The source could not be read.";
  } finally {
    sourceLoading.value = false;
  }
  // Focus the overlay so ITS Escape closes it before the app-level guard.
  void nextTick(() => sourceOverlay.value?.focus());
}

function closeSource() {
  sourceOpen.value = false;
  sourceText.value = "";
}

async function copySource() {
  if (!sourceText.value) return;
  try {
    await navigator.clipboard.writeText(sourceText.value);
    toast.ok("Source copied");
  } catch {
    toast.err("The clipboard refused this copy — select the text instead.");
  }
}

/** Print: the sheet only (dedicated print CSS isolates it from the chrome). */
function printSheet() {
  window.print();
}

/* ---- Review #3: the phone toolbar keeps 4–5 primary actions; the rest
 * moves into the ⋯ menu (one toolbar row, every control a ≥44 px target).
 * The desktop toolbar keeps its full inline set. ---- */
const moreMenu = ref<HTMLDetailsElement | null>(null);

/** Run an action from the ⋯ menu, then close it. */
function fromMore(action: () => void) {
  moreMenu.value?.removeAttribute("open");
  action();
}

</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-1 bg-base-200" aria-label="Message reader">
    <!-- nothing selected -->
    <div v-if="!mail.selectedDetail && !mail.detailLoading && !mail.detailError" class="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
      <IconGlyph name="book" :size="28" class="text-base-content/55" />
      <p class="text-[13px] font-semibold">Choose an entry from the register</p>
      <p class="max-w-[34ch] text-[12.5px] text-base-content/65">
        The record sheet opens here — headers, delivery seals and attachments included.
      </p>
    </div>

    <!-- loading (delayed: earned only past the 300 ms window) -->
    <div v-else-if="detailPending" class="w-full space-y-4 px-6 py-6" aria-hidden="true" data-testid="reader-pending">
      <div class="skeleton h-4 w-2/3" />
      <div class="skeleton h-3 w-1/3" />
      <div class="space-y-2 pt-4">
        <div class="skeleton h-3 w-full" />
        <div class="skeleton h-3 w-11/12" />
        <div class="skeleton h-3 w-9/12" />
        <div class="skeleton h-3 w-10/12" />
      </div>
      <span class="sr-only">Opening record…</span>
    </div>

    <!-- error -->
    <div v-else-if="mail.detailError" class="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
      <IconGlyph name="alert" :size="26" class="text-base-content/55" />
      <p class="max-w-[36ch] text-[13px] text-base-content/70">{{ mail.detailError }}</p>
      <button class="btn btn-neutral btn-sm" @click="retryDetail">
        Try again
      </button>
    </div>

    <!-- the record sheet -->
    <article v-else-if="mail.selectedDetail" ref="sheetRef" class="record-sheet mx-2 my-2 mb-2 min-w-0 flex-1 overflow-y-auto rounded-field">
      <div class="px-5 pb-5 pt-4 md:px-7">
        <!-- toolbar. Review #3: ONE row on the phone — the primary actions
             (reply, forward, move, delete) plus a ⋯ menu for the rest; the
             "11 of 36 shown" counter moved to the subject block (it used to
             land inside the wrap, at the end of the second glyph row).
             Desktop (≥md) keeps the full inline set. Every icon-only
             control carries .touch-target (the ≥44 px floor). -->
        <div class="mb-3 flex flex-wrap items-center gap-1">
          <button
            class="btn btn-ghost btn-sm gap-0.5 px-2 touch-target [--hit-inset:-6px] disabled:opacity-40"
            :disabled="!mail.prevId"
            aria-label="Previous record"
            title="Previous (k)"
            @click="mail.selectPrev()"
          >
            <IconGlyph name="chevron-left" :size="14" />
          </button>
          <button
            class="btn btn-ghost btn-sm gap-0.5 px-2 touch-target [--hit-inset:-6px] disabled:opacity-40"
            :disabled="!mail.nextId"
            aria-label="Next record"
            title="Next (j)"
            @click="mail.selectNext()"
          >
            <IconGlyph name="chevron-right" :size="14" />
          </button>

          <!-- W2 drafts: reply / forward stay primary on every width;
               reply-all joins the ⋯ menu on the phone -->
          <template v-if="canCompose && !isDraftRecord">
            <span class="mx-1 hidden h-5 w-px flex-none bg-base-300 md:block" aria-hidden="true" />
            <button
              class="btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px]"
              title="Reply — saves a draft (R)"
              aria-label="Reply as a draft"
              @click="compose.openReply(false)"
            >
              <IconGlyph name="reply" :size="14" />
            </button>
            <button
              class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
              title="Reply all — saves a draft (A)"
              aria-label="Reply all as a draft"
              @click="compose.openReply(true)"
            >
              <IconGlyph name="reply-all" :size="14" />
            </button>
            <button
              class="btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px]"
              title="Forward — saves a draft (Shift+F)"
              aria-label="Forward as a draft"
              @click="compose.openForward()"
            >
              <IconGlyph name="forward" :size="14" />
            </button>
          </template>

          <!-- W1 organize: the filing + delete primaries (every width);
               read/flag/tag/archive join the ⋯ menu on the phone -->
          <template v-if="mail.actionsVisible">
            <span class="mx-1 hidden h-5 w-px flex-none bg-base-300 md:block" aria-hidden="true" />
            <button
              class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
              :class="isRead ? 'text-base-content/70' : 'text-primary'"
              :title="isRead ? 'Mark unread' : 'Mark read'"
              :aria-label="isRead ? 'Mark unread' : 'Mark read'"
              :aria-pressed="isRead"
              :disabled="mail.writeBusy"
              @click="toggleRead"
            >
              <IconGlyph :name="isRead ? 'mail' : 'mail-open'" :size="14" />
            </button>
            <button
              class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
              :class="isFlagged ? 'text-warning' : 'text-base-content/70'"
              :title="isFlagged ? 'Remove flag' : 'Flag'"
              :aria-label="isFlagged ? 'Remove flag' : 'Flag'"
              :aria-pressed="isFlagged"
              :disabled="mail.writeBusy"
              @click="toggleFlag"
            >
              <IconGlyph name="flag" :size="14" />
            </button>
            <MoveMenu :items="currentRef" />
            <!-- WP 4.1: tag editing beside the filing picker (desktop) -->
            <TagPicker class="hidden md:inline-block" :items="currentRef" :disabled="mail.writeBusy" />
            <!-- WP 2.10: archive — files into the account's Archive via the
                 move path; the toast says so when the account has none -->
            <button
              class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] text-base-content/70 md:inline-flex"
              title="Archive — files into this account's Archive folder (E)"
              aria-label="Archive this record"
              data-testid="archive-button"
              :disabled="mail.writeBusy"
              @click="mail.archiveItems(currentRef)"
            >
              <IconGlyph name="archive" :size="14" />
            </button>
            <!-- WP 7.2: delete to Trash — reversible, undo from the slip;
                 hidden in the Discarded scopes (one semantics per surface) -->
            <button
              v-if="mail.canDelete && !accounts.scopeIsDiscarded"
              class="btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] hover:text-error"
              title="Delete — moves to Trash (undo from the slip)"
              aria-label="Delete this record (moves to Trash)"
              :disabled="mail.writeBusy"
              @click="mail.deleteItems(currentRef)"
            >
              <IconGlyph name="trash" :size="14" />
            </button>
          </template>

          <!-- review #3: the phone ⋯ menu — the whole secondary set, one
               honest label per row -->
          <details
            v-if="(mail.actionsVisible || canCompose || canExport) && !isDraftRecord"
            ref="moreMenu"
            v-dismiss
            class="dropdown dropdown-end md:hidden"
          >
            <summary
              class="btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px]"
              aria-label="More actions"
              title="More actions"
            >
              <IconGlyph name="menu" :size="14" />
            </summary>
            <div class="dropdown-content z-30 mt-1 w-56 rounded-field border border-base-300 bg-base-100 p-1.5 shadow-[0_8px_28px_var(--sheet-shadow)]" role="menu" aria-label="More record actions">
              <button
                v-if="mail.actionsVisible"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(toggleRead)"
              >
                <IconGlyph :name="isRead ? 'mail' : 'mail-open'" :size="14" />
                {{ isRead ? "Mark unread" : "Mark read" }}
              </button>
              <button
                v-if="mail.actionsVisible"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(toggleFlag)"
              >
                <IconGlyph name="flag" :size="14" />
                {{ isFlagged ? "Remove flag" : "Flag" }}
              </button>
              <button
                v-if="canCompose"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(() => compose.openReply(true))"
              >
                <IconGlyph name="reply-all" :size="14" />
                Reply all as a draft
              </button>
              <button
                v-if="mail.actionsVisible"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(() => mail.archiveItems(currentRef))"
              >
                <IconGlyph name="archive" :size="14" />
                Archive
              </button>
              <button
                v-if="canExport"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(exportEml)"
              >
                <IconGlyph name="download" :size="14" />
                Export as .eml
              </button>
              <button
                v-if="canExport"
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(openSource)"
              >
                <IconGlyph name="code" :size="14" />
                Message source
              </button>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[12.5px] hover:bg-base-300/60"
                role="menuitem"
                @click.prevent="fromMore(printSheet)"
              >
                <IconGlyph name="print" :size="14" />
                Print
              </button>
            </div>
          </details>

          <!-- Stage 2: export + source + print (desktop inline set) -->
          <span v-if="canExport" class="mx-1 hidden h-5 w-px flex-none bg-base-300 md:block" aria-hidden="true" />
          <button
            v-if="canExport"
            class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
            title="Export as .eml — the raw message with every header and attachment"
            aria-label="Export as .eml"
            :disabled="exporting"
            @click="exportEml"
          >
            <IconGlyph name="download" :size="14" />
          </button>
          <button
            v-if="canExport"
            class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
            title="Read the exact RFC 2822 source in-app"
            aria-label="View message source"
            @click="openSource"
          >
            <IconGlyph name="code" :size="14" />
          </button>
          <button
            class="hidden btn btn-ghost btn-sm gap-1 px-2 touch-target [--hit-inset:-6px] md:inline-flex"
            title="Print this record"
            aria-label="Print this record"
            @click="printSheet"
          >
            <IconGlyph name="print" :size="14" />
          </button>
        </div>

        <!-- subject + counter (review #3: the counter reads as part of the
             record's head, never as toolbar chrome) -->
        <div class="flex items-baseline gap-3">
          <h2 class="min-w-0 flex-1 text-[22px] font-semibold leading-tight tracking-[-0.01em] md:text-[24px]">
            {{ mail.selectedDetail.subject }}
          </h2>
          <span v-if="position" class="agate flex-none whitespace-nowrap">{{ position }}</span>
        </div>

        <p v-if="isDraftRecord && canCompose" class="agate mt-1.5" role="note">
          Draft — open it again from the register (or press O) to keep writing in the composer.
        </p>

        <div class="mt-4 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
          <span class="w-10 text-right agate">From</span>
          <span class="flex min-w-0 items-center gap-2">
            <AccountIcon v-if="readerAccount" :account="readerAccount" :size="14" class="flex-none" />
            <span
              class="flex h-6 w-6 flex-none items-center justify-center rounded-full text-[10.5px] font-bold"
              :style="{ background: `color-mix(in oklab, var(--acct-${accountColor}) 18%, var(--color-base-100))`, color: `var(--acct-${accountColor})` }"
              aria-hidden="true"
            >
              {{ initials(sender.name) }}
            </span>
            <span class="truncate text-[13px] font-semibold">{{ sender.name }}</span>
            <span v-if="sender.email !== sender.name" class="truncate text-[12px] text-base-content/65">{{ sender.email }}</span>
          </span>

          <span class="w-10 text-right agate">To</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="truncate text-[12.5px] text-base-content/70" :title="mail.selectedDetail.recipients">{{ recipients }}</span>
            <!-- WP 2.9 as amended (review #21): only "Cc me" badges -->
            <span
              v-if="selfCc"
              class="badge badge-ghost badge-sm agate flex-none !font-normal"
              title="Your address is on the Cc line"
            >
              Cc me
            </span>
          </span>

          <template v-if="mail.selectedDetail.ccList">
            <span class="w-10 text-right agate">Cc</span>
            <span class="truncate text-[12.5px] text-base-content/70" :title="mail.selectedDetail.ccList">{{ mail.selectedDetail.ccList }}</span>
          </template>

          <span class="w-10 text-right agate">Filed</span>
          <span class="text-[12.5px] tabular text-base-content/70">{{ fullDate(mail.selectedDetail.date) }}</span>
        </div>

        <!-- WP 2.2: the List-Unsubscribe routes (agate line under the meta
             grid; the mailto route prefills a DRAFT — never a send) -->
        <div v-if="unsubscribe" class="mt-2 flex flex-wrap items-center gap-2" role="note">
          <span class="agate">Unsubscribe:</span>
          <button
            v-if="unsubscribe.https"
            type="button"
            class="btn btn-outline btn-xs h-6 min-h-6"
            @click="unsubscribeByLink"
          >
            Open list page
          </button>
          <button
            v-if="unsubscribe.mailto && compose.entryVisible"
            type="button"
            class="btn btn-outline btn-xs h-6 min-h-6"
            @click="unsubscribeByMail"
          >
            Draft a leave note
          </button>
          <span v-if="unsubscribe.oneClick" class="agate text-base-content/65">
            One-click unsubscribe needs a sending register — use the link or Thunderbird.
          </span>
        </div>

        <!-- review #14: authentication seals are TRUST metadata, not
             content — one quiet agate line ("Verified · SPF DKIM DMARC")
             with the per-check detail behind a disclosure. Chips are
             reserved for user-applied tags. A failed check is named in
             the line (honest, still quiet) instead of three loud badges. -->
        <div v-if="seals.length > 0 || mail.selectedDetail.tags.length" class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
          <details v-if="seals.length > 0" class="min-w-0">
            <summary class="flex w-fit cursor-pointer list-none items-center gap-1.5 agate hover:text-base-content">
              <IconGlyph
                :name="allSealsPass ? 'check' : 'alert'"
                :size="12"
                :class="allSealsPass ? 'text-success' : 'text-warning'"
                aria-hidden="true"
              />
              <span class="tabular" :class="allSealsPass ? '' : 'text-warning'">{{ sealsLine }}</span>
              <IconGlyph name="chevron-down" :size="11" class="text-base-content/55" aria-hidden="true" />
              <span class="sr-only">Delivery check details</span>
            </summary>
            <div class="mt-1.5 w-fit rounded-field border border-base-300 bg-base-200 px-3 py-2">
              <p v-for="seal in seals" :key="seal.label" class="agate leading-snug">
                <span class="font-semibold">{{ seal.label }}</span>
                {{ seal.verdict }} — {{ seal.detail }}
              </p>
            </div>
          </details>
          <span
            v-for="tag in mail.selectedDetail.tags"
            :key="tag"
            class="badge tag-chip badge-sm agate !h-auto !py-0.5 !font-normal"
          >
            {{ tag }}
          </span>
        </div>

        <!-- WP 2.3: headers as received (escaped text, never v-html) -->
        <details v-if="canHeaders && headersText" class="mt-3 print:hidden">
          <summary class="flex w-fit cursor-pointer list-none items-center gap-1.5 agate hover:text-base-content">
            <IconGlyph name="chevron-down" :size="12" />
            Headers as received
          </summary>
          <div class="mt-1.5 rounded-field border border-base-300 bg-base-200 p-2">
            <pre class="agate overflow-x-auto whitespace-pre">{{ headersText }}</pre>
            <button
              type="button"
              class="btn btn-ghost btn-xs mt-1.5"
              aria-label="Copy headers"
              title="Copy headers"
              @click="copyHeaders"
            >
              <IconGlyph name="check" :size="12" />
            </button>
          </div>
        </details>

        <hr class="my-4 border-base-300" />

        <!-- Stage 2 + item 7: the remote-image consent card. Two offers:
             load once for this record, or remember the sender's domain
             (exact match; tracked pixels from whitelisted senders WILL
             load — the copy says so). -->
        <div
          v-if="blockedImageCount > 0"
          class="mb-3 flex flex-wrap items-center gap-2 rounded-field border border-base-300 bg-base-200 px-3 py-2 print:hidden"
        >
          <IconGlyph name="image-off" :size="15" class="text-base-content/55" />
          <span class="min-w-0 flex-1 text-[12.5px] text-base-content/70">
            {{ blockedImageCount }} remote {{ blockedImageCount === 1 ? "image" : "images" }} blocked — senders can track opens.
          </span>
          <button class="btn btn-outline btn-xs flex-none" @click="allowImages">
            Load images
          </button>
          <button
            v-if="senderDomain"
            class="btn btn-outline btn-xs flex-none"
            :title="`Images from ${senderDomain} load without asking from now on — exact domain match, tracked pixels included.`"
            data-testid="whitelist-sender"
            @click="allowSenderDomain"
          >
            Always allow from {{ senderDomain }}
          </button>
        </div>

        <!-- body -->
        <div class="register-prose" :class="{ 'prose-wide': bodyHasTables }" v-html="bodyHtml" />

        <p v-if="cidMissingVisible" class="agate mt-2 text-base-content/65" role="note">
          Some inline images could not be recovered from this copy of the message.
        </p>

        <div v-if="mail.selectedDetail.bodyTruncated" class="mt-4 flex items-center gap-2 print:hidden">
          <p class="agate">{{ mail.bodyError ?? "This record is truncated." }}</p>
          <button
            class="btn btn-outline btn-xs"
            :disabled="mail.loadingMoreBody"
            @click="mail.loadMoreBody()"
          >
            {{ mail.loadingMoreBody ? "Loading…" : "Load full message" }}
          </button>
        </div>

        <!-- the conversation this record belongs to -->
        <ThreadSection class="print:hidden" />

        <!-- attachments inventory (Stage 2: entries download via raw-source extraction) -->
        <div v-if="mail.selectedDetail.attachments.length > 0" class="mt-6 border-t border-base-300 pt-3">
          <div class="flex items-baseline gap-2">
            <h3 class="text-[12px] font-semibold">Attachments</h3>
            <button
              v-if="canDownload && mail.selectedDetail.attachments.length > 1"
              type="button"
              class="btn btn-ghost btn-xs ml-auto"
              :disabled="saveAllBusy"
              @click="saveAllAttachments"
            >
              <IconGlyph
                name="download"
                :size="12"
                :class="saveAllBusy ? 'animate-spin' : ''"
              />
              {{ saveAllBusy ? "Saving…" : "Save all" }}
            </button>
          </div>
          <ul class="mt-2 space-y-1">
            <li
              v-for="attachment in mail.selectedDetail.attachments"
              :key="attachment.part ?? attachment.name"
            >
              <!-- WP 2.7: the read-only .ics invite card -->
              <div
                v-if="(attachment.contentType ?? '').toLowerCase() === 'text/calendar' && icsSummaries.get(attachment.name)"
                class="rounded-field border border-base-300 bg-base-200 px-3 py-2"
              >
                <div class="flex items-center gap-2">
                  <IconGlyph name="calendar" :size="15" class="flex-none text-base-content/70" />
                  <span class="min-w-0 flex-1 truncate text-[12.5px] font-semibold">
                    {{ icsSummaries.get(attachment.name)?.summary || attachment.name }}
                  </span>
                  <span
                    v-if="icsSummaries.get(attachment.name)?.recurring"
                    class="badge badge-ghost badge-sm agate flex-none !font-normal"
                  >
                    recurring
                  </span>
                  <button
                    v-if="canDownload"
                    type="button"
                    class="btn btn-ghost btn-xs btn-circle flex-none print:hidden"
                    :aria-label="`Save ${attachment.name}`"
                    :disabled="downloadingName !== null"
                    @click="downloadAttachment(attachment)"
                  >
                    <IconGlyph name="download" :size="13" />
                  </button>
                </div>
                <p class="agate mt-1">
                  <template v-if="icsSummaries.get(attachment.name)?.dtStart">
                    {{ icsSummaries.get(attachment.name)!.dtStart }}<template v-if="icsSummaries.get(attachment.name)?.dtEnd"> – {{ icsSummaries.get(attachment.name)!.dtEnd }}</template>
                  </template>
                  <template v-if="icsSummaries.get(attachment.name)?.location">
                    · {{ icsSummaries.get(attachment.name)!.location }}
                  </template>
                </p>
                <p class="agate mt-0.5 text-base-content/65">Import into Thunderbird to respond.</p>
              </div>

              <!-- generic attachment row -->
              <div v-else class="group flex items-center gap-2 text-[12.5px]">
                <IconGlyph name="paperclip" :size="13" class="text-base-content/55" />
                <span class="truncate font-medium">{{ attachment.name }}</span>
                <span class="agate flex-none">{{ byteSize(attachment.size) }}</span>
                <span v-if="attachment.contentType" class="agate flex-none hidden md:inline">{{ attachment.contentType }}</span>
                <span class="ml-auto flex flex-none items-center gap-0.5 print:hidden">
                  <button
                    v-if="canDownload && isPreviewable(attachment)"
                    type="button"
                    class="btn btn-ghost btn-xs btn-circle opacity-0 group-hover:opacity-100 focus:opacity-100"
                    :class="downloadingName === attachment.name ? 'opacity-100' : ''"
                    :title="`Preview ${attachment.name}`"
                    :aria-label="`Preview ${attachment.name}`"
                    :disabled="downloadingName !== null"
                    @click="openPreview(attachment)"
                  >
                    <IconGlyph name="image" :size="13" />
                  </button>
                  <button
                    v-if="canDownload"
                    type="button"
                    class="btn btn-ghost btn-xs btn-circle opacity-0 group-hover:opacity-100 focus:opacity-100"
                    :class="downloadingName === attachment.name ? 'opacity-100' : ''"
                    :title="downloadingName === attachment.name ? `Saving ${attachment.name}…` : `Download ${attachment.name}`"
                    :aria-label="`Download ${attachment.name}`"
                    :disabled="downloadingName !== null"
                    @click="downloadAttachment(attachment)"
                  >
                    <IconGlyph
                      :name="downloadingName === attachment.name ? 'refresh' : 'download'"
                      :size="13"
                      :class="downloadingName === attachment.name ? 'animate-spin' : ''"
                    />
                  </button>
                </span>
              </div>
            </li>
          </ul>
          <p class="agate mt-2">
            {{ canDownload
              ? "Attachments download exactly as the sender saved them — 25 MB per file at most."
              : "Downloads stay in Thunderbird — this register only lists them." }}
          </p>
        </div>
      </div>
    </article>

    <!-- WP 2.4: the raw-source overlay sheet -->
    <Teleport to="body">
      <div
        v-if="sourceOpen"
        ref="sourceOverlay"
        tabindex="-1"
        class="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(8,14,22,0.45)] p-4 outline-none print:hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Message source"
        @click.self="closeSource"
        @keydown.esc.prevent.stop="closeSource"
      >
        <div class="flex h-full max-h-[85vh] w-full max-w-[900px] flex-col overflow-hidden rounded-field border border-base-300 bg-base-100 shadow-[0_18px_56px_var(--sheet-shadow)]">
          <div class="flex flex-none items-center gap-2 border-b border-base-300 px-4 py-2">
            <h3 class="text-[13px] font-semibold">Message source</h3>
            <span class="agate">Exact RFC 2822 source — {{ groupCount(sourceText.length) }} bytes</span>
            <div class="ml-auto flex items-center gap-1">
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                :disabled="!sourceText"
                @click="copySource"
              >
                Copy
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-circle"
                aria-label="Close source viewer"
                @click="closeSource"
              >
                <IconGlyph name="close" :size="13" />
              </button>
            </div>
          </div>
          <div class="min-h-0 flex-1 overflow-auto px-4 py-3">
            <p v-if="sourceLoading" class="agate">Reading the source…</p>
            <p v-else-if="sourceError" class="agate text-error">{{ sourceError }}</p>
            <pre v-else class="agate overflow-x-auto whitespace-pre-wrap">{{ sourceText }}</pre>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- WP 2.5: the attachment preview overlay -->
    <Teleport to="body">
      <div
        v-if="preview"
        ref="previewOverlay"
        tabindex="-1"
        class="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(8,14,22,0.45)] p-4 outline-none print:hidden"
        role="dialog"
        aria-modal="true"
        :aria-label="`Preview of ${preview.name}`"
        @click.self="closePreview"
        @keydown.esc.prevent.stop="closePreview"
      >
        <div class="flex h-full max-h-[88vh] w-full max-w-[860px] flex-col overflow-hidden rounded-field border border-base-300 bg-base-100 shadow-[0_18px_56px_var(--sheet-shadow)]">
          <div class="flex flex-none items-center gap-2 border-b border-base-300 px-4 py-2">
            <IconGlyph name="paperclip" :size="14" class="text-base-content/70" />
            <h3 class="min-w-0 truncate text-[13px] font-semibold">{{ preview.name }}</h3>
            <span class="agate hidden md:inline">{{ preview.contentType }}</span>
            <div class="ml-auto flex items-center gap-1">
              <a
                v-if="/pdf/i.test(preview.contentType)"
                :href="preview.url"
                target="_blank"
                rel="noopener"
                class="btn btn-ghost btn-xs"
              >
                Open in new tab
              </a>
              <button
                type="button"
                class="btn btn-ghost btn-xs btn-circle"
                aria-label="Close preview"
                @click="closePreview"
              >
                <IconGlyph name="close" :size="13" />
              </button>
            </div>
          </div>
          <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-base-300/40 p-3">
            <img
              v-if="/^image\//i.test(preview.contentType)"
              :src="preview.url"
              :alt="preview.name"
              class="max-h-full max-w-full object-contain"
            />
            <iframe
              v-else
              :src="preview.url"
              class="h-full w-full rounded-field border border-base-300 bg-white"
              :title="`PDF preview of ${preview.name}`"
            />
          </div>
          <p v-if="/pdf/i.test(preview.contentType)" class="agate border-t border-base-300 px-4 py-1.5 text-base-content/65">
            Hardened browsers sometimes refuse PDFs from object URLs — “Open in new tab” is the honest fallback.
          </p>
        </div>
      </div>
    </Teleport>
  </section>
</template>
