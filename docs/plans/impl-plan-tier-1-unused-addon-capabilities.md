# Implementation plan — Tier 1: unused addon capabilities

*Draft · 2026-11-24 · companion plans: `docs/plans/impl-plan-tier-2-webmail-ux-gaps.md`, `impl-plan-tier-3-posture-changes.md`, `impl-plan-tier-4-infra-and-live-events.md`*

## Scope

Expose commonpost v0.26.1 capabilities the SPA never calls: the advanced `searchMessages` surface (`searchBody`, `attachmentName`/`attachmentType`, date ranges, `tag`, `groupBy`, `dedupByMessageId`, `countOnly`, explicit Trash/Junk scopes), `getRecentMessages`, reader upgrades (inline CID images, List-Unsubscribe, raw headers/source, attachment previews, thread actions, `.ics` cards), rail upgrades (per-folder refresh, server-side saved searches, tree collapse, kind icons), organize upgrades (tag editing, `applyFilters`, read-only `listFilters`, undo-move, mark-all-matching), composer upgrades (draft attachments, inline images/link, plain-text mode), Settings honesty (capability matrix, event fields) — plus, per the owner decision of 2026-11-24, the **send-and-delete group (WP 7.x)**: direct sending from the composer and Trash-semantics deletion built on `sendMail`/`deleteMessages`/`emptyTrash`/`emptyJunk`.

## Current state

Verified against the code:

- **Seam** — `MailBackend` (`spa/src/api/backend-interface.ts`); optional methods are feature-detected (`canExport`/`canDownload`, `ReaderPane.vue` lines 229–230). The mock must implement every new optional method honestly.
- **Query** — `MessageQuery` (`spa/src/api/types.ts`) carries only `text`/`unreadOnly`/`flaggedOnly`/`scopeFolder`/`maxResults`/`offset`. `real-backend.ts searchMessages` (line 672) maps `scopeFolder → folderPath`, sends `fields: [...ROW_FIELDS]`, and injects `startDate = recentQueryArguments()` for the default view (line 399, hour-floored 14 days). `recentQueryArgs()` (`sidecar/src/index.js` line 278) duplicates those exact args for `/api/bootstrap` prewarm — the cache-key contract.
- **Answer** — `mapSearchEnvelope` (real-backend.ts line 404) drops any addon `warning` field. `mapSummary` keeps `hasAttachments` only.
- **Write tier** — `updateMessages`/`createFolder` via `updateMessage` (`UPDATE_CHUNK = 50`, per-folder grouping); optimistic through `mail.applyPatch`/`mail.moveTo` (`spa/src/stores/mail.ts`). `MessagePatch` has no tags.
- **Compose** — everything goes through `saveDraft` (`saveDraftCall` line 462, hardcoded `isHtml: true`); reply/forward quotes built client-side (`replyQuoteHtml`/`forwardQuoteHtml`, `stores/compose.ts`). `replyDraft`/`forwardDraft` dormant; sidecar refuses both tools (index.js line 560).
- **Raw source** — `pagedRawSource` (real-backend.ts line 528, one-entry `rawCache`) + `extractAttachment` (`spa/src/api/mime.ts`) match parts by **filename only** — no `Content-ID` handling.
- **Sanitizer** — `ReaderPane.vue`: `ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i` (no `data:`), `img` forbidden unless remote images allowed; per-session consent via `mail.remoteImagesAllowed`. `ThreadSection.vue` strips all images.
- **Sidecar** — TTL cache (`sidecar/src/cache.js`): `searchMessages`/`getRecentMessages`/`listFolders` 60 s, accounts/calendars/tasks/addressbooks 5 min; `WRITE_TOOLS` flushes mail keys after writes. `parseToolResult` (index.js line 299) keeps **only `type:"text"` items** — MCP image blocks would be dropped. `RPC_TIMEOUT_MS` default 20 000 (line 79); only `saveDraft`/`updateMessage` get 90 s (line 253).
- **Rail** — flat list; `folderIcon()` maps everything but `inbox` to `"folder"` (`SidebarPane.vue` line 54). `FOLDER_KINDS` already includes `"savedsearch"` (real-backend.ts line 132). `MoveMenu.vue MOVABLE_KINDS` (line 64) excludes trash/junk/drafts/outbox. Client-side saved searches: `stores/searches.ts` (localStorage).
- **Nets** — vitest `spa/tests/` (8 specs — `backend-seam`, `mime`, `compose`, `movemenu`, `searches`, `accounts`, `folio`, `setup`; CI — the pre-push hook was dropped in `ca4c0b7`). The mock Playwright harnesses (`stage2-mock-check.mjs`, `w1-mock-check.mjs`, `stage3-mock-check.mjs`, `phase4-check.mjs MODE=mock`) run **in CI on every push** inside the official Playwright image (no browser-install step). `settings-check.mjs` needs a production build + a reachable sidecar — it belongs to the real list (alongside `real-check`, `w1`, `stage2`, `stage3`, `phase4 MODE=real`).

## Constraints & invariants

1. **Send and delete are features now (owner decision 2026-11-24), gated twice.** The server gate comes first (`user.js disabledTools` + the addon's skipReview setting — Tier 3 WP 3.6/3.7); the UI adds affordances only where the capability probe passes (`tools/list`). The seam invariant test is rewritten deliberately in WP 7.1 — from "no method matches `/send|delete|empty/i`" to "send/delete methods exist and every consumer feature-detects" — in the same commit as the WP 7.1 seam/UI code; that commit deploys only after the Tier 3 gate flip is verified live (a `user.js` edit is an ops action — no commit can contain it). Two-phase probe rule: `tools/list` lists only enabled tools, so `sendMail`/`deleteMessages`/`emptyTrash`/`emptyJunk`/`displayMessage` schemas become probeable **only post-flip**; everything already enabled (`saveDraft`, `updateMessage`, `getAccountAccess`, … — live list: 21 tools) is probeable today.
2. **Never call `replyToMessage`, `forwardMessage`, `latestInThread`** — refused by the sidecar guard (index.js line 560); the hang wedges TB compose (upstream: commonpost/thunderbird-mcp#233). WP 7.4 lifts this once the fix ships.
3. **Cache-key sync rule.** `recentQueryArguments()` (SPA) and `recentQueryArgs()` (sidecar) must stay argument-identical — same fields, same hour-floored `startDate` — or bootstrap prewarm and the default view diverge into two cache entries. Changing the default-view formula = both files in one commit, re-check `prewarmBootstrap` (index.js line 440).
4. **Honest mock parity.** Every new optional seam method gets a real mock implementation; components feature-detect (`typeof backend.x === "function"`), never `kind === "real"`.
5. **Registrar contract** (`DESIGN.md`): quiet reads, marginalia toasts for writes (dialogs only for irreversible-ish), honest latency/truncation labels, semantic daisyUI tokens.
6. **Perf facts**: typed searches walk the full corpus (~2.5 s); debounce 300 ms (`mail.scheduleRefresh`); `searchMessages` ≤ 200 rows/call; `getMessages` ≤ 10/call here; `updateMessage` accepts a folder's worth of ids per the addon (no schema cap) — 50/chunk is Talaria's own `UPDATE_CHUNK` (real-backend.ts:443), so batch-call counts scale with our chunk size; attachment search scans ≤ 500 messages/call.
7. **Verification levels.** L1 vitest in `spa/tests/` (always-on: CI); L2 mock harnesses `spa/scripts/*-mock-check.mjs` (in CI on every push, official Playwright image; run locally while iterating); L3 real harnesses (live sidecar/Thunderbird; `settings-check.mjs` needs a production build + reachable sidecar). Each WP names its levels.

## Work packages

### WP 1.1 — Full-text body search (`searchBody`) (effort: M)

**Goal** — "Full text" toggle in the TopBar search; addon `warning` surfaced.

**Depends on** — none. **Files** — `spa/src/api/types.ts`, `spa/src/api/real-backend.ts`, `spa/src/api/mock-backend.ts`, `spa/src/stores/mail.ts`, `spa/src/components/TopBar.vue`, `spa/tests/searches.spec.ts`.

**Design** — `MessageQuery.searchBody?: boolean`; `SearchResult.warning?: string` (new — shared by WP 1.2/1.4). Real backend: `if (query.searchBody) args.searchBody = true`; `mapSearchEnvelope` reads `str(data.warning) || undefined`. Store: `bodySearch: boolean`, `toggleBodySearch()`, carried by `buildArgs()`; `mail.refresh()` toasts non-empty warnings (`toast.err("Note: …")`, same voice as `applyPatch`). UI: `btn-sm` chip beside the search input (desktop + phone rows), `aria-pressed`, agate hint "Searches bodies — slower"; 300 ms debounce unchanged; chip resets when the search clears. Mutually exclusive with WP 1.2 chips (addon refuses the combination; disable the sibling when one is active — the addon also refuses `searchBody` with `threadOf`, which the SPA only uses in `getThread`, so that path is unaffected). The chip is disabled while the search box is empty (`searchBody` requires a non-empty query — live-verified restriction).

**Mock parity** — mock matches `query.text` against fixture bodies only when `searchBody`; returns `warning` for <3-char terms.

**Verification** — L1 `searches.spec.ts`: body-only match with flag, warning through the envelope mapper. L2 `stage2-mock-check.mjs`: toggle chip, results change, hint visible. L3 none.

**Risk** — Unindexed folders give slow-empty answers; hint + honest totals cover it. Off by default.

### WP 1.2 — Attachment search (`attachmentName`/`attachmentType`) (effort: M)

**Goal** — `has:pdf` / `has:image` chips plus filename text; rows show matched files.

**Depends on** — WP 1.1 (warning plumbing, chip row). **Files** — same as WP 1.1 plus `spa/src/components/MessageRow.vue`, `spa/src/components/MessageListPane.vue`.

**Design** — `MessageQuery.attachmentName?: string; attachmentType?: "pdf" | "image"`; real backend maps `"pdf" → "application/pdf"`, `"image" → "image/"`. `MessageSummary.matchedAttachments?: AttachmentInfo[]` — the addon lists matching attachments per row; render names in the row's agate meta (`MessageRow` prop). List footer (pagination foot) gains an agate line when active: "Matched among the last 500 messages with attachments — encrypted/oversize/not-offline copies skipped" (map the addon's `attachmentSearch` skip report defensively). `buildArgs()` enforces: attachment filters win, drop `searchBody`, one-time note toast.

**Mock parity** — mock filters fixtures by attachment name/contentType; sets `matchedAttachments`, honest totals.

**Verification** — L1: filter + arg-mapping unit (wire values; exclusion rule). L2 `stage2-mock-check.mjs`: chip toggles, row shows filename. L3 optional.

**Risk** — ≤ 500-message scan can be slow on big mailboxes; footer note + skeletons are the honest treatment.

### WP 1.3 — Date-range quick filters (effort: M)

**Goal** — Today / 7 d / 30 d / This month / Custom / All time bar; fixes the silent 14-day default.

**Depends on** — none. **Files** — `spa/src/api/types.ts`, `spa/src/api/real-backend.ts`, `spa/src/api/mock-backend.ts`, `spa/src/stores/mail.ts`, `spa/src/components/MessageListPane.vue`, `spa/tests/query-args.spec.ts` (new).

**Design** — `type DateRange = "default" | "today" | "7d" | "30d" | "month" | "all" | { start: string; end: string }`; store `dateRange` carried in `buildArgs()`. Real backend: `"default"` → unchanged `recentQueryArguments()`; `"all"` → omit both args; otherwise `args.startDate/endDate = floorToHour(iso)` — new exported pure fn. **The rule:** the default-view formula stays byte-identical to `recentQueryArgs()`; this WP does not change it. User ranges are distinct cache keys by construction (canonicalJson sorts args) but must still be hour-floored so repeats within the hour share one entry. "All time" = full-corpus walk that may not complete — live probe: `{count: 9865, incomplete: true}` — so the chip carries the agate hint "Whole register — slower, may be partial" and the result footer gains an honest "incomplete — narrow the range" state (the envelope's `incomplete` is surfaced beside WP 1.1's `warning`; `mapSearchEnvelope` drops both today). Range is orthogonal to scope/search text.

**Mock parity** — mock filters fixtures by `query.dateRange` against `ago:` offsets.

**Verification** — L1 `query-args.spec.ts`: `floorToHour` stability; **frozen-formula tripwire** comparing default-view args against the current formula string (the cache-key guard); preset→ISO mapping. L2 `stage2-mock-check.mjs`: presets change row counts/label. L3 none.

**Risk** — Breaking the sync rule is the big one; the tripwire test exists for it. Deep-linking ranges is Tier 2 (URL routing).

### WP 1.4 — Tag filter (`tag` param) (effort: S)

**Goal** — Tag chips beside Unread/Flagged.

**Depends on** — WP 1.1. **Files** — `types.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `MessageListPane.vue`, `searches.spec.ts`.

**Design** — `MessageQuery.tag?: string`; store `tagFilter: string | null`, `toggleTagFilter(tag)`. Known-tag constant in `stores/mail.ts`: TB defaults `Important`, `Work`, `Personal`, `To Do`, `Later` (`$label1`…`$label5`) — shared with WP 4.1, grown from `updateMessage` warnings. Chips render `badge-dash` like the reader's tag display. Unknown tag → addon answers with a `warning` listing known tags → WP 1.1 plumbing toasts it; chip stays (matched as raw keyword).

**Mock parity** — mock filters `summary.tags.includes(tag)`; `warning` for unknown tags.

**Verification** — L1: tag filter + unknown-tag warning via mock. L2 `stage2-mock-check.mjs`: chip narrows register. L3 none.

**Risk** — Minimal.

### WP 1.5 — Conversations / senders list modes (`groupBy`) (effort: L)

**Goal** — List-mode toggle: entries / conversations / senders.

**Depends on** — WP 1.3 (range applies). **Files** — `types.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `MessageListPane.vue`, `MessageRow.vue`, `searches.spec.ts`.

**Design** — `MessageQuery.groupBy?: "sender" | "thread"`. Addon: `fields` is **not** allowed with `groupBy`; rows are one-per-group with `latestId` (newest non-draft). New mapper `mapGroupEnvelope` (sibling of `mapSearchEnvelope`) into:

```ts
interface GroupRow { kind: "sender" | "thread"; label: string; count: number;
  latestId: string; latestDate: string; unread: number; folderPath: string; }
```

Store `listMode: "entries" | "senders" | "conversations"`; grouped rows reuse the `@tanstack/vue-virtual` virtualizer (flat array) with a compact `MessageRow` variant (label, count badge, unread dot, latest date). Activation: senders → `mail.setSearchText("from:<address>")`; conversations → `mail.select(latestId)` (opens record sheet + existing `threadOf` panel). Pagination via the same `offset`/`hasMore` envelope in `loadMore()`. **Batch bar disabled in group modes** (group rows are not messages): hide Select, agate note; `checkAllVisible` never sees group rows.

**Mock parity** — mock groups fixtures by sender/thread-of-subject, `latestId` = newest non-draft.

**Verification** — L1: grouping counts, newest-non-draft pick, `fields` omitted on grouped args. L2 `stage2-mock-check.mjs`: mode toggle, row shape, Select hidden, sender click fills search. L3: **live capture first run** — grouped answer shape is the least-documented area; write `mapGroupEnvelope` from it.

**Risk** — Wire shape loosely documented; mapper built from live capture, `entries` stays default.

### WP 1.6 — Duplicate collapsing (`dedupByMessageId`) (effort: S)

**Goal** — "N copies" affordance in All-mail.

**Depends on** — none. **Files** — `types.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `MessageRow.vue`, `searches.spec.ts`.

**Design** — **`dedupByMessageId` defaults to `true` in the live addon schema: the addon already collapses copies, and Talaria sends no dedup arg at all.** The only work is the `dupLocations` column: `MessageSummary.dupLocations?: string[]`, added to the fields list **only for explicit non-default queries** — adding it to `ROW_FIELDS` requires the same field in `recentQueryArgs()` (sidecar/src/index.js) in the same commit (constraint 3), so the default view stays byte-identical to the prewarmed bootstrap key. UI: rows in explicit queries show an agate "×N copies" badge (`title` lists `dupLocations` resolved via `accounts.folderByPath`). Read-only — no jump-to-copy (Tier 2 candidate).

**Mock parity** — mock dedups two seeded copies of one message, returns `dupLocations`.

**Verification** — L1: collapse + mapping. L2 `stage2-mock-check.mjs`: badge in All-mail, gone when scoped. L3 none.

**Risk** — Row id survives dedup; `pendingMoves` keyed by id still behaves.

### WP 1.7 — Read-only Trash & Junk browsing (effort: S)

**Goal** — Explicit consultable Discarded section; deletion stays Thunderbird-only.

**Depends on** — none. **Files** — `SidebarPane.vue`, `MessageListPane.vue`, `accounts.spec.ts` (MoveMenu assertion only).

**Design** — Rail already renders trash/junk and an explicit `folderPath` scope already reaches them; `registerUnread` already excludes their tallies (`stores/accounts.ts` line 119). Changes: group `kind === "trash" || kind === "junk"` under a muted agate subsection ("Discarded — kept by Thunderbird"), `text-base-content/55`; `selectScope(path)` works as today; hide the Select button and batch controls when the scope's kind is trash/junk (`accounts.folderByPath(scope)`); `MOVABLE_KINDS` already refuses them as targets — assert, don't change.

**Mock parity** — none (fixtures already include trash/junk folders).

**Verification** — L1 `accounts.spec.ts`: grouping helper + muted-kinds list. L2 `w1-mock-check.mjs`: scope into Trash renders rows, Select hidden. L3 none.

**Risk** — None; presentational + guarded control.

### WP 1.8 — Cheap scoped counters (`countOnly`) (effort: S)

**Goal** — Instant match totals without pulling rows.

**Depends on** — WP 1.3; consumer WP 4.5. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `query-args.spec.ts`.

**Design** — New optional seam method `countMessages?(query: MessageQuery): Promise<{ count: number; incomplete: boolean }>`; real backend sends `countOnly: true` and **omits `fields`** (invalid combo), and reads **`data.count`/`data.incomplete`** — `countOnly` answers `{ count, incomplete }`, not `totalMatches` (live-verified; `incomplete: true` on the full corpus). `incomplete` surfaces to consumers as the honest "partial count" state; mock answers `{ count: rows.length, incomplete: false }`. Refactor the arg builder out of `real-backend searchMessages` as an exported pure fn for testability. Consumers call it debounced (300 ms), never during `listLoading`. Interim without the seam change: `{ ...args, maxResults: 1 }` reads `totalMatches` (complete-answer path) — a different shape than `countOnly`; never mix the two in one UI number.

**Mock parity** — `countMessages` from fixture counts.

**Verification** — L1: builder emits `countOnly: true`, no `fields`. L2 via WP 4.5's harness work. L3 none.

**Risk** — `countOnly`+`fields` invalid; single choke-point builder, unit-tested.

### WP 1.9 — `getRecentMessages` digest (effort: M)

**Goal** — "New since last visit" popover + faster recents path (tool is TTL-cached, never called).

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `stores/boot.ts`, `TopBar.vue` (folio popover), `backend-seam.spec.ts`.

**Design** —

```ts
interface RecentQuery { daysBack?: number; unreadOnly?: boolean; maxResults?: number; offset?: number; }
getRecentMessages?(query: RecentQuery): Promise<SearchResult>; // same envelope/rows as searchMessages
```

Last-visit bookkeeping in `stores/boot.ts` (owns the snapshot persist): `talaria.lastVisit` ISO in localStorage, updated on visibility hidden. At boot, if `lastVisit` exists: one `getRecentMessages({ daysBack: min(daysSince+1, 30) })`, filter rows `date > lastVisit`, render a marginalia popover from the TopBar folio ("4 new since Tuesday"), rows are `MessageSummary` → `mail.select(id)`. Honest states: no lastVisit → absent; > 30 d → cap and label "newest 30 days".

**Mock parity** — `getRecentMessages` from fixture dates.

**Verification** — L1 `backend-seam.spec.ts`: envelope mapping, daysBack cap, lastVisit round-trip. L2 `phase4-check.mjs MODE=mock`: popover with seeded rows. L3 optional one read-only call in `real-check.mjs`.

**Risk** — Low; cached + write-flushed already (cache.js lines 34, 181). Digest rows render outside `mail.messages` — they never inherit the register's filter state.

### WP 2.1 — Inline CID images, client-side splice (effort: L)

**Goal** — Render `cid:` images in HTML bodies; no network fetch; outside the remote-image consent gate.

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `spa/src/api/mime.ts`, `ReaderPane.vue`, `mime.spec.ts`.

**Design** — Compare: (a) addon `includeInlineImages: true` appends MCP image blocks — rejected: `parseToolResult` (sidecar index.js line 299) keeps only `type:"text"` items, so images are silently dropped and the sidecar parser would need extending, for the same end result. (b) client-side splice — **chosen**: the raw source is already fetched and cached (`pagedRawSource`).

```ts
// mime.ts
export function extractPartByContentId(raw: string, cid: string): Uint8Array | null;
// backend-interface.ts
getMessageInlineImages?(id: string, folderPath: string): Promise<Record<string, Uint8Array>>;
```

Reader flow: if the body contains `cid:` and the seam method exists, fetch the map once; sanitize as today, then a `DOMParser` pass replaces `img[src^="cid:"]` with blob-object URLs **post-sanitization** (no `data:` URI ever crosses `ALLOWED_URI_REGEXP`); revoke on selection change. **Consent interplay:** CID images are parts of the message, not remote fetches — they render regardless of consent and are excluded from `countRemoteImages`. Sanitizer split: allow `img` with `src="cid:…"` placeholder values even when remote is "blocked" (hook checks the src prefix); full `img` when allowed as today. Missing part → broken indicator + agate note.

**Mock parity** — mock `getMessageInlineImages` returns a tiny PNG per fixture part; one fixture body uses `cid:`.

**Verification** — L1 `mime.spec.ts`: `extractPartByContentId` on a multipart/related fixture (angle-bracket and bare ids, missing → null). L2 `stage2-mock-check.mjs`: cid fixture renders an img while remote images are blocked. L3 `real-check.mjs` addition: real newsletter renders inline images without consent.

**Risk** — MIME variety (`multipart/related` start attr); matcher tolerates both id forms. Blob URL lifecycle tied to the selection watcher.

### WP 2.2 — List-Unsubscribe affordance (effort: M)

**Goal** — Unsubscribe options in the record sheet; mailto prefills a draft — the send is always an explicit user action, wherever the Send button lives.

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `ReaderPane.vue`, `backend-seam.spec.ts`.

**Design** —

```ts
interface UnsubscribeInfo { mailto?: string; https?: string; oneClick?: boolean; }
interface MessageHeaders { headers: string; unsubscribe?: UnsubscribeInfo; }
getMessageHeaders?(id: string, folderPath: string): Promise<MessageHeaders>;
// real: getMessages { messages: [{ messageId, folderPath }], headersOnly: true }
```

Store: `headersById: Map<string, MessageHeaders>`, fire-and-forget `loadHeaders(id)` after the detail lands in `select()`. UI (agate line under the meta grid): https → `window.open(url, "_blank", "noopener")`; mailto → `compose.openNew()` prefilled `to`/subject "unsubscribe"/body "unsubscribe" (draft only); `oneClick` → disabled text "One-click unsubscribe needs a sending register — use the link or Thunderbird."

**Mock parity** — mock fabricates headers from fixtures; one fixture carries all three forms.

**Verification** — L1: mapping (mailto/https/oneClick, malformed tolerated). L2 `stage3-mock-check.mjs`: mailto click opens the composer as a draft (the current no-Send assertion holds until WP 7.1 rewrites it as probe-gated). L3 none.

**Risk** — `getMessages` never cached; lazy one-call-per-open keeps cost off the open path.

### WP 2.3 — Raw-headers viewer (effort: S)

**Goal** — Collapsible "Headers as received" section.

**Depends on** — WP 2.2 (same call, cached). **Files** — `ReaderPane.vue`.

**Design** — `<details>` after the meta grid; `<pre class="agate overflow-x-auto">` with `MessageHeaders.headers` rendered via `escapeHtml` (never `v-html`). Hidden when the seam method is absent (feature-detect like `canExport`). Copy button → clipboard + `toast.ok("Headers copied")`.

**Mock parity** — covered by WP 2.2.

**Verification** — L2 `stage3-mock-check.mjs`: expand, fixture header containing `<` renders literally. L1/L3 covered/none.

**Risk** — Minimal.

### WP 2.4 — Raw-source viewer (effort: S)

**Goal** — Read the full RFC 2822 source in-app.

**Depends on** — none. **Files** — `ReaderPane.vue`.

**Design** — Toolbar button next to Export, gated on `canExport`: overlay sheet with monospace `<pre>` of `bytesToText((await getBackend().getMessageSource!(id, folderPath)).bytes)` (`bytesToText` from `api/mime.ts`), escaped text, copy button, Esc closes, `print:hidden`, agate caption "Exact message source — N bytes". No new cap logic — Export already fetches the full source.

**Mock parity** — none (`getMessageSource` exists, mock-backend.ts line 1366).

**Verification** — L2 `stage2-mock-check.mjs`: open, text visible, Esc closes. L1/L3 none.

**Risk** — Large sources as text nodes; render in a scroll container only.

### WP 2.5 — Inline attachment previews + save-all (effort: M)

**Goal** — Image/PDF previews from already-extracted bytes, plus a "Save all" loop with progress.

**Depends on** — none (existing `getAttachment`). **Files** — `ReaderPane.vue` (or new `AttachmentPreview.vue`).

**Design** — For `contentType` image/* or `application/pdf`: "Preview" control next to Download, same `canDownload` gate and `DOWNLOAD_MAX_BYTES` (25 MB, ReaderPane.vue line 236). `dialog` overlay: `URL.createObjectURL(new Blob([bytes], { type }))`; PDF via `<iframe :src="blobUrl">` plus an agate "Open in new tab" fallback (blob-PDF support varies by browser). Revoke on close. Preview-after-download reuses the one-entry `rawCache` — no extra fetch. **Save all:** a "Save all" link in the attachments heading loops `getAttachment` **sequentially** (one `downloadingName` at a time, existing guard) reusing the cached raw source; per-file `saveBlob`, aggregate `toast.ok("Saved N attachments")` / partial-failure `err` naming the file that failed; skip + toast files over `DOWNLOAD_MAX_BYTES`.

**Mock parity** — none new.

**Verification** — L2 `stage2-mock-check.mjs`: preview a seeded PNG, assert visible, close clean; multi-attachment fixture → Save all downloads every file (Playwright download events) with the aggregate toast. L1/L3 none.

**Risk** — Hardened browsers block blob-URL PDFs; the fallback link is the honest answer.

### WP 2.6 — Thread row actions + reply-to-newest (effort: M)

**Goal** — Per-thread read/flag/move, jump-to-folder, client-side "reply to newest". **No `latestInThread`** (sidecar refuses its parent tools).

**Depends on** — none. **Files** — `ThreadSection.vue`, `stores/mail.ts`, `stores/compose.ts`, `compose.spec.ts`.

**Design** — Per non-current row: quiet read/flag toggles + `MoveMenu` using `{ id: summary.id, folderPath: summary.folderPath }` (thread summaries carry per-row folders via `loadThread`), through the existing `mail.setRead`/`setFlagged`/`moveTo`. Jump-to-folder: agate "filed under X" link → `accounts.selectScope(summary.folderPath)`. Reply-to-newest: new compose action `openReplyToThread(newestId: string, all: boolean)` — pick the newest **non-draft** row of `mail.threadSummaries`, await `mail.select(newestId)` (follow the `openDraft(id)` await pattern), then run the existing `openReply` pipeline. Button in the ThreadSection header when `compose.entryVisible` and the newest row isn't the open one.

**Mock parity** — none new.

**Verification** — L1 `compose.spec.ts`: newest-non-draft pick. L2 `w1-mock-check.mjs`: thread row flag toggles optimistically, jump re-scopes. L3 via `w1-check.mjs` writes.

**Risk** — `select()` is async; guard on `selectedId` before reading `selectedDetail`.

### WP 2.7 — `.ics` invite detection (effort: S)

**Goal** — Read-only summary card for `text/calendar` attachments.

**Depends on** — none. **Files** — new `spa/src/api/ics.ts`, `ReaderPane.vue`, new `spa/tests/ics.spec.ts`.

**Design** —

```ts
export interface IcsSummary { summary?: string; dtStart?: string; dtEnd?: string; location?: string; recurring?: boolean; }
export function parseIcsSummary(bytes: Uint8Array): IcsSummary | null; // unfold lines, first VEVENT wins, never throws
```

Attachments list: when `attachment.contentType === "text/calendar"`, render a card (calendar glyph, SUMMARY bold, DTSTART–DTEND via `format.ts` helpers, LOCATION agate, "recurring" chip) + "Save .ics" through the existing `downloadAttachment`. Parse failure → generic attachment row. Agate line "Import into Thunderbird to respond." No calendar write, no RSVP.

**Mock parity** — one fixture gains a `text/calendar` attachment with a minimal VEVENT.

**Verification** — L1 `ics.spec.ts`: unfolding, missing DTEND, no-VEVENT → null. L2 `stage2-mock-check.mjs`: card renders. L3 none.

**Risk** — ICS variety; parser extracts four properties only.

### WP 3.1 — "Sync now" per folder (effort: S)

**Goal** — On-demand server-side folder refresh. Sidecar change ships in the same commit.

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/accounts.ts`, `SidebarPane.vue`, `MessageListPane.vue`, `sidecar/src/index.js`, `accounts.spec.ts`.

**Design** — Seam: `refreshFolder?(folderPath: string): Promise<void>` → `listFolders { refresh: folderPath }` (addon waits ≤ 20 s). **Timeout allowance:** `rpc()` aborts at `RPC_TIMEOUT_MS` = 20 s; extend the widened-timeout ternary (index.js line 253) to give `listFolders`-with-`refresh` 30 s. The refresh call has a distinct cache key (args differ), but a successful refresh changes search results: run `flushAfterWrite()` after it succeeds (reuse cache.js export). Store: `syncingPaths: Set<string>` in `accounts`, `syncFolder()` → refresh → `loadFolders()` + `mail.refresh()`. UI: quiet refresh icon per rail row (`.touch-target` ring) + "Sync now" ghost button in the list header when scoped; `animate-spin` while pending; `toast.ok("Checked <name> for new mail")`.

**Mock parity** — `refreshFolder` resolves after ~300 ms and bumps a fixture counter so a fake message "arrives" (end-to-end assertable).

**Verification** — L1 `accounts.spec.ts`: pending→done state machine, failure tolerated. L2 `w1-mock-check.mjs`: Sync now, fake mail arrives, register refreshes. L3 `real-check.mjs` addition: one INBOX refresh inside the 20 s budget.

**Risk** — Slow IMAP; per-folder disabled-while-pending, never a global block.

### WP 3.2 — Server-side saved searches (virtual folders) (effort: M)

**Goal** — List TB virtual folders in the rail; create them; coexist with localStorage searches.

**Depends on** — none. **Files** — `real-backend.ts`, `mock-backend.ts`, `stores/accounts.ts`, `SidebarPane.vue`, `stores/searches.ts`, `searches.spec.ts`, `accounts.spec.ts`.

**Design** — `FOLDER_KINDS` already maps `"savedsearch"`; new optional seam `listSavedSearches?(): Promise<Folder[]>` (real: `listFolders { savedSearches: true }`; live-verified that the addon returns them *instead of* folders, so issue both calls). Rail: separate "Virtual folders" subgroup under Searches, agate note "Created in Thunderbird"; click → `selectScope(folder.path)` (verify live that `searchMessages` accepts a virtual path as `folderPath`; fallback = run the query parsed from `Folder.name` — read-only, honest). **Creation is bigger than "name + query":** live schema shows it is `createFolder { parentFolderPath, name, savedSearch: { searchFolderPaths*, conditions*, searchOnline } }` — `searchFolderPaths` and `conditions` ("as createFilter conditions") are **required**, so the control is a real filter-condition editor, not a bookmark text box. Ship read-only listing first; if creation is wanted, scope it to one folder + one "subject contains" condition mapped from a minimal template, with the seam signature `createSavedSearch?(name: string, scopePaths: string[], conditions: Condition[]): Promise<CreateFolderResult>` — honest fine print in the UI. **Coexistence:** localStorage `searches.ts` stays the default for Talaria-created searches; no migration of client bookmarks (deleting them would be a write-ish surprise); Settings Search card text (SettingsView.vue ~line 323) names both.

**Mock parity** — two seeded virtual folders; in-memory `createSavedSearch` (validating the required scope-paths/conditions args).

**Verification** — L1: rail grouping (`accounts.spec.ts`); `searches.spec.ts` must keep passing untouched. L2 `stage2-mock-check.mjs`: listed + created search appears. L3: live probe of `savedSearches` answer shape before trusting the mapper.

**Risk** — Undocumented virtual-folder scoping; fallback path keeps the feature honest.

### WP 3.3 — Folder tree collapse, rail-side create, kind icons (effort: S)

**Goal** — Collapsible depth tree, per-folder create in the rail, distinct kind icons.

**Depends on** — WP 1.7 (shares grouping). **Files** — `SidebarPane.vue`, `stores/accounts.ts` (or `stores/ui.ts`) `collapsedPaths`, `IconGlyph.vue`, `accounts.spec.ts`.

**Design** — `Folder.depth` is mapped; add `collapsedPaths: Set<string>` (pinia, unpersisted) and a `visibleFolders` getter filtering children of collapsed paths; parent rows get `chevron-down/right` toggles. Per-row create reuses `mail.createFolderUnder(parentPath, name)`. **Icons — correction:** `spa/scripts/make-icons.mjs` is the PWA favicon rasterizer, *not* an icon pipeline; icons are hand-authored `<template>` blocks in `IconGlyph.vue` (see the `IconName` union, lines 10–50). Add drawn paths `folder-sent`, `folder-drafts`, `folder-archive`, `folder-junk` (a trash glyph already exists) on the 24×24/1.6 grid, and extend `folderIcon(kind)` to cover every `FolderKind`.

**Mock parity** — none.

**Verification** — L1 `accounts.spec.ts`: `visibleFolders` filtering, parent detection. L2 `w1-mock-check.mjs`: collapse a branch, create a folder from the rail, icons per kind. L3 none.

**Risk** — Visual only; keep the authored stroke discipline.

### WP 4.1 — Tag editing (effort: M)

**Goal** — Add/remove tags from the reader toolbar and batch bar.

**Depends on** — WP 1.4 (tag constant). **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, new `TagPicker.vue`, `ReaderPane.vue`, `MessageListPane.vue`, `backend-seam.spec.ts`.

**Design** —

```ts
export interface MessagePatch { read?: boolean; flagged?: boolean; moveTo?: string;
  addTags?: string[]; removeTags?: string[]; } // names or $labelN keys
```

`patchOf()` maps the new fields; **never mix tags with `moveTo` in one call** (the existing IMAP tag/move-ordering comment at `patchOf`). Live schema confirms `addTags`/`removeTags` on `updateMessage` ("by label or key") — **pre-enabled, no gate flip**. The widening is not one interface line: `applyPatch`'s inline patch type (`{ read?, flagged? }`, mail.ts:527) and its rollback capture (`before` stores only read/flagged, mail.ts:535) widen to tags too. Store `setTags(items, { add?, remove? })` — optimistic like `applyPatch`: flip `summary.tags`, settle, roll back on failure, toast result + `result.warning` (the addon lists known tags in warnings → feed WP 1.4's constant, session-cached). `TagPicker.vue`: dropdown of known tags + applied state; reader toolbar (beside Flag) and batch bar ("Tags" button, mirroring Move).

**Mock parity** — mock `updateMessages` applies tag patches, `warning` for unknown names.

**Verification** — L1: patch mapping (no move+tag mixing), optimistic rollback via mock. L2 `w1-mock-check.mjs`: tag a row (chip appears), batch-tag. L3 `w1-check.mjs` extension: one real add/remove round-trip.

**Risk** — Keyword vs display-name mismatch; covered by the warning path. Never add+remove the same tag in one call.

### WP 4.2 — `applyFilters` UI (effort: S)

**Goal** — "Run filters now" on the scoped folder.

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `stores/mail.ts`, `MessageListPane.vue`, `backend-seam.spec.ts`, `DESIGN.md`.

**Design** —

```ts
interface FilterRunResult { ran: boolean; skipped?: string[]; warning?: string; }
runFilters?(folderPath: string): Promise<FilterRunResult>; // applyFilters { folderPath }
```

The tool is enabled server-side and already in sidecar `WRITE_TOOLS` — cache flush is wired (cache.js line 67, index.js line 577); no sidecar change. After a successful run, `void useAccountsStore().refreshUnread()` (the `applyPatch` pattern, mail.ts:552) — the sidecar flush updates the cache; this updates the Pinia tallies. Placement: list-header ghost button, visible when scoped to a folder and `mail.actionsVisible`. The addon runs only enabled "Manually Run" rules and lists skipped ones — toast "Filters ran on <name> · N rules skipped" with skipped names truncated in the agate text. **Bulk-consequence decision:** a filter run is a batch of reversible moves → marginalia with an explicit verb, no dialog (DESIGN.md's dialog bar is "irreversible-ish"); add one sentence to DESIGN.md's posture paragraph.

**Mock parity** — `runFilters` moves one seeded fixture, returns `skipped: ["Weekly digest (not Manually Run)"]`.

**Verification** — L1: mapping (skipped list, warning). L2 `w1-mock-check.mjs`: button only when scoped; run moves the seeded row; toast names the skip. L3 manual (real filter setups are operator-specific).

**Risk** — No filters configured → honest "No manually-run filters matched" toast.

### WP 4.3 — Read-only `listFilters` view (effort: S)

**Goal** — Settings "Incoming rules" card.

**Depends on** — none. **Files** — `backend-interface.ts`, `real-backend.ts`, `mock-backend.ts`, `SettingsView.vue`, `backend-seam.spec.ts`.

**Design** —

```ts
interface FilterRule { name: string; enabled: boolean; manual?: boolean; conditions?: string[]; actions?: string[]; }
listFilters?(): Promise<FilterRule[]>;
```

New SettingsView card between Privacy and Accounts: agate table (name, status dot, manual-run marker, actions summary); footer "Rules are edited in Thunderbird — nothing here writes." Filter **writes** (`createFilter`/`updateFilter`/`deleteFilter`/`reorderFilters`) stay out of the seam entirely (disabled server-side). Feature-detect; hide the card when absent or errored.

**Mock parity** — four fixture rules (enabled/manual variety).

**Verification** — L1: defensive mapper. L2 `phase4-check.mjs MODE=mock`: card renders, no write controls (seam stays clean of `/filter.*(create|update|delete|reorder)/i`). L3 none.

**Risk** — None.

### WP 4.4 — Undo-move marginalia (effort: M)

**Goal** — "Filed under X · Undo" toast reversing the last move.

**Depends on** — none. **Files** — `stores/toast.ts`, `stores/mail.ts`, new `spa/tests/undo.spec.ts`.

**Design** —

```ts
interface Toast { id: number; kind: "ok" | "err"; text: string;
  action?: { label: string; run: () => void }; } // lifetime 7 s when action present
```

`mail.moveTo` already computes `originals` before optimistic removal — extend it to keep an `{ id → fromFolderPath }` map and, on success, push the toast with `action { label: "Undo", run: undoMove }`. `undoMove`: per origin folder `updateMessages(ids, { moveTo: origin })`, then delete matching `pendingMoves` entries (else `MOVE_ECHO_MS` = 20 s suppression hides the restored rows), refresh. Rules: newest move displaces the old slip; touched ids derive as `items ∖ notFound` (`notFound: string[]` is non-optional in `UpdateResult` — there is no id-set field to read); undo failure toasts `err` and leaves rows moved (honest). No undo for composer discard (draft → Trash stays final). Action-bearing slips are exempt from `VISIBLE_MAX = 3` eviction (evict only expired slips) and live 7 s — a fresh undo slip must not be shifted out by unrelated toasts; `push()` gains an options arg (`lifetime`, `sticky`).

**Mock parity** — none new.

**Verification** — L1: undo restores rows + clears `pendingMoves`; displacement rule. L2 `w1-mock-check.mjs`: move, undo within 7 s, row returns. L3 via `w1-check.mjs`.

**Risk** — IMAP copies settle under new ids; undo re-moves the captured (new) ids — correct; `notFound` handling covers stragglers.

### WP 4.5 — Mark-folder-as-read / select-all-matching (effort: M)

**Goal** — Apply read/flag to every match of the current query.

**Depends on** — WP 1.8, WP 1.3. **Files** — `stores/mail.ts`, `MessageListPane.vue`, `backend-seam.spec.ts`.

**Design** — `collectAllMatching(cap = 2_000): Promise<MessageRef[]>`: loop `searchMessages(buildArgs({ maxResults: 200, offset }))` until `!hasMore`, stopping at the cap with an honest toast ("Stopped at 2 000 — narrow the query"). Batch-bar button "Match all (N)" — count from `countMessages` (WP 1.8, debounced). Confirmation: same marginalia-vs-dialog decision as WP 4.2 — mark-read is reversible, so a single explicit click on a button naming scope and count ("Mark all N read — this page's query"), no dialog; progress in the head bar ("Filing… 400 of 1 240"); chunked through `updateMessages` (`UPDATE_CHUNK = 50`). Disabled while `writeBusy`; refused in trash/junk scopes (WP 1.7).

**Mock parity** — none new (mock pages already).

**Verification** — L1: pagination loop (in-test fixtures > 200), cap, chunk sizes. L2 `w1-mock-check.mjs`: Match all → head count updates. L3 `w1-check.mjs` extension on a small real folder (mark all read + revert).

**Risk** — 10 sequential calls for 2 000 rows; progress display keeps it honest.

### WP 5.1 — Draft attachments (effort: L)

**Goal** — Attach files to drafts; forward-with-attachments prefilled from the original's bytes.

**Depends on** — none (forward path uses existing `getAttachment`). **Files** — `backend-interface.ts` (`DraftFields`), `real-backend.ts` (`saveDraftCall`), `mock-backend.ts`, `stores/compose.ts`, `ComposerSheet.vue`, `compose.spec.ts`.

**Design** —

```ts
interface DraftAttachment { name: string; contentType?: string; content: string; } // base64, no data: prefix
interface DraftFields { /* … */ attachments?: DraftAttachment[]; }
```

**Exact addon wire shape is not in the README** ("file paths or inline base64 objects"): before wiring, read the `saveDraft` inputSchema from `POST /api/tools/list` (same probe pattern as `hasComposeTools`) and adapt in `saveDraftCall` only — `DraftAttachment` stays the seam type. Composer: attach row in the footer (multi-file input), list with `byteSize` + remove; store state `attachments: DraftAttachment[]`, `markDirty()` on change. Forward-with-attachments: `openForward()` fetches the original's attachments via `getAttachment`, bytes → `base64FromBytes` (`api/mime.ts`), prefills the list; the "attachments are not copied" note (compose.ts line ~259) becomes conditional on extraction failure. Caps: refuse > 20 MB total with a toast. Update path: probe whether `draftId` updates replace or append attachments; if they drop them, re-send the list on every save.

**Mock parity** — mock `saveDraft` stores attachments on the fixture draft; reopening lists them.

**Verification** — L1 `compose.spec.ts`: list state, base64 conversion, cap refusal, `fields()` carries attachments. L2 `stage3-mock-check.mjs`: attach → save → reopen shows it; forward prefills names. L3 `stage3-check.mjs`: real draft with a small attachment, read back via `getMessage`, then discard via the existing Trash path.

**Risk** — Rate-limiting providers APPEND slowly; the 90 s sidecar write window covers `saveDraft`. Keep the saving label honest.

### WP 5.2 — Inline images + link button in the editor (effort: M)

**Goal** — Tiptap Image + Link toolbar controls; sanitizer policy stated.

**Depends on** — none (same composer surface as WP 5.1, otherwise independent). **Files** — `ComposerSheet.vue`, `stores/compose.ts`, `spa/package.json` (`@tiptap/extension-image` only — Link ships in `@tiptap/starter-kit` 3.35.0 via its `link` option; adding the separate extension risks double registration), `DESIGN.md`.

**Design** — Toolbar gains Link and Image. Link: selection → inline URL input (Esc cancels) → `chain().focus().extendMarkRange("link").setLink({ href })`, `https?:` only. Image: file input → `base64FromBytes` → `setImage({ src: "data:image/…;base64,…" })`, ≤ 1 MB/image and ≤ 4 MB total (deliberately the addon's inline-image caps). **Sanitizer policy (record in DESIGN.md):** draft bodies may carry `data:image/*` — they do not phone home; remote `http(s)` image sources stay forbidden in the composer (`sanitizeBody`); the draft-reopen sanitizer (which strips all images today) is extended to *keep* `data:image/*`; anchors keep `ALLOWED_URI_REGEXP /^(?:https?|mailto):/i` — no `javascript:`, no `data:text/html`.

**Mock parity** — save/reopen round-trip (mock stores the body as-is).

**Verification** — L1 `compose.spec.ts`: reopen keeps `data:image/png`, drops remote img and `javascript:` hrefs. L2 `stage3-mock-check.mjs`: insert image + link, save, reopen, both survive. L3 `stage3-check.mjs` round-trip.

**Risk** — Tiptap 3 API drift vs v2 docs; pin versions, follow the existing `@tiptap/vue-3` usage.

### WP 5.3 — Plain-text mode toggle (effort: S)

**Goal** — Compose a text-format draft.

**Depends on** — none. **Files** — `real-backend.ts` (`saveDraftCall`), `stores/compose.ts`, `ComposerSheet.vue`, `compose.spec.ts`, `DESIGN.md`.

**Design** — `saveDraftCall` hardcodes `isHtml: true` (line 471). Add `DraftFields.isHtml?: boolean` (default true) + compose-store `plainText`. **First save of a new draft** with `plainText` omits `isHtml` → text-format draft; editor becomes a plain textarea storing escaped text. **Format locks at creation** (real-backend.ts comment block lines 445–450): the toggle is disabled with an agate hint ("Format is fixed at first save") once `draftId` exists; reply/forward never offer it (they quote HTML). Updates of a text draft send no `isHtml` (omitted fields keep what the draft has — the `DraftFields` docblock contract).

**Mock parity** — mock records the format flag on the fixture draft.

**Verification** — L1: first-save args omit `isHtml` in plain mode; toggle disabled after `draftId`; update path sends no `isHtml`. L2 `stage3-mock-check.mjs`: plain draft round-trips as text. L3 `stage3-check.mjs` read-back — must include one **update** of a text draft that sends no `isHtml`, read back to confirm the format survived; the keep-format comment at real-backend.ts:445–450 is an assumption, not a verified fact.

**Risk** — Upstream format-keeping may vary by TB version; the live read-back is the proof.

### WP 6.1 — Capability matrix panel (effort: S)

**Goal** — Settings card rendering enabled/disabled tools + account access, consistent with the posture chip.

**Depends on** — none. **Files** — `SettingsView.vue`, new `stores/capabilities.ts`, `backend-seam.spec.ts`.

**Design** — Reuse the `POST /api/tools/list` probe (pattern: `hasComposeTools`, real-backend.ts lines 872–888). New optional seam `getCapabilityReport?(): Promise<{ tools: string[]; accounts: AccountAccess[] }>` — `getAccountAccess` rows mapped to the **live shape** `{ mode: string; accounts: Array<{ id: string; name: string; type: string }> }` (live-verified; the earlier `accountId`/`email`/`access` names were invented), with `mode` surfaced in the card. Render "What this register may do": grouped tool list (reads / organize / compose / calendar / contacts) with status dots; disabled rows named honestly ("disabled in Thunderbird's add-on settings"); legend mirrors the `TopBar.vue` `posture` computed. **Mock** must never list send/delete as enabled.

**Mock parity** — fixture tool list mirroring the live deployment: the enabled 21 (including `replyToMessage`/`forwardMessage` — **listed** though the sidecar refuses their calls) with `sendMail`, the deletion tools, folder-structure writes, contact/calendar/task writes and `displayMessage` absent/marked disabled; `sendMail`/deletes never listed as enabled.

**Verification** — L1: mapper (unknown tools tolerated, forbidden tools never enabled). L2 `phase4-check.mjs MODE=mock`: card renders, legend matches the chip. L3 real-mode `settings-check.mjs` (production build + reachable sidecar).

**Risk** — `getAccountAccess` row shape undocumented; defensive mapper + live probe.

### WP 6.2 — Event detail fields (effort: S)

**Goal** — Map and display `status`/`showAs`/`reminders`, currently dropped by `mapEvent`.

**Depends on** — none. **Files** — `types.ts` (`EventInfo`), `real-backend.ts` (`mapEvent`, line 358), `mock-backend.ts`, `AgendaView.vue`, `AgendaWidget.vue`, `backend-seam.spec.ts`.

**Design** —

```ts
export interface EventInfo { /* … */
  status?: "tentative" | "confirmed" | "cancelled";
  showAs?: "busy" | "free";
  reminders?: number[]; // display reminders, minutes before start
}
// mapEvent: copy raw.status/showAs when present;
// reminders = Array.isArray(raw.reminders) ? raw.reminders.filter(Number.isFinite) : undefined;
```

`AgendaView.vue` rows: `cancelled` → struck-through + agate "cancelled" chip; `tentative` → hollow-dot chip; `showAs: "free"` → agate "free" chip; `reminders` → agate "reminder N min" (first entry). `AgendaWidget.vue` dims cancelled. Mock fixtures gain one of each state.

**Mock parity** — fixture events carry the three fields.

**Verification** — L1: mapper round-trip (malformed reminders filtered). L2 `phase4-check.mjs MODE=mock`: chips render on the fixture day. L3 none.

**Risk** — None.

## Work packages — send & delete (owner decision 2026-11-24)

### WP 7.1 — Direct send from the composer (effort: M)

**Goal** — A Send button that actually sends (new message, reply, reply-all, forward), via the addon's `sendMail`.

**Depends on** — Tier 3 WP 3.6 (gate flip + skipReview decision) deployed; WP 5.1 for attachment parity on sends.

**Files** — `backend-interface.ts` (new optional `sendMail?(fields: SendFields): Promise<SendResult>`), `real-backend.ts`, `mock-backend.ts`, `stores/compose.ts` (a `send()` action beside `save()`), `ComposerSheet.vue` (Send button + footer copy), `TopBar.vue` (posture chip text), `SettingsView.vue` (posture computed), `backend-seam.spec.ts` (invariant rewrite — see below), `stage3-mock-check.mjs`/`stage3-check.mjs` (the no-Send assertions flip), `sidecar/src/cache.js` (`sendMail` → `WRITE_TOOLS` so a send flushes mail caches), `AGENTS.md`, `DESIGN.md`, `README.md` (security notes), `compose.spec.ts`.

**Design** —

```ts
interface SendFields { from?: string; to?: Recipient[]; cc?: Recipient[]; bcc?: Recipient[];
  subject: string; body: string; attachments?: DraftAttachment[]; }
interface SendResult { success: boolean; warning?: string; error?: string; }
```

Field names confirmed from the live `tools/list` inputSchema first (same probe discipline as WP 5.1). Store pipeline: **save → send → file the redundant draft to Trash** — the Sent folder becomes the durable copy; the send-state indicator in the footer replaces the "sending happens in Thunderbird" agate line ("Sending… / Sent · HH:MM / failed — <reason>", honest per the stateless-addon rule: Sent-folder read-back on L3 only). Reply/forward sends reuse the client-side composed bodies from the existing `openReply`/`openForward` pipelines; **threading headers are lost** when sent via `sendMail` (no In-Reply-To/References parameter) — the composer footer says so in reply/forward modes until WP 7.4 restores proper threading.

**The invariant flip, spelled out:** `backend-seam.spec.ts`'s `/send|delete|empty/i` grep breaks the moment `sendMail` lands. Replace it in the same commit with a probe-honesty assertion: the seam exposes `sendMail`/`deleteMessages`/`emptyTrash`/`emptyJunk`, and the UI affordance getters (`compose.entryVisible` + a new `canSend`/`canDelete`) all gate on the probe result — `canSend`/`canDelete` probe **only their own tool names** (`hasComposeTools`'s reply/forward requirement must not gate Send: those names persist in `tools/list` while the sidecar refuses the calls — listed ≠ callable). A Send button in review-mode (probe true, skipReview block still on) shows a distinct host-review state, not direct-send. Flip the harness assertions that check "no Send button" (stage3 harnesses) into "Send button appears only when probed-in; clicking it calls `sendMail` in the mock".

**Mock parity** — mock `sendMail` moves the fixture draft into a mock Sent folder and answers success; a seeded provider-error fixture drives the honest failure state.

**Verification** — L1: the `send()` pipeline (save → send → draft-to-Trash), probe gating, failure paths. L2: `stage3-mock-check.mjs` — Send button follows the probe, full send flow in mock, footer states. L3: `stage3-check.mjs` — one real send to an operator-controlled address, read back in the account's Sent folder (never trust the tool answer), then clean up.

**Risk** — Provider rate limits make sends slow (the 90 s sidecar compose window applies); the indicator stays honest. With send enabled, a sanitizer regression escalates (attacker-controlled bodies render in the SPA, same origin) — the DOMPurify posture and WP 2.1's `cid:` split keep the gate narrow; `sendMail`'s `dryRun` parameter can power a pre-send validation pass later.

### WP 7.2 — Delete to Trash via `updateMessage { trash: true }` (effort: M)

**Goal** — Delete entries from the row hover actions, context menu, batch bar, reader toolbar, and a `#`/`Del` key — Trash semantics: moved to Trash, recoverable via WP 1.7's Discarded section and the WP 4.4 Undo slip.

**Depends on** — **nothing gated**: the live `updateMessage` schema has `trash: boolean` ("Set to true to move message to Trash. Cannot be used with moveTo."), the tool is enabled and proxied today — no Tier 3 dependency. Pairs with WP 4.4 (undo marginalia); WP 1.7 renders the destination.

**Files** — `backend-interface.ts` (`MessagePatch.trash?: boolean` — schema-exclusive with `moveTo`), `real-backend.ts` (`patchOf()` maps it), `mock-backend.ts`, `stores/mail.ts` (`deleteItems()` — optimistic removal mirroring `moveTo`, settle passes, pending-delete echo suppression), `MessageRow.vue`, `RowContextMenu.vue`, `MessageListPane.vue` (batch bar), `ReaderPane.vue` (toolbar), `App.vue` (key), `ShortcutsHelp.vue`, `backend-seam.spec.ts`, `w1-mock-check.mjs`, `w1-check.mjs`.

**Design** — `patchOf()` sends `{ trash: true }` instead of `moveTo`; the schema makes the two mutually exclusive, so the patch builder refuses both in one call. This rides the always-enabled `updateMessage` — reversible, Undo-able, no gate flip (the addon's Delete-key tool `deleteMessages` stays a post-flip option in Tier 3 WP 3.7 if a live probe shows its per-account semantics diverge). In Trash/Junk scopes (WP 1.7), hide single-message delete — permanence there belongs to WP 7.3's explicit, confirmed actions; one semantics per surface. Undo: the WP 4.4 marginalia gains a Delete variant ("Deleted N entries — Undo", re-filing from Trash via `moveTo`). Tier 3 rollback note: because this path rides the always-enabled tool, an addon-gate rollback cannot re-close it — the SPA-side `canDelete` flag is the only gate for it.

**Mock parity** — mock `updateMessages` handles `trash: true` by moving fixtures to its Trash folder; Undo restores them.

**Verification** — L1: `deleteItems()` optimistic removal + rollback + echo suppression + undo path; patch builder refuses trash+moveTo. L2: `w1-mock-check.mjs` — delete a row → gone, Discarded count up; batch delete; Undo returns rows. L3: `w1-check.mjs` — real delete, verify in Trash via a scoped `searchMessages`, restore.

**Risk** — IMAP deletes settle asynchronously — the same echo family as moves; the settle-pass pattern is proven. Permanent-in-Trash stays out of this WP by design.

**Risk** — IMAP deletes settle asynchronously — the same echo family as moves; the settle-pass pattern is proven. Permanent-in-Trash stays out of this WP by design.

### WP 7.3 — Empty Trash / Empty Junk (effort: S)

**Goal** — Explicit, dialog-confirmed permanent deletion for the two Discarded folders.

**Depends on** — WP 1.7 (the Discarded section), WP 3.7 (gate).

**Files** — `backend-interface.ts` (`emptyFolder?(folderPath: string): Promise<{ ok: boolean }>` — mapped to `emptyTrash`/`emptyJunk` by folder kind), `real-backend.ts`, `mock-backend.ts`, `MessageListPane.vue` (scoped header action), `sidecar/src/cache.js` (`WRITE_TOOLS`), `DESIGN.md` (this is the sanctioned "irreversible-ish" dialog), `backend-seam.spec.ts`.

**Design** — A button in the register head only when the scope is Trash or Junk ("Empty Trash — N entries"), opening the one confirm dialog in the app whose count comes from a fresh `countOnly` call (WP 1.8), never a stale tally. Never offered unscoped — no blanket "empty everything" action.

**Mock parity** — mock empties the fixture folder; deleted fixtures leave the seed register.

**Verification** — L1: kind→tool mapping, refusal when unscoped. L2: `w1-mock-check.mjs` — dialog, confirm, rows gone. L3: real empty on a Trash folder the operator first fills with throwaway mail.

**Risk** — Irreversible by definition — hence the only dialog in the app.

### WP 7.4 — Restore reply/forward sends once upstream fixes the compose hang (effort: M)

**Goal** — When commonpost fixes the IMAP draft/send hang (upstream: commonpost/thunderbird-mcp#233), lift the sidecar refusal and restore proper threading for replies.

**Depends on** — the upstream fix shipping; WP 7.1 (Send UX exists); Tier 3 WP 3.6.

**Files** — `sidecar/src/index.js` (remove the refusal guard), `real-backend.ts` (revive the dormant `replyDraft`/`forwardDraft` — or route replies through `replyToMessage mode:"send"` for In-Reply-To/References correctness), `stores/compose.ts` (per-mode send paths), `AGENTS.md` (gotcha paragraph), `stage3-check.mjs`.

**Design** — Probe-then-adopt: keep the refusal until a live probe (a `replyToMessage mode:"draft"` call on a test message answering inside the window) proves the fix, then choose per flow — reply-send via `mode:"send"` (proper threading, now that the skipReview block is off per WP 3.6) versus `sendMail` with the client-side quote (no threading). Keep the client-side quote machinery as the fallback either way.

**Verification** — L3 only: live round-trips per mode; the hang-regression check lives in `docs/local/` ops notes until upstream confirms the fix.

**Risk** — Re-wedging TB compose is the failure mode; the probe gates it.

## Sequencing

1. **Shared plumbing**: WP 1.1 (warning in `SearchResult`), 1.3 (range builder + cache-key tripwire), 1.8 (count builder) — everything else builds on these.
2. **Search group**: 1.2, 1.4, 1.7 order-independent once 1.1/1.3 land; **1.6 after the constraint-3 fields change** (see its revision — not order-independent); 1.5 needs its live probe early.
3. **Reader group**: 2.2 → 2.3 (shared `getMessageHeaders`); 2.1, 2.4, 2.5, 2.6, 2.7 independent.
4. **Rail group**: 3.1 (with its sidecar commit), 3.2 (after the `savedSearches` probe), 3.3 (after 1.7).
5. **Organize group**: 4.1, 4.2, 4.3, 4.4; 4.5 after 1.8.
6. **Composer group**: 5.1 probe-first; 5.2, 5.3 independent.
7. **Settings group**: 6.1, 6.2 anytime (6.2 is trivial).
8. **Send & delete group** (WP 7.1–7.4): requires the Tier 3 gate flips (WP 3.6/3.7) deployed first. Inside the group: 7.2 → 7.1 → 7.3 → 7.4 (delete is the smallest safe step; send needs the skipReview flip; 7.4 waits for upstream commonpost/thunderbird-mcp#233).

Sidecar-touching work (WP 3.1 only) ships in one image-rebuild cycle: `docker compose pull talaria && docker compose up -d talaria`; SPA-only WPs ship as `npm run build` into `sidecar/public/`. After any Thunderbird container restart, recreate both sidecars (AGENTS.md).

## Verification plan

Three levels; the always-on net is CI on every push — vitest, the production build, **and the mock harnesses** inside the official Playwright image (no `playwright install` step — the bare install stalled twice on the runner; the pre-push hook was dropped in `ca4c0b7`):

1. **L1 — vitest (`spa/tests/`)**: every WP adds/extends a spec. Conventions (from the existing 8 specs): import from `../src/…`; pure-logic specs need no Pinia (`mime.spec.ts` style); store specs `setActivePinia(createPinia())` in `beforeEach` (`backend-seam.spec.ts` style); the "safety boundary" invariant must keep passing.
2. **L2 — mock harnesses (`spa/scripts/*-mock-check.mjs`)**: run in CI on every push and locally while iterating, `VITE_BACKEND=mock`, :5173 (:5174 for `stage2-mock-check.mjs`). Extend the nearest harness rather than spawning new ones; screenshots to `docs/local/screenshots/` (gitignored). `settings-check.mjs` is **not** in this set — it needs a production build + a reachable sidecar, so it sits with L3.
3. **L3 — real harnesses**: only where a live sidecar proves what mock cannot — wire shapes (1.5, 3.2, 5.1, 6.1), the 20 s folder refresh (3.1), one draft round-trip per composer WP (`stage3-check.mjs` writes drafts — read its header first).

Per change: `npx vue-tsc --noEmit` → `vite build` → L1 → touched L2 → touched L3 → deploy (AGENTS.md).

## Risks & mitigations

| Risk | WP | Mitigation |
| --- | --- | --- |
| Cache-key divergence after touching the default-view formula | 1.3 | Frozen-formula vitest tripwire; default view untouched; hour-floor every sent date |
| Undocumented wire shapes (groupBy rows, savedSearches, saveDraft attachments, getAccountAccess) | 1.5, 3.2, 5.1, 6.1 | Live `POST /api/tools/list` inputSchema + probe call before wiring; defensive mappers; old paths stay default |
| Full-corpus latency (body search, all-time, mark-all) | 1.1, 1.3, 4.5 | Debounce, honest hints, caps with stated stops |
| Folder refresh outlives the 20 s RPC timeout | 3.1 | Widen the sidecar timeout for refresh calls; per-folder pending state |
| CID splice eroding the consent-gate story | 2.1 | Split posture documented in code + harness asserting images render while remote blocked |
| Bulk writes (filters, mark-all) vs the dialog bar | 4.2, 4.5 | DESIGN.md decision recorded; explicit-verb buttons naming scope and count; reversible |
| Draft attachment update semantics | 5.1 | Probe first; re-send the attachment list on every save if updates drop it |
| Safety-boundary drift | all | `backend-seam.spec.ts` invariant — rewritten by WP 7.1 from absence to probe-honesty, in the same commit as the gate flip; L2 asserts affordances follow the probe |
| Sanitizer escape escalates once send is enabled (attacker-controlled bodies, same origin) | 7.1 | DOMPurify posture unchanged; WP 2.1's `cid:` split keeps the img gate narrow; consider `sendMail dryRun` pre-validation |
| Accidental mass deletion | 7.2, 7.3 | Delete = Trash-move + Undo marginalia (WP 4.4); permanence only behind the WP 7.3 dialog with fresh counts |

## Open questions

1. **Virtual folders as scope** (3.2): does `searchMessages` accept a virtual folder path in `folderPath`? Live probe decides scope-mode vs query-rerun mode.
2. **`saveDraft` attachment field names and draftId-update semantics** (5.1): confirm from the live inputSchema plus one real draft round-trip.
3. **Marginalia vs dialog for bulk consequences** (4.2, 4.5): plan recommends marginalia with explicit scope/count wording; confirm once real filter setups exist.
4. **Grouped-rows answer shape** (1.5): mapper written from a live capture; if group rows lack `folderPath`, group activation falls back to query-rerun.
5. **Tier 2 dependency**: deep-linking filtered searches (URL routing for WP 1.2–1.5 states) belongs to the Tier 2 plan — keep the arg builders pure/exported so it can serialize them.
6. **Tier 4 dependency**: the digest (1.9) and sync fan-out get cheaper once the Tier 4 change journal replaces the 60 s SSE poll; the ignored `pollMs`/`heartbeatMs`/`pollError` hello fields are that plan's entry point.
7. **`sendMail` field names + threading** (7.1): **RESOLVED at the Tier 3 flip (2026-11-25, live `tools/list` v0.26.1):** `to`/`subject`/`body` required, `to` one comma-joined string (saveDraft convention — mapping as-shipped was right); `isHtml` default false (sent always); attachments `{name, contentType?, base64}` (schema also takes `content` as an older alias, and file-path strings, which Talaria never sends); `dryRun` exists for a validation-only pass (unused). **Drift found and fixed: `skipReview` defaults FALSE — i.e. the send opens TB's compose window on the host — so direct send requires the flag explicitly (`skipReview: true`), honored only while the addon's Send-Safety block is off (the WP 3.6 flip); `real-backend.ts` now always sends it (`sendCallArgs`).** No In-Reply-To/References parameter exists — threading stays lost until WP 7.4/upstream. The `draftId`-vs-attachments interaction is moot for sends: `sendMail` takes no draftId — the pipeline saves the draft (with attachments), sends the composed fields, files the draft to Trash; the Sent copy's attachments are the addon's business.
8. **`emptyTrash`/`emptyJunk` wire shape** (7.3, resolved same probe): they take an **optional `accountId`** — NOT a folderPath, and an omitted accountId empties every accessible account's folder. Tier 1's `{ folderPath }` guess was wrong and dangerous; fixed via `emptyCallArgs(kind, accountId)` which refuses unless the folder's account resolves.
