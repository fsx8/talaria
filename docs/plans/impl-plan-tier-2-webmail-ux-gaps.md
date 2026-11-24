# Implementation plan — Tier 2: webmail UX gaps (client-side)

*Draft · 2026-11-24 · companion plans: `docs/plans/impl-plan-tier-1-unused-addon-capabilities.md`, `impl-plan-tier-3-posture-changes.md`, `impl-plan-tier-4-infra-and-live-events.md`*

## Scope

Pure client-side work in `spa/`: URL routing/deep links, register-list richness (chips, dividers, quick filter, context menu, DnD, shift-range), live-update UX (arrival banner, connection state), search ergonomics, composer a11y + draft safety, contacts/agenda upgrades, swipe, command palette, PWA badge, reading typography, optional i18n. One seam exception: WP 2.18 extends `MailBackend.searchContacts` (interface + real + mock, ~10 lines each).

Cross-references, NOT planned here: BroadcastChannel multi-tab SSE → Tier 4; push-notification deep links → Tier 4 (depends on WP 2.1); body search, tags, date filters, server-side `countOnly` → Tier 1.

## Current state

Verified in the tree (2026-11-24):

- **Routing**: only `/settings` is history-routed — `stores/ui.ts` (`ActiveView = "mail"|"contacts"|"agenda"|"settings"`, `initViewRouting()`, `openView()` pushState). No folder/message/search URLs; refresh loses selection. The sidecar SPA fallback already serves extension-less GETs (`sidecar/src/index.js` `serveStatic`, `app.get('/*')`; `/api/*`/`/push/*` excluded) — zero sidecar work.
- **List**: `MessageListPane.vue` virtualizes via `@tanstack/vue-virtual` (`estimateSize` 46/66 px by `settings.density`, `getItemKey` = message id, `scrollToIndex` watcher on `mail.selectedIndex`, `onScroll` → `loadMore()`). Rows: `MessageRow.vue` (`role="option"`, unread dot, hover `.row-actions` overlay, batch checkbox column). No chips, dividers, sort, context menu, DnD, or shift-range.
- **Write tier**: `stores/mail.ts` — `selectMode`/`checkedIds`/`checkedItems`, batch read/flag in the pane head, `MoveMenu.vue` (`MOVABLE_KINDS` excludes Trash/Junk/Drafts/Outbox), `moveTo()` with optimistic removal + `pendingMoves` (`MOVE_ECHO_MS` = 20 s) + rollback + two settle passes; `applyPatch()` optimistic with rollback; marginalia toasts via `stores/toast.ts`.
- **Reader/composer**: `ReaderPane.vue` (prev/next, W1 buttons, export/print, remote-image consent card, `.register-prose` body, From/To/Cc/Filed meta grid, `accountColor` avatar). `ComposerSheet.vue`: `role="dialog" aria-modal` Teleport, **no focus trap, no focus restore**; `onSheetKeydown` handles Escape (→ `attemptClose`) + Ctrl+Enter. `stores/compose.ts` autosaves every `AUTO_SAVE_MS` = 20 s (`scheduleAutoSave`, `flushOnBlur`); reply/forward drafts are composed client-side via `saveDraft` (the sidecar refuses the addon's `replyToMessage`/`forwardMessage` — wedge hazard, upstream [#233](https://github.com/commonpost/thunderbird-mcp/issues/233)). No Send button today — that changes with Tier 1 WP 7.x (owner decision 2026-11-24); Tier 2 adds no send/delete surfaces of its own.
- **Search**: TopBar desktop + phone inputs → `mail.setSearchText` (debounce 300 ms in `scheduleRefresh`); operators `from: to: cc: subject: participant:@domain` pass through. Saved searches are query-text bookmarks (`stores/searches.ts`, `SavedSearch { id, name, query, createdAt }`, key `talaria.searches`, cap 30) run by `SidebarPane.runSearch`. `settings.searchScope` drives `mail.typedScopeFolder`.
- **Contacts**: `ContactsView.vue` + `stores/contacts.ts` (paged `search(query, offset)`, detail cache); "Show mail" → `from:"<email>"`. The seam's `searchContacts` carries **no** `addressBookId`.
- **Agenda**: `stores/agenda.ts` — fixed `DAYS_AHEAD = 7`, 5-min TTL (`loadedAt`), ignores SSE; `AgendaView.vue` + docked `AgendaWidget.vue` (MAX_LINES 5) read the `days` getter.
- **Self-addresses**: `accounts.selfAddresses` (lowercased identity emails of visible accounts; used by `compose.openReply`).
- **SSE**: `real-backend.ts onMailEvent` — one `EventSource("/events")`; `hello` seeds the folio (`isHello`), `mail` → `mail.onMailEvent` → `scheduleRefresh(1_200)` + `refreshUnread`. **`onerror` is not handled** (browser auto-reconnect only). `BackendError.retryable` exists, used per-call only. TopBar folio flip badge (`lateEntryVisible`, 12 s, `md:`-only). No arrival banner, no connection indicator, no scroll preservation on the refresh swap. The mock backend emits the same events (two scheduled demo arrivals at 45 s/120 s).
- **PWA**: `sidecar/public/sw.js` (workbox precache) imports `push-sw.js` (push + notificationclick → focus or open "/"). No deep links, no `setAppBadge` anywhere.
- **Keyboard**: `App.vue onKeydown` — j/k, Enter/o, x, f, F, r, a, m, c, /, ?, Escape cascade, g-chord i/s/d/t; ctrl/meta keys return early. No archive key, no palette, no Home/End. `ShortcutsHelp.vue` documents.
- **Settings**: `stores/settings.ts` typed snapshot (`talaria.settings`), validated `load()`, legacy-theme migration precedent, `snapshot()`/`persist()` per setter, `apply()` paints `data-theme`/`data-density`.
- **Tokens** (`spa/src/style.css`): `--acct-0..5`, `.account-chip`, `.register-row`, `.register-prose` (15.5px/1.65, 68ch), `.agate`, `.unread-dot`, `.marginalia`, `.flip-step`/`.arrive-step` (≤120 ms `steps(2)`), `.touch-target`. `DESIGN.md`: red reserved, `aria-label` on every icon-only control, list = `listbox`, switcher = `tablist`.
- **Verification nets** (AGENTS.md): the vitest suite `spa/tests/` runs in CI (the pre-push hook was dropped in `ca4c0b7`; CI on every push runs `vue-tsc` + vitest + the harnesses). Mock harnesses `stage2-mock-check.mjs`, `w1-mock-check.mjs`, `stage3-mock-check.mjs`, `phase4-check.mjs MODE=mock` run **in CI on every push** (official Playwright image, no install step — bare `npx playwright install --with-deps` stalled twice on runners; dev server on :5173/:5174) and locally while iterating. `settings-check.mjs` needs a production build + a reachable sidecar — treat it as **REAL-mode**, not mock. Real harnesses (`real-check.mjs`, `w1-check.mjs`, …) run against the live sidecar. Test conventions: `tests/setup.ts` (localStorage.clear + matchMedia shim), store specs `setActivePinia(createPinia())` (`tests/searches.spec.ts`), component specs `@vue/test-utils mount` with `IconGlyph` stubbed (`tests/movemenu.spec.ts`).

## Constraints & invariants

- **Send/delete live in Tier 1 WP 7.x** — this tier adds no send/delete surfaces of its own; once those land, every affordance here (and every harness assertion about "no Send button") follows the capability probe, not a hard-coded absence.
- **Remote-image consent gate untouched** by every WP.
- **Seam discipline**: everything above `api/backend-interface.ts` talks to `MailBackend` only. WP 2.18 is the sole seam extension. Mock parity default: **no mock change** (exceptions stated per WP).
- **Registrar rules (DESIGN.md)**: rows are register entries; writes confirm as marginalia toasts, never dialogs unless irreversible-ish; red reserved (masthead/unread/error); motion ≤120 ms `steps(2)`; agate meta columns; `listbox`/`option`/`tablist` roles; honesty over polish.
- **Persistence patterns**: new localStorage follows the settings-store or searches-store pattern; new pure logic lives in `composables/` or stores where vitest imports it without mounting.
- **New source files carry the MPL-2.0 header comment**; docs carry none.
- **No new runtime deps** except vue-i18n (WP 2.24, optional). Routing is hand-rolled history wiring (boot-snapshot precedent: Pinia stays the sole state owner).
- **Addon gotchas hold**: never call `replyToMessage`/`forwardMessage`; `success:true` = accepted, not durable — read back before trusting (WP 2.17 relies on this).

## Work packages

Verification labels: **L1** = vitest unit test under `spa/tests/` (logic, in CI); **L2** = mock harness in CI (layout/flow); **L3** = real harness / `settings-check.mjs` (live sidecar).

### WP 2.1 — URL routing & deep links (effort: L) — ANCHOR

- **Goal**: folder/message/search/view state survives reload and walks browser history; Tier-4 push clicks can later target a message.
- **Depends on**: nothing; several WPs build on it.
- **Files**: new `spa/src/composables/links.ts`; `stores/ui.ts` (rewrite `initViewRouting`, extend `openView`); `stores/mail.ts` + `stores/accounts.ts` push points; `MessageListPane.vue` (`openRow`), `TopBar.vue`, `SidebarPane.vue`, `PhoneNav.vue`; `tests/links.spec.ts`.
- **Design**: no vue-router. Scheme: `/`, `/contacts`, `/agenda`, `/settings` (extend `openView`); `/f/<token>` folder scope; `/f/<token>/<message-id>`; `/search?q=<enc>`. Folder URIs are long IMAP URIs — encode as `token = folderToken(path)` (8-char base36 FNV-1a in `links.ts`), resolved via a `Map<token, path>` rebuilt from `accounts.foldersByAccount` on boot and after `loadFolders()`; a miss (rename/gone) falls back to All mail, no error. A hash collision (two paths, one token — 2⁴¹ space, negligible at realistic folder counts) resolves deterministically to the folder the map kept; the other stays reachable by browsing, not by URL. `history.state` carries `{ view?, folderPath?, messageId?, q? }` so `popstate` never re-parses tokens; `replaceState` on boot. Push points: `mail.select`, `accounts.selectScope`/`selectAccount`, search commit on the debounced `refresh()` (not per keystroke), `ui.openView`. Boot restore in `App.vue onMounted` after `accounts.applyBoot`: parse → apply (no push) → `setSearchText` + immediate `refresh()` when it differs → `mail.select(messageId)` if present; `refreshSeq` guards stale restores. PhoneNav: reader Back calls `history.back()` iff the entry was pushed by a message open (flagged in `history.state`), else `backToList()`; prev/next `replaceState` the new id.
- **Mock parity**: no.
- **Verification**: **L1** codec round-trips, collision fallback, boot parse of all four shapes (`tests/links.spec.ts`); **L2** `tier2-mock-check.mjs`: open row → `/f/…/<id>`, reload restores reader, back clears selection, `/search?q=from%3Aa` restores results; **L3** `real-check.mjs` smoke after deploy.
- **Risk**: old message ids may fail `getMessage` — the reader's honest error state covers it (document there).

### WP 2.2 — Account chips on rows (effort: S)

- **Goal**: provenance in the unified All-mail view.
- **Depends on**: none.
- **Files**: `MessageRow.vue` (prop plumbing via `MessageListPane.vue`).
- **Design**: `accounts.accountOfFolder(summary.folderPath)` → account → `colorIndex` → `var(--acct-N)` chip, same markup as the `SidebarPane.vue` account rows. Show only when cross-account (`accounts.scopeFolder === null && accounts.visibleAccounts.length > 1`); Drafts rows skip it. Placement: leading edge of line 1, `.account-chip flex-none`. Not color-only: `sr-only` text `Filed under <settings.accountLabel(account)>`. Compact density keeps the chip.
- **Mock parity**: no.
- **Verification**: **L2** `tier2-mock-check.mjs`: All-mail rows carry chips with distinct `--acct-N` backgrounds, scoped rows don't, `sr-only` present.
- **Risk**: visual noise — gated to the unified view. DESIGN.md flag: hue chips are contract (`.account-chip`).

### WP 2.3 — Date dividers (effort: M)

- **Goal**: Today / Yesterday / This week / Earlier sections, virtualizer-safe.
- **Depends on**: none (coordinates with 2.4's pipeline order).
- **Files**: new `spa/src/composables/registerRows.ts`; `MessageListPane.vue`; `tests/registerRows.spec.ts`.
- **Design**: pure `groupedRegisterRows(messages)` → `Array<DividerRow | MessageRow>` (`{ kind: "divider", key, label }` / `{ kind: "message", summary, index }`), bucketed by local date of `summary.date`. Virtualizer: `count = rows.length`; `getItemKey` returns `d:<key>` / `m:<id>` (message ids alone would break `measureElement` reuse); `estimateSize` 26 for dividers; the `scrollToIndex` watcher maps `mail.selectedIndex` → row index via `MessageRow.index`. Dividers render `role="presentation"` (group semantics aren't expressible under virtualization) as agate label + `border-base-300` ruling, no fill. `loadMore()` appends → computed regroups, keys stable. `checkAllVisible`/`checkedItems`/j-k keep walking `mail.messages` — dividers never enter selection.
- **Mock parity**: no (seed corpus spans today → earlier).
- **Verification**: **L1** bucket boundaries, key stability, index mapping (`tests/registerRows.spec.ts`); **L2** `tier2-mock-check.mjs`: "Today" above the newest row, scroll + `loadMore` stable, `scrollToIndex` right after `g i` + `j`.
- **Risk**: register rhythm — keep dividers agate-quiet. DESIGN.md flag.

### WP 2.4 — Quick filter of the loaded page (effort: M)

- **Goal**: type-to-narrow within the loaded page (sender/subject/preview substring) + has-attachment toggle, honestly labeled.
- **Depends on**: WP 2.3 (filter before grouping).
- **Files**: new `spa/src/composables/quickFilter.ts`; `MessageListPane.vue` head; `tests/quickFilter.spec.ts`.
- **Design**: local pane state, NOT the mail store (a view over the loaded page, never a server query). Pure `filterPage(rows, { text, withAttachments })`: case-insensitive substring over `parseAddress(author).name/email`, `subject`, `preview`; the toggle keeps only `hasAttachments === true` (unknowns drop out — the note says so). Pipeline: `messages → filterPage → groupedRegisterRows → virtualizer`. Head gains an `input-xs` (`aria-label="Filter the loaded entries"`, Escape clears) + an `aria-pressed` paperclip toggle; the tally becomes `N of M shown — filters the loaded page only` while active. SSE refreshes re-apply it (computed).
- **Mock parity**: no.
- **Verification**: **L1** hits across fields, unknown-attachment behavior (`tests/quickFilter.spec.ts`); **L2** `tier2-mock-check.mjs`: substring narrows, note appears, paperclip filters, clear restores.
- **Risk**: mistaken for server search — the persistent agate note mitigates.

### WP 2.5 — Row context menu (effort: M)

- **Goal**: right-click / long-press row: read/unread, flag, move, select, copy sender address, search `from:"sender"`.
- **Depends on**: none (shares `moveTargets` with 2.6).
- **Files**: new `RowContextMenu.vue`; new `spa/src/composables/moveTargets.ts` (extract `MOVABLE_KINDS` + the `groups` computed from `MoveMenu.vue`); `MessageRow.vue` (`@contextmenu` + long-press emit); `MessageListPane.vue` (host); `MoveMenu.vue` refactor onto `moveTargets` (behavior-preserving; `tests/movemenu.spec.ts` guards).
- **Design**: Teleport'd `role="menu"` at pointer (desktop) or row bottom-sheet (phone long-press, the 550 ms pattern from `SidebarPane.pressStart`). Items (`role="menuitem"`): read/flag via `mail.setRead`/`setFlagged`; Move… swaps panel content to a compact list from `moveTargets(accounts, settings)` → `mail.moveTo([ref], folder)` (same gates as `MoveMenu.pick`); Select → ensure `selectMode` + `toggleChecked`; Copy → `navigator.clipboard.writeText(parseAddress(author).email)` + toast; Search sender → `mail.setSearchText('from:"<email>"')`. Mutating items gated by `mail.actionsVisible` (read-only mode degrades to copy/search). Delete joins the mutating items once Tier 1 WP 7.2 is live — the menu reads the capability probe like every other write affordance. Keyboard: Shift+F10/Menu key opens on the focused row; Arrow/Enter/Escape navigation, focus restore to the row.
- **Mock parity**: no.
- **Verification**: **L1** items per `actionsVisible`, Escape + focus restore (extend the `tests/movemenu.spec.ts` pattern); **L2** `w1-mock-check.mjs`: context-menu move files the row (echo suppression holds), phone long-press opens the sheet, `from:"…"` lands in search.
- **Risk**: hover overlay vs menu — the menu takes precedence while open.

### WP 2.6 — Drag-and-drop to folders (effort: M)

- **Goal**: file rows (single or checked batch) onto rail folder rows.
- **Depends on**: WP 2.5 (`moveTargets`); 2.1 (drop updates the URL via `selectScope`'s push point).
- **Files**: `MessageRow.vue` (`draggable`), `MessageListPane.vue` (payload), `SidebarPane.vue` (drop targets), `moveTargets.ts`.
- **Design**: HTML5 DnD, desktop only. `dragstart` payload `{ ids, folderPaths }` as `application/x-talaria-rows` + `text/plain` fallback; in `selectMode` with a checked dragged row the payload is `mail.checkedItems`. Folder buttons: `dragover` → `preventDefault` + a `.drop-target` ring (2px `border-primary`, `arrive-step` — no pulse/scale per the motion rule); `drop` → resolve via `accounts.folderByPath`, filter to `MOVABLE_KINDS`, execute `mail.moveTo(items, folder)` — optimistic removal, `pendingMoves` suppression, rollback, settle passes inherited. Delete-ish/current targets never highlight. Touch: no emulation — long-press context menu (2.5) and the Move menu remain. `dragend` clears highlights.
- **Mock parity**: no.
- **Verification**: **L2** `tier2-mock-check.mjs` (desktop viewport): `dragAndDrop` row → toast `Filed entry under …` + row gone; batch drag of 2 shift-checked rows; phone-viewport run asserts no `draggable` scroll interference.
- **Risk**: Playwright DnD flakiness — assert on toast + row count, not pixels.

### WP 2.7 — Shift-click range selection (effort: S)

- **Goal**: Shift-click on a checkbox checks the anchor→clicked range.
- **Depends on**: none.
- **Files**: `stores/mail.ts` (`selectAnchorId` + `checkRange`), `MessageListPane.vue` (forward `shiftKey` from the checkbox event), `tests/rangeSelect.spec.ts`.
- **Design**: pure `rangeIds(messages, anchorId, targetId)` (inclusive index window); store action `checkRange(targetId)` unions the range into `checkedIds`. Every plain `toggleChecked` sets the anchor (`selectAnchorId`), cleared by `exitSelectMode`; Shift-clicks never move the anchor (continuation semantics). `MessageRow`'s checkbox change path forwards `event.shiftKey`. Ranges walk `mail.messages` order — correct across 2.3 dividers (never in `messages`).
- **Mock parity**: no.
- **Verification**: **L1** anchor set/cleared, union, anchor survives shift-clicks (`tests/rangeSelect.spec.ts`); **L2** covered by 2.6's batch-drag step.
- **Risk**: none — write tier untouched.

### WP 2.8 — Select all from this sender (effort: S)

- **Goal**: check every loaded row from a sender.
- **Depends on**: WP 2.5 (entry point); the beyond-page story is Tier 1's `countOnly` WP — cross-referenced, not duplicated.
- **Files**: `RowContextMenu.vue`; `stores/mail.ts` (`checkAllFrom(email)`).
- **Design**: filter `mail.messages` by `parseAddress(m.author).email.toLowerCase() === email`, ensure `selectMode`, union into `checkedIds`. Menu label stays honest: "Select all from this sender (on this page)"; escalation for `totalMatches > messages.length` remains the existing "Load more … of N" affordance.
- **Mock parity**: no.
- **Verification**: **L1** union with an existing selection, pins `selectMode`; **L2** `w1-mock-check.mjs`: menu on a 2-row sender → both checked, batch bar reads 2.
- **Risk**: none.

### WP 2.9 — "To me" / "Cc me" badge (effort: S)

- **Goal**: mark entries addressed to the user's own addresses.
- **Depends on**: none.
- **Files**: pure helper in `spa/src/composables/format.ts` or an `accounts` getter; `MessageRow.vue`; `ReaderPane.vue`; `tests/selfMatch.spec.ts`.
- **Design**: `selfRecipientKind(recipients, ccList, selfAddresses): "to" | "cc" | null` — `split(/[,;]+/)` + `parseAddress`, lowercased (same shape as `compose.openReply`'s `recipientsOf`). Row: quiet `badge badge-ghost badge-sm agate` "To me"/"Cc me" after the sender name (skip Drafts rows); reader: same badge beside the To/Cc meta row. No color coding — the label carries the meaning (red reserved).
- **Mock parity**: no (seed includes self-addressed messages).
- **Verification**: **L1** to/cc/none, case, display-name forms (`tests/selfMatch.spec.ts`); **L2** `tier2-mock-check.mjs`: badge on a seeded row + in the reader meta grid.
- **Risk**: none.

### WP 2.10 — Archive quick action (effort: S)

- **Goal**: `e` key / button files the open record into the account's Archive; honest toast when none exists.
- **Depends on**: none.
- **Files**: `App.vue` (key), `ReaderPane.vue` (toolbar button), `RowContextMenu.vue` (item), `IconGlyph.vue` (new `"archive"` entry in `IconName` — none exists today), `ShortcutsHelp.vue`, `stores/accounts.ts` (`archiveOf(folderPath)`, mirroring `trashOfFolderPath`).
- **Design**: `archiveOf` finds `kind === "archive"` among the owning account's folders. Action (only when `mail.actionsVisible`): resolved → `mail.moveTo([ref], archive)`; not resolved → `toast.err("No Archive folder in this account — file it in Thunderbird.")`. `e` joins the mail-view single-key block in `onKeydown`; applies to the open record, or to `checkedItems` when select-mode has a non-empty selection (consistent with `m`). `ShortcutsHelp` Register group gains `{ keys: ["E"], label: "Archive the record" }`. Reuses `moveTo` wholesale.
- **Mock parity**: no (mock seed folders include `kind: "archive"`).
- **Verification**: **L1** `archiveOf` per account, null when absent; **L2** `w1-mock-check.mjs`: `e` on an open record → row leaves + toast, a fixture account without archive → error toast; **L3** `w1-check.mjs` (real archive resolution).
- **Risk**: none — the move path is proven.

### WP 2.11 — "N new" in-list arrival banner (effort: M)

- **Goal**: SSE arrivals stop silently clobbering the list; the register announces new entries and lets the user pull them in.
- **Depends on**: none (safer after 2.3's stable keys).
- **Files**: `stores/mail.ts` (arrival diff + scroll-safe refresh), `MessageListPane.vue` (banner + restore), optional `api/mock-backend.ts` test hook.
- **Design**: in `refresh()`, before assigning `messages`, diff the new page against the previous ids (after `filterMoveEchoes` — a moved row's new id is not an arrival); absent-before + `read === false` ids accumulate in `pendingNewIds` (dedup). The pane renders a pinned quiet strip while non-empty (agate, `flip-step`, `role="status"`): "N new entries — Show" → clears the flag and `scrollToIndex(0)` (the list is already refreshed; pressing `j` from the top or scrolling back to the top clears it too). Scroll preservation: record `scrollRef.scrollTop` before the swap, restore on `nextTick` when the user is > 1 viewport from top and has a selection; at top, arrivals render immediately (no banner). No auto-insert — the register is consulted, it doesn't move (DESIGN.md). The `md:`-only TopBar flip badge stays; this banner is the phone-visible surface.
- **Mock parity**: optional hook — the mock's arrivals fire at fixed 45 s/120 s timers; export `__talariaMockArrive()` from `mock-backend.ts` (a real exported trigger, not a `window` shim — the arrival timers live inside `onMailEvent`), surfaced in `api/index.ts` only when `backendKind() === "mock"`, for deterministic harness runs. Seam + real backend untouched.
- **Verification**: **L1** pure `diffArrivals(before, after)`: new unread counted, hello ignored, dedup; **L2** `tier2-mock-check.mjs` (using the hook): arrival while scrolled → banner + preserved scroll, Show clears; arrival at top → rows appear, no banner; **L3** `real-check.mjs`: banner absent in the happy path.
- **Risk**: diff ordering — run it after echo filtering.

### WP 2.12 — Connection-lost banner (effort: M)

- **Goal**: say so when live updates are down; one Retry-all.
- **Depends on**: none.
- **Files**: `api/real-backend.ts` (`onMailEvent` wiring), `api/backend-interface.ts` (optional method), new `stores/connection.ts`, new `ConnectionBanner.vue` in `App.vue`.
- **Design**: extend the seam with optional `onConnectionChange?(cb: (up: boolean) => void): () => void` (same optional-method pattern as `push`); real-backend fires `false` on `source.onerror`, `true` on `source.onopen` (reconnect hello clears). Mock returns a no-op. **Refcount rule:** the mail listeners and connection listeners share one `EventSource` with a joint close condition — the source closes only when *both* registries are empty (today's close checks mail listeners only, real-backend.ts:986–992); spec it so the second registry can neither leak the stream nor close it under live subscribers. `stores/connection.ts`: `live: boolean | null` (null = unknown/mock) + `failedCalls` — incremented when `mail.refresh()` catches a `BackendError` with `retryable === true`, decayed on success. Banner (shown when `live === false || failedCalls >= 2`): thin strip below TopBar, `status-error` dot (this IS an error) + agate "Live updates lost — retrying" + `Retry all` (`mail.refresh()` + `accounts.refreshUnread()` + health check). `role="status"`, `aria-live="polite"`; ground stays `base-200/300` — red stays in the dot, never a red ribbon. The browser owns reconnects (unchanged).
- **Mock parity**: seam addition only; mock implements the no-op (2 lines, required by the optional-seam pattern).
- **Verification**: **L1** store transitions (down → up clears, retryable failures accumulate/decay, fake backend); **L3** `real-check.mjs` extension: banner absent in the happy path (the down-path stays in L1).
- **Risk**: reconnect storms — banner is stateless w.r.t. reconnect timing.

### WP 2.13 — Search operator cheat-sheet popover (effort: S)

- **Goal**: discoverable operator help beside the search field.
- **Depends on**: none.
- **Files**: `TopBar.vue` (desktop + phone rows), inline or new `SearchOperatorHelp.vue`.
- **Design**: `dropdown dropdown-end` next to `SaveSearchControl` in both rows: trigger is an icon button (`aria-label="Search operators"`); panel is a static definition list: `from:`, `to:`, `cc:`, `subject:`, `participant:@domain`, free-text AND-match, `"quoted phrases"`, plus an agate line about Settings → Search scope. No store. Escape closes via the `MoveMenu.vue` dropdown pattern (`@keydown` + `close()`), focus returns to the trigger.
- **Mock parity**: no.
- **Verification**: **L2** `tier2-mock-check.mjs`: open, five operators listed, Escape closes, focus restored.
- **Risk**: none.

### WP 2.14 — Search box suggestions (effort: M)

- **Goal**: suggest recent queries, saved searches, and contacts for `from:`/`to:` prefixes.
- **Depends on**: WP 2.13 (same row; ship 2.13 first).
- **Files**: `stores/searches.ts` (recent ring), `TopBar.vue` (combobox behavior on both inputs), `tests/recentSearches.spec.ts`.
- **Design**: recent ring `recentQueries: string[]`, key `talaria.search-recents`, validated load, max 8, dedup move-to-front; `recordRecent(query)` called from `refresh()` when `searchText` is non-empty (debounce ghosts never persist). Suggestions in order: (1) saved searches matching the prefix (`searches.sorted`), (2) recents, (3) contact completions when text matches `/^(from|to|cc):/i` — the `RecipientField` pattern verbatim: 300 ms debounce + seq guard + `searchContacts(rest, 0)`, inserted as `from:"<email>"`. A11y: combobox — `role="listbox"` panel, `role="option"` rows, `aria-expanded`, Arrow/Enter/Escape like `RecipientField`'s `suggestIndex` block. Picking replaces the text and runs the search.
- **Mock parity**: no.
- **Verification**: **L1** ring persistence, dedup, cap (`tests/recentSearches.spec.ts`); **L2** `tier2-mock-check.mjs`: `from:ze` → contact suggestions, pick runs; saved-search name completes; recents survive reload.
- **Risk**: extra fetches while typing — seq guard + debounce bound it to ≤1 per 300 ms (RecipientField precedent).

### WP 2.15 — Saved searches carry filters + scope (effort: M)

- **Goal**: a saved search restores toggles and folder scope, not just the query.
- **Depends on**: none.
- **Files**: `stores/searches.ts`, `SidebarPane.vue` (`runSearch` + suffix chip), `SaveSearchControl.vue` (capture), extend `tests/searches.spec.ts`.
- **Design**: extend `SavedSearch` with optional `unreadOnly?`, `flaggedOnly?`, `scopeFolder?: string | null` (absent = not captured — old entries stay valid, which IS the migration; **`isValidSnapshot` needs an explicit edit — today it rebuilds a 4-field literal (`{id, name, query, createdAt}`, searches.ts:28–43) and silently strips unknown fields**; write-back then normalizes; document the shape in the interface comment, settings-store style). `SaveSearchControl.add` captures `mail.unreadOnly`/`mail.flaggedOnly`/`accounts.scopeFolder`. `runSearch`: text → `setSearchText`; toggles → set the fields (only when captured) then `refresh()`; scope → set `accounts.scopeFolder` when `accounts.folderByPath` still resolves, else All mail silently (agate tooltip notes the degradation). Rail entry gains an agate suffix (`· folder name` / `· unread`).
- **Mock parity**: no.
- **Verification**: **L1** old snapshot loads with fields defaulted; round-trip; `add` captures toggles (extend `tests/searches.spec.ts`); **L2** `stage2-mock-check.mjs`: save with Unread + folder scope → run from the rail → filter lit, scope chip shown, results scoped.
- **Risk**: running a bookmark overrides the current rail scope — that is what "run" means; the rail highlights the new scope.

### WP 2.16 — Composer focus trap + restore (effort: S)

- **Goal**: the composer cycles focus internally; closing restores the trigger.
- **Depends on**: none.
- **Files**: `ComposerSheet.vue`; optional `spa/src/composables/focusTrap.ts`; same pattern applied to `ShortcutsHelp.vue`.
- **Design**: on the existing `compose.open` watch: store `document.activeElement` as `restoreTarget`; focus the From select for `new`/`draft`, keep editor-end focus for reply/forward. Trap in `onSheetKeydown`: Tab/Shift+Tab cycle a `querySelectorAll` of focusables in the sheet (buttons, inputs, select, `[tabindex]`, contenteditable — Tiptap included). When `compose.confirm` appears, focus its primary action; Escape already routes through `onSheetKeydown`. On `open → false`: `restoreTarget?.focus()` (guard connected).
- **Mock parity**: no.
- **Verification**: **L2** `stage3-mock-check.mjs`: Tab cycles inside the sheet (never reaches the register), Escape closes → focus back on the Compose button, confirm dialog takes focus.
- **Risk**: none beyond query maintenance. DESIGN.md a11y-floor fix.

### WP 2.17 — Draft-conflict notice (effort: M)

- **Goal**: autosave never silently overwrites a draft that changed server-side since it was opened.
- **Depends on**: none (reuses the `confirm` machinery).
- **Files**: `stores/compose.ts`, `ComposerSheet.vue` (confirm copy), extend `tests/compose.spec.ts`.
- **Design**: the addon is stateless — accepted ≠ durable, and Thunderbird can edit the same draft. Track `serverSnapshot = { subject, body }` set by `openDraft` and after each successful `performSave`. At **autosave only** (`manual === false`, `mode === "draft"`, `draftId` present): refetch `getMessage(draftId, draftFolderPath)` first; if subject/body differ from `serverSnapshot`, raise `confirm = "conflict"` (new kind beside "close"/"discard") with honest copy — "Overwrite with your version / Keep the Thunderbird version (closes)". Overwrite → run the pending save + refresh the snapshot; Keep → reload the server copy into the fields, drop `dirty`. Manual saves skip the probe (explicit intent). Skip when `saving`, when `saveError` is set, or when opened < 5 s ago. Cost: one `getMessage` per autosave of an existing draft.
- **Mock parity**: no (the harness mutates the mock's stored draft via mock internals before the autosave fires — no seam change).
- **Verification**: **L1** snapshot set on open/save; changed refetch raises `conflict` and blocks the write; both paths reset (extend `tests/compose.spec.ts`); **L2** `stage3-mock-check.mjs`: open a draft, mutate it in the mock store, force autosave → notice, no second draft version.
- **Risk**: probe ordering — strictly before the write, behind `inflightSave` serialization.

### WP 2.18 — Contacts upgrades (effort: M)

- **Goal**: compose-to, vCard export, address-book chips, A–Z jump, domain search.
- **Depends on**: none; the chips touch the seam.
- **Files**: `stores/compose.ts` (`openTo`), `ContactsView.vue`, `stores/contacts.ts`, new `spa/src/composables/vcard.ts`, `api/backend-interface.ts` + `real-backend.ts` + `mock-backend.ts` (address-book param only), `tests/vcard.spec.ts`.
- **Design**: *Compose to* — `openTo(recipient)` pre-fills `to` on an `openNew()` path; button only when `compose.entryVisible`; the sheet has no Send button at this WP's time of writing (Tier 1 WP 7.1 later makes it probe-gated, not absent). *vCard* — pure `vcardOf(detail: ContactDetail)` (VERSION:4.0, FN/N/ORG/EMAIL/TEL/ADR/NOTE/BDAY, 75-octet folding), Blob download like `ReaderPane.exportEml`. *Address-book chips* — `searchContacts(query, offset?, addressBookId?)`: real-backend adds the tool arg when present (the generic `/api/tools/call` proxy passes it through — no sidecar change), mock filters by `c.book`; ContactsView renders an `aria-pressed` chip row (`All` + per `contacts.books`) and `contacts.search` threads the id. *A–Z jump* — client-side filter of the loaded page by `displayName` initial + honest note to type for everything. *Domain shortcut* — card button → `mail.setSearchText('participant:@' + domain)`.
- **Mock parity**: **yes** — the one Tier-2 seam extension (~10 lines in each of interface/real/mock).
- **Verification**: **L1** `vcard` folding/escaping/empty fields; contacts store threads the arg (`tests/vcard.spec.ts`); **L2** `phase4-check.mjs MODE=mock`: chip filters the list, Compose-to opens the sheet prefilled with no Send (existing assertion path), vCard downloads (same capture as the .eml assertion); **L3** `real-check.mjs` confirms the addon accepts `addressBookId`.
- **Risk**: the addon's exact arg name must match its tool contract — verify against the addon README before wiring.

### WP 2.19 — Agenda navigation (effort: M)

- **Goal**: page the agenda by week instead of a fixed next-7-days.
- **Depends on**: none.
- **Files**: `stores/agenda.ts`, `AgendaView.vue`, `AgendaWidget.vue` (label only), `tests/agendaRange.spec.ts`.
- **Design**: state gains `weekOffset: number` (0 = current week, anchor = today's local week start via `Intl` default). `load()` computes `start = weekStart + weekOffset*7d`, `end = start + 7d` (replaces the fixed `DAYS_AHEAD` window); `days` buckets the offset window (today marker only at offset 0). `goPrevWeek/goNextWeek/goToday` adjust then `load(true)` — the 5-min TTL must not swallow a range change. Cap at +8 weeks (honest disable + agate note) to keep `listEvents` cheap. `AgendaView` head gains Prev/Today/Next with `aria-label`s. Freshness: `AgendaView` watches `mail.lastMailEventAt` — when it advances past `loadedAt`, `load(true)` (heuristic; SSE carries mail, not calendar changes — nothing in the UI claims otherwise). Month view: explicitly out of scope.
- **Mock parity**: no (mock `listEvents` serves any range).
- **Verification**: **L1** window math across week boundaries, TTL bypass, cap (`tests/agendaRange.spec.ts`); **L2** `tier2-mock-check.mjs`: paging works, Today resets, seeded events under the right day labels.
- **Risk**: far ranges cost more — the cap + existing `maxResults: 100` bound it.

### WP 2.20 — Phone swipe gestures on rows (effort: M)

- **Goal**: swipe right = toggle read, swipe left = archive (WP 2.10).
- **Depends on**: WP 2.10 (archive must exist); coexists with the hover overlay (desktop) and the virtualizer.
- **Files**: `MessageRow.vue` (touch handlers), optional `spa/src/composables/swipe.ts` (pure classifier), `tests/swipe.spec.ts`.
- **Design**: handlers on the inner `.register-row` — never on the virtualizer wrapper (it owns `translateY(item.start)`). Active only when `ui.isPhone && !mail.selectMode && mail.actionsVisible`. Classifier (pure): after 8 px, engage only when `|dx| > 1.2*|dy|`; expose `{ phase, dx }`. Tracking translates the row content to ±48 px with a reveal hint (mail/archive glyph + `color-mix` neutral tint — no red); release past 96 px commits (`setRead` / `archiveOf`-move with 2.10's fallback toast), else snap back ≤120 ms (`flip-step`). `touch-action: pan-y`; passive listeners until committed; long-press (2.5) wins when movement stays under 8 px.
- **Mock parity**: no.
- **Verification**: **L1** classifier: vertical wins, thresholds, phases (`tests/swipe.spec.ts`); **L2** `tier2-mock-check.mjs` (`hasTouch` context): right swipe flips read, left swipe archives with toast, vertical swipe scrolls without action. Assert state, not pixels.
- **Risk**: coarse touch emulation — state-based assertions.

### WP 2.21 — Command palette (Ctrl+K) (effort: L)

- **Goal**: keyboard-first jump: folders, accounts, saved searches, contacts, actions.
- **Depends on**: none in code; benefits from 2.15's labeled entries.
- **Files**: new `CommandPalette.vue`, new `spa/src/composables/fuzzyMatch.ts`, `App.vue` (handler + mount), `tests/fuzzyMatch.spec.ts`.
- **Design**: `App.vue onKeydown` returns early on ctrl/meta today — add an explicit Ctrl/Cmd+K branch **before** that guard, toggling `ui.paletteOpen` (new ui state, stacking rules of `shortcutsOpen`; Escape cascade gains it). Sources: actions (`compose.openNew`, `ui.openView` ×3, `mail.toggleUnreadFilter`, `ui.openShortcuts` — send and delete actions join once Tier 1 WP 7.x lands); folders — flatten `accounts.foldersByAccount` (real places) + All mail; accounts (`settings.accountLabel`); saved searches (`searches.sorted`); contacts async — query ≥ 2 chars → 300 ms debounced `searchContacts` under a "Contacts" section (RecipientField pattern). Pure subsequence scorer `fuzzyScore(query, label)` with contiguity/prefix bonuses, no dependency; 12 results, agate section headers. Overlay: Teleport, `role="dialog"` + `aria-modal`, input + `role="listbox"` with `aria-activedescendant`; Arrow/Enter/Escape, focus restore (2.16 pattern). Execution reuses the rail's actions (`selectScope`/`selectAccount`/`runSearch`) so URL push points fire once (2.1). Sources respect `entryVisible`/`actionsVisible` (hide, not disable, like TopBar). Complements the g-chords; `ShortcutsHelp` gains one row.
- **Mock parity**: no.
- **Verification**: **L1** `fuzzyScore`: prefix, contiguity, ties, unicode (`tests/fuzzyMatch.spec.ts`); **L2** `tier2-mock-check.mjs`: Ctrl+K opens, "inv" ranks inbox + saved search, Enter on a folder scopes the register, Escape restores focus.
- **Risk**: no second write path — everything routes through existing store actions.

### WP 2.22 — PWA unread badge (effort: S)

- **Goal**: `navigator.setAppBadge/clearAppBadge` track the folio; a Settings opt-out.
- **Depends on**: none.
- **Files**: new `spa/src/composables/useAppBadge.ts`, `App.vue` (one call), `stores/settings.ts` (`showAppBadge`), `SettingsView.vue`, `tests/appBadge.spec.ts` (store only).
- **Design**: `showAppBadge: boolean` (default true) via the full settings-store pattern (DEFAULTS, validated `load()`, `snapshot()`, setter, SettingsView toggle). Composable: feature-detect `"setAppBadge" in navigator`; watch `accounts.registerUnread` (the folio source TopBar already uses) → `setAppBadge(n)` when `n > 0 && showAppBadge`, else `clearAppBadge()`; try/catch (Safari). Refresh on `visibilitychange` → visible (Chrome clears on engage). The push SW's notification badge (`push-sw.js`) is Tier 4.
- **Mock parity**: no.
- **Verification**: **L1** round-trip, opt-out flag (`tests/appBadge.spec.ts`); **L2** `tier2-mock-check.mjs`: toggle persists across reload (the API call itself is stub-checked at harness level — not callable headless).
- **Risk**: none — cosmetic, opt-out, feature-detected.

### WP 2.23 — Body text-size preference (effort: S)

- **Goal**: reader typography scales; the register doesn't.
- **Depends on**: none.
- **Files**: `stores/settings.ts` (`readerTextScale`), `SettingsView.vue`, `spa/src/style.css`, `tests/readerScale.spec.ts` (store only).
- **Design**: `readerTextScale: "s" | "m" | "l"` (default "m"), settings-store pattern. `settings.apply()` also sets `--register-prose-size` (14.5/15.5/17 px; `m` leaves the token default) on `documentElement`. `style.css`: `.register-prose { font-size: var(--register-prose-size, 15.5px); }` — line-height ratio and the 68ch measure stay; update the DESIGN.md `.register-prose` line when landing. Affects only `.register-prose` (reader + composer body), never `.agate` or rows.
- **Mock parity**: no.
- **Verification**: **L1** round-trip, invalid → "m" (`tests/readerScale.spec.ts`); **L2** `tier2-mock-check.mjs`: pick L → reader body computed ≥ 17 px, row metrics unchanged.
- **Risk**: none.

### WP 2.24 — i18n layer (effort: L · optional, low priority)

- **Goal**: extract UI strings for translation.
- **Depends on**: everything else string-stable — do last, or never.
- **Files**: all components/stores with user-facing literals; new `spa/src/i18n/`; `spa/package.json` (vue-i18n — the only Tier-2 runtime dependency).
- **Design**: single `en` catalog extracted from template literals and toast strings. Explicitly optional/low priority: near-zero ROI for a single-maintainer English-UI tool. **Harness impact**: mock harnesses and vitest specs assert English strings today — extraction breaks text-based selectors unless the locale stays `en` (default strings identical) or selectors migrate to `data-testid` first. Scope view-by-view behind the catalog.
- **Mock parity**: n/a.
- **Verification**: if pursued: **L1** full vitest suite + key-completeness spec; **L2** all mock harnesses (string drift is the failure mode).
- **Risk**: silent key rot — mitigated by the completeness spec.

## Sequencing

1. **Foundations**: WP 2.1 (anchor), then 2.16, 2.12, 2.22, 2.23.
2. **Register surface**: 2.3 → 2.4; 2.2, 2.7, 2.9 anywhere in the wave.
3. **Actions**: 2.10 → 2.5 → 2.6 → 2.8; 2.20 after 2.5 + 2.10.
4. **Arrivals**: 2.11 (after 2.3's stable keys if convenient).
5. **Search**: 2.13 → 2.14 → 2.15.
6. **Views**: 2.17, 2.18 (seam change — schedule early in its own wave, keep the build green), 2.19, 2.21 (last major; absorbs final actions).
7. **Optional**: 2.24 last, or dropped.

Merging mid-flight is acceptable (2.8 into 2.5 is natural) if the verification list stays complete.

## Verification plan

Three levels, fastest first (per AGENTS.md):

1. **L1 — vitest, `spa/tests/`, always on**: in CI (the pre-push hook was dropped in `ca4c0b7`; CI runs `vue-tsc` + vitest + harnesses on every push). New specs: `links`, `registerRows`, `quickFilter`, `rangeSelect`, `selfMatch`, connection store, `recentSearches`, `searches` (2.15), `compose` (2.17), `vcard` + contacts store (2.18), `agendaRange`, `swipe`, `fuzzyMatch`, `appBadge`, `readerScale`. Conventions: `tests/setup.ts` hygiene, `setActivePinia(createPinia())` for store specs, `@vue/test-utils mount` + `IconGlyph` stub for component specs.
2. **L2 — mock harnesses, run in CI on every push** (official Playwright image, no install step; dev server :5173/:5174): `stage2-mock-check.mjs` (2.15), `w1-mock-check.mjs` (2.5, 2.8, 2.10), `stage3-mock-check.mjs` (2.16, 2.17), `phase4-check.mjs MODE=mock` (2.18), plus one new `tier2-mock-check.mjs` holding the register/live/search/view blocks (2.1–2.4, 2.6, 2.7, 2.9, 2.11–2.14, 2.19–2.23) so each script stays runnable in one sitting. Screenshots → `docs/local/screenshots/` (gitignored; mock data only).
3. **L3 — real harnesses / settings-check (production build + reachable sidecar)**: `real-check.mjs` smoke for 2.1 (deep-link restore against real folder URIs), 2.11/2.12 (happy-path banner absence; the down-path stays in L1), 2.18 (addon accepts `addressBookId`); `w1-check.mjs` for 2.10 (real archive resolution). `settings-check.mjs` is REAL-mode — it is not a mock-level net; nothing in this plan depends on it. Nothing adds real-mailbox writes beyond what those harnesses already do.

## Risks & mitigations

- **Deep links rot** (2.1): old message ids fail `getMessage`; folder tokens miss after renames — both degrade honestly (reader error / All-mail fallback), never a crash.
- **Virtualizer regressions** (2.3, 2.4, 2.11): stable `getItemKey`, `scrollToIndex` via the row-index map; harness asserts scroll + selection after `loadMore`.
- **Gesture/menu conflicts on touch** (2.5, 2.20): one classifier owns the gesture (vertical scroll wins → long-press → swipe); passive listeners until commitment.
- **Draft data loss** (2.17): probe strictly before the write, behind `inflightSave` serialization; worst case one redundant `getMessage`.
- **Seam drift** (2.18): additive optional param; interface + both backends in one commit; `tests/backend-seam.spec.ts` pins the signature.
- **Harness string coupling** (2.24, copy changes): text-based assertions break — prefer `aria-label`/`data-testid` hooks in new harness code.
- **Palette scope creep** (2.21): capped sources (12 results, debounced contacts); actions reuse store actions — no second write path.

## Open questions

- **2.1**: should `/search` carry the unread/flag toggles in the URL, or stay query-text-only until 2.15? Leaning: out of the URL.
- **2.11**: want a Settings toggle for auto-inserting arrivals at top (plan: never auto-insert)? Revisit with usage.
- **2.12**: Retry-all in the banner (plan) vs the rail footer health check — plan keeps both (banner retries, rail check stays).
- **2.18**: resolved — the addon arg is `addressBookId` (live `tools/list`); the L3 step remains as the post-wire assertion.
- **2.19**: week start — locale default via `Intl` (plan) or fixed Monday?
- **2.24**: pursue at all? Recommendation: defer until a second locale has a real owner.
