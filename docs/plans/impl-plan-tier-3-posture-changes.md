# Implementation plan — Tier 3: posture changes (gated capabilities)

*Draft · 2026-11-24 · DRAFT STATUS: requires a product decision before any WP starts · companion plans: `docs/plans/impl-plan-tier-1-unused-addon-capabilities.md`, `impl-plan-tier-2-webmail-ux-gaps.md`, `impl-plan-tier-4-infra-and-live-events.md`*

## Scope

Five candidate work packages that each require deliberately flipping the
server-side tool gate (the Thunderbird profile `user.js`
`extensions.commonpost-mcp.disabledTools` list) or touching the addon's own
safety machinery:

| WP | Candidate | Gate change | Recommendation |
| --- | --- | --- | --- |
| 3.1 | Task completion | `updateTask` only (field-level mutation) | likely yes |
| 3.2 | Contact create/edit | `createContact`, `updateContact` | later, small |
| 3.3 | Event & task create/edit | `createEvent`, `updateEvent`, `createTask`, `updateTask` | later; 3.1 first |
| 3.4 | Filter management writes | `createFilter`, `updateFilter`, `deleteFilter`, `reorderFilters` | no for now |
| 3.5 | `displayMessage` ("Open in Thunderbird") | `displayMessage` | yes, cheap |
| 3.6 | **Send mail** (`sendMail`) | `sendMail` + disable the Send-Safety "Block `skipReview`" (mail) setting | **decided: do** (2026-11-24) |
| 3.7 | **Delete mail** (`deleteMessages`, `emptyTrash`, `emptyJunk`) | those three tools | **decided: do, staged** (2026-11-24) |

This is a **decision document with implementation sketches**. **Owner decision, 2026-11-24:** sending and deleting email are approved features (WP 3.6/3.7, implemented as Tier 1 WP 7.x) — their gates flip as ordinary feature work. The remaining WPs stay decision-gated. Nothing here weakens the capability-probe discipline (`AGENTS.md`, `DESIGN.md`, asserted by `spa/tests/backend-seam.spec.ts` — whose invariant Tier 1 WP 7.1 rewrites deliberately, in the same PR as the first code that depends on the flip; that PR merges only after the flip is verified live).

## Why these are gated (the current posture and why it exists)

The gate lives in the TB profile's `user.js`, not in Talaria's code: the
commonpost addon reads `extensions.commonpost-mcp.disabledTools` (a JSON
array, `\"`-escaped inside the pref value) at Thunderbird start. Today it
enables exactly `updateMessage`, `createFolder`, `applyFilters`, `saveDraft`,
`replyToMessage`, `forwardMessage`, and disables `sendMail`, every deletion
(`deleteMessages`/`emptyTrash`/`emptyJunk`/`deleteFolder`), folder
rename/move, filter/contact/calendar/task writes, and `displayMessage`
(`AGENTS.md` §Security posture). The sidecar additionally refuses
`replyToMessage`/`forwardMessage` outright (guard in `sidecar/src/index.js`,
~line 558) because those tools hang on IMAP and wedge TB's compose service.

Three reasons the extra write tools stay off:

1. **Product posture — revised by decision.** "The register is consulted,
   never amended" (`DESIGN.md` §Posture) governed the original read-only
   tier; on 2026-11-24 the owner lifted it for email send/delete (WP 3.6/3.7).
   `DESIGN.md`'s posture section, the composer copy, the posture chips and
   the README security notes are rewritten **in the same commit as the first
   gate flip** — the docs move with reality, never before it.
2. **The sidecar has no user auth** — the authenticating proxy is the gate.
   Every enabled tool is reachable by anything that can POST
   `/api/tools/call`; a flip widens what a hostile client can do to your
   contacts, calendar and filters.
3. **Addon-side safety machinery is per-tool and version-sensitive** (the
   skipReview blocks, the filter forward/reply block, the
   `pending_user_confirmation` dialog flow — commonpost v0.26.1 README,
   §Security). Enabling a tool means understanding which block covers it.

**Pre-enabled capabilities (live-verified schema — changes the picture):**
   `updateMessage` already accepts `trash: true` ("move message to Trash;
   cannot be used with moveTo") and `addTags`/`removeTags` — **Trash-delete
   and tag editing need no flip at all** (Tier 1 WP 7.2/4.1 ride the enabled
   tool today). Consequences: WP 3.7 enables only the Delete-key path
   (`deleteMessages`) and permanence (`emptyTrash`/`emptyJunk`); an
   addon-gate rollback cannot re-close the Trash-move path — the SPA-side
   `canDelete` flag is that gate; and `DESIGN.md`'s "the addon blocks them
   server-side" line is corrected at the docs rewrite to read "permanent
   deletion and sending are blocked server-side; Trash-moves and tag writes
   ride the enabled `updateMessage`, gated in the UI."

## The common rollout recipe (shared by every WP)

Every WP below follows the same eight steps; per-WP sections only add the
specifics. Nothing here can be done from the repo alone — the gate is an ops
action on the Thunderbird profile.

1. **Decide** — this document's checklist per WP; record the decision in
   `AGENTS.md` before any code merges (the security list is the source of
   truth, and it is public — word it carefully).
2. **Edit the TB profile `user.js`** — add/remove tool names in
   `extensions.commonpost-mcp.disabledTools` (JSON array, `\"` escaping).
   Applies at **TB start**, not on pref watch. (WP 3.6 additionally flips the
   addon options' Send-Safety "Block `skipReview`" for mail — an options-page
   change, recorded in `AGENTS.md` beside the gate list. WP 3.7 removes
   `deleteMessages`, `emptyTrash`, `emptyJunk` from the disabled list.)
3. **Restart Thunderbird** — the gate only re-reads then.
4. **Recreate BOTH sidecars** (addon sidecar + talaria sidecar). After any TB
   container restart a plain `docker restart` re-attaches the netns and the
   shared-netns services die (`AGENTS.md` §Deployment model).
5. **Update `AGENTS.md`** security list + the relevant `DESIGN.md` posture
   lines in the same commit as the SPA change.
6. **Extend the capability probe** — following the existing `hasComposeTools`
   pattern (`real-backend.ts` ~line 872: one `POST /api/tools/list`,
   names-checked, lazy; the sidecar route already exists,
   `sidecar/src/index.js` ~line 586), cached by the `compose` store's
   `capability` / `probeCapability()` (`stores/compose.ts` ~lines 135–191).
7. **SPA feature-detects, never assumes** — optional seam methods (the
   `updateMessages?`/`saveDraft?` pattern in
   `spa/src/api/backend-interface.ts`) + the probe gate the UI; a rolled-back
   addon (gate re-off) hides the affordances instead of erroring;
   `SettingsView.vue`'s `posture` computed (~line 97) gains a branch per tier.
   Pre-flip, every Tier 3 probe reads **absent** — affordances hide — so
   shipping SPA-then-flip is always the safe default (flip-then-SPA merely
   delays the UI). Gated tools' schemas come from the addon README pre-flip
   and from the live `tools/list` only at flip time (disabled tools are
   hidden from it).
8. **Rollback = step 2 in reverse** — re-disable in `user.js`, restart TB,
   recreate both sidecars. No SPA redeploy needed: the probe flips, the UI
   hides itself. This reversibility is why marginalia-grade UI is defensible
   for the low-risk WPs.

### Work packages

### WP 3.1 — Task completion (effort: S | risk: low)

**Decision: recommend yes — smallest, most defensible, fully reversible.**

- **Gate:** `updateTask` is currently disabled (all calendar/task writes
  are). Enabling it is additive: `updateTask` cannot create or delete, only
  mutate fields of an existing task (`completed: true` — or back to
  `false`; contract per the addon README, live schema confirms at flip time
  — disabled tools are hidden from `tools/list`). `deleteTask` **stays off**
  (needs `taskId` + `calendarId`; not requested here).
- **Addon-side machinery:** none implicated — the skipReview blocks for
  events/tasks cover creation only; mutating `completed` on an existing task
  adds immediately.
- **UI (DESIGN.md):** the docked agenda (`AgendaWidget.vue` / `AgendaView.vue`)
  currently renders `listTasks()` read-only (open tasks only —
  `backend-interface.ts` line 176–177). Add a quiet checkbox control on each
  agenda row with `.touch-target` ring + `aria-label`; confirmation is a
  marginalia slip ("Task completed — recorded in Thunderbird"), honoring both
  the "write actions are marginalia" rule and the honesty rule (the addon is
  stateless — the slip must not claim durability). Toggling back to `false`
  is symmetric and equally reversible, so no dialog is warranted.
- **Seam/store/component sketch:**
  - `backend-interface.ts`: `updateTask?(calendarId: string, taskId: string, patch: { completed?: boolean }): Promise<{ ok: boolean }>` — optional, W-tier comment block.
  - `real-backend.ts`: one `tools/call updateTask` passthrough.
  - New `stores/agenda.ts` action (or extend the existing tasks fetch path) with optimistic flip + read-back per the "read back before trusting" gotcha (`AGENTS.md` §Known gotchas).
  - Mock parity: `mock-backend.ts` implements `updateTask` in memory, probed against a **fixture tool list** (the Tier 1 WP 6.1 approach — the mock's own `hasComposeTools()` at ~line 1471 is a constant `return true`, not a pattern to copy).
- **Cache:** `listTasks` is TTL-cached (300 s — `TTL_MS` in `sidecar/src/cache.js`), so a successful `updateTask` must flush `listTasks`. Add `'updateTask'` to `WRITE_TOOLS` and give it its own flush helper — `flushAfterWrite()` (cache.js ~line 179) currently flushes only the mail-derived keys.
- **Harness impact / verification** (three levels):
  1. **vitest (`spa/tests/`, always-on, in CI):** seam test in a new `agenda.spec.ts` following `backend-seam.spec.ts` conventions (`setActivePinia(createPinia())`, `getBackend()`): toggle round-trip on the mock; the seam invariant — as rewritten by Tier 1 WP 7.1 — is asserted (WP 3.1 itself adds no send/delete/empty method, so it never trips it).
  2. **Mock harness (CI net):** extend `stage3-mock-check.mjs` (or add `agenda-mock-check.mjs`): check the checkbox, expect marginalia slip + row state flip; reload, state persists in mock.
  3. **Real (`agenda-check.mjs MODE=real`):** complete one task against the live sidecar, re-fetch `listTasks`, assert it left the open list — only this level proves the addon answers.
- **Rollback:** user.js re-disable + TB restart + sidecar recreation; UI hides via probe.
- **Recommendation: DO (decision required).** Highest value/risk ratio on this tier.

### WP 3.2 — Contact create/edit (effort: M | risk: medium)

**Decision: recommend later — useful, but the probe/write plumbing is the same
work as 3.3 with less agenda value.**

- **Gate:** enable `createContact` + `updateContact`. **`deleteContact` STAYS
  off** — deletion is a non-candidate (see below). First WP that adds
  *authoring* of new records, not mutation of mail state.
- **Addon-side machinery:** contacts have no skipReview block or confirmation
  flow in commonpost v0.26.1 — the write lands directly. That is why the risk
  is medium: no dialog backs it up, and the sidecar is unauthenticated.
- **UI (DESIGN.md):** `ContactsView.vue` carries a hard-coded
  `<span class="agate" ...>read-only</span>` (~line 265) and `stores/contacts.ts`
  documents "Strictly read-only" (~line 11). Both become conditional on the
  probe. Contact card gains an **edit sheet** (the `.record-sheet` class, like
  `ComposerSheet.vue`): fields per what `getContact` already maps in
  `real-backend.ts` (`mapContactDetail`). Create = empty sheet from an
  address-book picker (`listAddressBooks` is already on the seam). Inline
  validation (email shape, at least one field); invalid input never reaches
  the RPC. Save confirm = marginalia slip; discard with unsaved edits = the
  one justified confirm dialog ("irreversible-ish" per DESIGN.md §Posture).
  Duplicate create is user-visible harm — pre-create search against
  `searchContacts` with a "similar contact exists" hint.
- **Seam/store sketch:** `createContact?(bookId: string, fields: ContactFields): Promise<{ id?: string }>` / `updateContact?(contactId: string, fields: ContactFields): Promise<{ ok: boolean }>` on `backend-interface.ts`; new `stores/contact-edit.ts`; probe `hasContactTools()` mirroring `hasComposeTools`. `searchContacts`/`getContact` are never cached (absent from `TTL_MS` in cache.js), so no cache work is needed.
- **Mock parity + harness impact:** mock gets fictional contact seeds and in-memory create/edit; harness asserts the sheet, validation and the conditional "read-only" label.
- **Verification levels:** (1) vitest seam tests (`contacts.spec.ts`: create/edit round-trip on mock, invariant test stays green); (2) mock harness extension (sheet flow, validation, label flip); (3) real check (create a `.example`-marked test contact, read it back, edit it — **real data must stay out of screenshots**, `CONTRIBUTING.md`).
- **Rollback:** as the recipe; probe hides sheet + restores the "read-only" agate label.
- **Recommendation: LATER.** No regression risk to mail flows; fine to defer behind 3.1/3.5.

### WP 3.3 — Event & task create/edit (effort: L | risk: medium-high)

**Decision: recommend later, and only after WP 3.1 has proven the
calendar/task write path live. Do not bundle with 3.1.**

- **Gate:** enable `createEvent`, `updateEvent`, `createTask`, `updateTask`.
  **All deletions stay off.** `updateTask` overlaps 3.1 — this WP extends it
  to full field editing plus creation.
- **Addon-side machinery — the mandatory part.** With "Block skipReview for
  events and tasks" **disabled (the install default)**, `createEvent`/
  `createTask` add immediately and silently. Enabling it server-side makes
  them open a Thunderbird review dialog and return a `reviewId` that
  `listEvents`/`listTasks` can query — review happens in TB's GUI, not in
  Talaria. **Recommendation: enable the block server-side** (review-in-TB),
  and pass `skipReview: false` explicitly from the SPA so behavior does not
  depend on install defaults. Record in `AGENTS.md` at decision time: a
  Talaria-submitted event is *pending TB review* until someone clicks
  through in the TB window — the honest UI labels the record "awaiting review
  in Thunderbird" (DESIGN.md §Posture), not as scheduled. Fallback is silent
  add with `skipReview: true` — acceptable only if you accept that creation
  is then irreversible *by Talaria* (deletes stay off), which is why
  review-in-TB is recommended.
- **Semantics to document in the UI:** MCP-created events invite nobody
  (no-attendee/no-invitation); "anyone the calendar is shared with sees it"
  belongs in the create sheet's fine print (`agate` line). Events accept
  `status`, `showAs`, `reminders`; `listCategories` exists for pickers.
- **Duplicate-check guidance:** list-before-create — query `listEvents` for
  the target day; same-slot same-title hint, always user-confirmed, never
  auto-suppressed.
- **UI (DESIGN.md):** create/edit sheets from `AgendaView.vue` /
  `AgendaWidget.vue` (empty-day click = create; event row = edit) on
  `.record-sheet`; date/time inputs in agate meta style; marginalia
  confirmation ("Event submitted — review in Thunderbird" under review
  mode). Unsaved-close stays the only dialog.
- **Seam/store sketch:** `createEvent?/updateEvent?` with ISO range args
  (mirroring `listEvents(range)`), `createTask?(calendarId, fields)`;
  `hasCalendarTools()` probe. Cache: `listEvents` is not cached at all;
  `listTasks` is (300 s) — reuse the task flush from WP 3.1.
- **Mock parity + harness impact:** mock gains event/task seeds and
  in-memory create/edit incl. review-pending state; vitest `agenda.spec.ts`
  extends (round-trip, review-pending label, invariant green); mock harness
  asserts sheet flow; real check creates one clearly-labeled test event and
  reads it back (removal happens in TB manually — Talaria cannot, deletes
  are off; note this in the harness header).
- **Rollback:** recipe; review-pending affordances hide via probe.
- **Recommendation: LATER (after 3.1).** The skipReview decision is a
  genuine product fork; do not let implementation momentum pick it.

### WP 3.4 — Filter management writes (effort: L | risk: high)

**Decision: recommend NO for now.**

- **Gate:** `createFilter`, `updateFilter`, `deleteFilter`, `reorderFilters`.
  The highest-risk WP on this tier: filters act on **future mail**
  autonomously — a bad rule keeps misfiling mail after everyone closes the
  tab, and `deleteFilter` would be Talaria's first deletion tool if bundled.
- **Addon-side machinery:** the "Block filter forward/reply" block (default
  ON) refuses creating/changing rules that forward or reply and refuses
  running a filter list containing one through `applyFilters`; it **must
  stay ON** — non-negotiable precondition. The "Ask me each time" mode
  returns `pending_user_confirmation` plus a TB dialog with a 10-minute
  window; if chosen, the SPA must treat `pending_user_confirmation` as a
  distinct result shape (a "pending — confirm in Thunderbird within 10 min"
  marginalia state with a re-query path), not an error. Filter rules that
  forward/reply cannot be pointed at outgoing mail via MCP regardless
  (block semantics per the commonpost v0.26.1 README; re-verify at flip time).
- **Why no for now:** Tier 1's read-only `listFilters` + `applyFilters`
  (running existing "Manually Run" rules, skipped-rules reported) already
  covers most of the safe value — authoring rules is the part with the bad
  failure mode, and TB's own filter editor is the right place for it.
  Revisit only with a demonstrated recurring need.
- **Sketch (only if ever approved):** `hasFilterTools()` probe; editor sheet
  that will not render on probe failure; vitest seam tests assert the
  forward/reply action is never offered client-side either (defense in depth
  under the server block); `applyFilters` already flushes mail caches via
  `WRITE_TOOLS` (cache.js line 67).
- **Verification if ever built:** (1) vitest seam + `pending_user_confirmation` result-mapping tests; (2) mock harness for the editor sheet + pending state; (3) real check against a throwaway test rule, header documenting that it mutates live filtering.
- **Rollback:** recipe — plus manually auditing enabled rules in TB after any period with the gate open.
- **Recommendation: NO for now.** Revisit as a Tier 5 item with its own decision doc.

### WP 3.5 — `displayMessage`: "Open in Thunderbird" (effort: S | risk: low)

**Decision: recommend yes, as the tier's cheapest honesty win.**

- **Gate:** enable `displayMessage` (currently disabled alongside the write
  tools). It is not a mail write at all — it opens the message in TB's GUI on
  the host. The sidecar must still treat it as state-changing-adjacent: no
  caching implications (never cached; not in `TTL_MS`), but keep it out of
  any batch path.
- **Addon-side machinery:** none — no blocks apply.
- **UI (DESIGN.md):** one quiet icon control in `ReaderPane.vue`'s meta
  line: "Open in Thunderbird" with `aria-label`, `.touch-target` ring;
  clicking fires the RPC and shows a marginalia slip ("Opened in Thunderbird
  — switch to that window"). No dialog. Honest limitation: it opens on the
  machine running Thunderbird — remote users see nothing happen locally, so
  the control ships behind a setting, default off, rather than shown to
  phone users it cannot serve. **This is the remote-GUI caveat to weigh in
  the decision:** the effect is invisible from a browser not on the TB
  host's display. The recommendation survives because the action is
  read-only-ish and single-shot, and the default-off setting makes the
  honesty explicit.
- **Seam sketch:** `displayMessage?(id: string, folderPath: string): Promise<{ ok: boolean }>` + probe — preferably a single `hasExtraTools()` probe listing all Tier 3 names (one `/api/tools/list` round-trip for the whole tier) instead of one probe per WP.
- **Mock parity:** mock implements it as a no-op resolving `{ ok: true }`; harness asserts the control only when probed-in and the slip text.
- **Verification:** (1) vitest seam presence/absence probe test; (2) mock harness (conditional control + slip); (3) real check only meaningful on the TB host (assert `ok:true` + manual GUI confirmation — document that limit in the harness header).
- **Rollback:** recipe; control hides via probe.
- **Recommendation: DO (decision required, small).**

### WP 3.6 — `sendMail`: direct send (effort: M | risk: medium)

**Decision: DO — approved by the owner on 2026-11-24. Implementation lives in Tier 1 WP 7.1; this WP is the gate flip.**

- **Gate:** remove `sendMail` from `disabledTools`, **and** disable the addon options' Send-Safety "Block `skipReview`" for mail — direct send is rejected by the addon while that block is on. Both changes recorded in `AGENTS.md` at flip time.
- **Addon-side machinery:** `sendMail` opens Thunderbird's review window by default; with the block off it sends directly. The block flip is what makes web sending real — without it, "Send" from the browser merely pops a dialog on the host (a staging mode, not the decided feature).
- **Risk acceptance, stated once:** any session that passes the Access gate gains send power, and the SPA renders attacker-controlled bodies — so a sanitizer regression would escalate. Owner accepts this (2026-11-24); mitigations live in Tier 1 WP 7.1's risk row (DOMPurify posture, `cid:` split, `dryRun` pre-validation option).
- **Verification:** L3 per the recipe — one real send to an operator-controlled address, read back in the account's Sent folder (the addon is stateless; never trust the tool answer).
- **Rollback:** recipe, plus re-enabling the skipReview block — after which "Send" degrades to host-review mode instead of vanishing (probe reflects the tool, not the block; note this in `AGENTS.md`).

### WP 3.7 — `deleteMessages`, `emptyTrash`, `emptyJunk` (effort: M | risk: medium)

**Decision: DO, staged — approved 2026-11-24. Implementation lives in Tier 1 WP 7.2 (Trash-move delete) and 7.3 (permanent empties).**

- **Gate:** remove `deleteMessages`, `emptyTrash`, `emptyJunk` from
  `disabledTools`. The flip enables only the **Delete-key semantics** path
  and permanence — Trash-move delete already ships via the pre-enabled
  `updateMessage { trash: true }` (Tier 1 WP 7.2, no flip needed).
- **Staging:** ship Trash-move delete first (recoverable, Undo-able via Tier 1 WP 4.4); `emptyTrash`/`emptyJunk` ship behind WP 7.3's confirm dialog — same flip or a close follow-up, both defensible since the dialog is the guard.
- **Addon-side machinery:** none — no skipReview involvement; `deleteMessages` follows each account's own deleted-mail settings (which the UI surfaces honestly: permanent on accounts so configured, observed via read-back).
- **Verification:** L3 — real delete → verify in Trash via a scoped
  `searchMessages`; real empty on a Trash folder pre-filled with throwaway
  mail. Plus a one-off probe on a throwaway message: `deleteMessages` vs
  `updateMessage { trash: true }`, restore both — pins which call the UI's
  delete uses per account and whether Undo (`moveTo` back) works for each.
- **Rollback:** recipe; probe re-hides the affordances. Residual:
  re-disabling the three tools cannot re-close the `trash: true` path
  (always-enabled `updateMessage`) — rolling delete affordances back means
  turning off the SPA-side `canDelete` flag too.

## Explicit non-candidates

Never planned, in any tier, with no decision checkbox:

| Tool | One-line reason |
| --- | --- |
| Folder rename/move, `deleteFolder` | Folder lifecycle stays in Thunderbird — the owner decision covers email send/delete, not folder structure. |
| `replyToMessage` / `forwardMessage` (until upstream fixes [#233](https://github.com/commonpost/thunderbird-mcp/issues/233)) | The sidecar guard refuses them: the upstream IMAP hang wedges TB compose; Tier 1 WP 7.4 restores them (and threaded reply-sends) after the fix. |

## Sequencing

1. **WP 3.6** — approved; gate flip + the docs rewrite, unblocking Tier 1 WP 7.1.
2. **WP 3.7** — approved; gate flip, unblocking Tier 1 WP 7.2/7.3.
3. **Decision pass for the rest** — owner picks 3.1 / 3.5 / 3.2 / 3.3 / defer 3.4 using the checklist below; record outcomes in `AGENTS.md`.
4. **WP 3.5** — recipe rehearsal only, no user value off-host (dead UI by design, default-off); the point is exercising the flip mechanics cheaply.
5. **WP 3.1** — first probe-gated write extension; its task-flush helper in `cache.js` is reused by 3.3.
6. **WP 3.2** — independent; schedule whenever.
7. **WP 3.3** — after 3.1 is live and the skipReview decision is recorded.
8. **WP 3.4** — not scheduled; requires a new decision doc.

Each WP lands as its own commit series with the `AGENTS.md`/`DESIGN.md`
edits in the first commit (gate docs precede gate use).

## Verification plan

Three levels, fastest first; all Tier 3 WPs need level 3 because the gate
itself is server-side:

1. **vitest unit suite (`spa/tests/`) — always-on, in CI** (`vue-tsc --noEmit`
   + `vitest run`; the pre-push hook was dropped in `ca4c0b7`).** New specs follow
   existing conventions (`backend-seam.spec.ts`, `compose.spec.ts`): Pinia
   `setActivePinia(createPinia())`, seam tests through `getBackend()`, the
   seam safety invariant asserted in every new spec — **as rewritten by Tier 1
   WP 7.1** (probe-honesty) once that lands; until then the absence assertion
   holds and WP 3.x adds no send/delete/empty method. Covers probe-name
   parsing, mock write round-trips, and the seam absence of non-candidate
   methods.
2. **Mock Playwright harnesses (`stage2-mock-check.mjs`, `w1-mock-check.mjs`,
   `stage3-mock-check.mjs`, `phase4-check.mjs MODE=mock`) — run in CI on
   every push** (official Playwright image, per `AGENTS.md` §Verification
   discipline). Extend one or add a focused `*-mock-check.mjs`: probe
   hides/shows affordances, marginalia slips, sheet flows, `posture` label
   changes in `SettingsView.vue`. (`settings-check.mjs` is not in this net —
   it needs a production build + a reachable sidecar, so it belongs to the
   real tier.)
3. **Real harnesses against the live sidecar + TB** — the only level that
   proves a flipped gate: probe reports the new tools, a real write is
   accepted **and read back** (`success:true` is not durability), rollback
   re-hides the UI. Headers document side effects; `real-*` screenshots stay
   gitignored.

Order per WP: `npx vue-tsc --noEmit` → `vite build` → level 1 → level 2
(mock dev server `:5173`/`:5174` while iterating; CI re-runs it) → deploy →
level 3.

## Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| Gate widened but SPA not deployed (or vice versa) — feature drift | Probe-gated UI: either order degrades to "hidden affordance" or "unused tool", never an error surface. |
| Unauthenticated sidecar reachable → tool abuse surface grows with each flip | Keep the authenticating proxy as the real gate (`AGENTS.md`); never bind the sidecar publicly; prefer tools with addon-side review machinery (3.3 review mode) over silent ones. Client-side dialogs (7.3) guard the user, never the endpoint — permanence tools lean entirely on the proxy gate. |
| `success:true` misread as durable (stateless addon) | Every WP's store action reads back after write; honesty copy says "accepted", not "done" (DESIGN.md §Posture). |
| skipReview defaults differ between installs (3.3) | Pass `skipReview` explicitly per call; enable the TB-review block server-side; label review-pending records in UI. |
| Filter write abuse (3.4, if ever) | Block-filter-forward/reply stays ON; never bundle `deleteFilter` with enable work; audit rules after rollback. |
| Rollback forgotten after evaluation | Recipe makes rollback symmetric and cheap; `AGENTS.md` list must match reality at every commit — treat drift as a bug. |
| Seam-safety erosion (an ungated send/delete affordance ships) | The seam test is deliberately rewritten by Tier 1 WP 7.1 (absence → probe-honesty); Tier 3 WPs extend the rewritten test and never ship an affordance without a passing probe. |

## Open questions / decision checklist

Per WP, answer before starting code:

- [ ] **3.1 Task completion** — Do we want agenda writes at all, or is the agenda a projection? (Recommend: yes.)
- [ ] **3.2 Contacts** — Is contact authoring a webmail need for this deployment, or does it happen in TB anyway? Which address book is the default target?
- [ ] **3.3 Events/tasks** — Review-in-TB (`skipReview` block ON) vs silent add: which is acceptable given deletes stay off? Is a review-pending label acceptable UX? Are shared calendars in play (visibility caveat)?
- [ ] **3.4 Filters** — Is there a recurring, demonstrated need not covered by read-only `listFilters` + `applyFilters`? If ever approved: is "Ask me each time" mode wanted, and is the SPA prepared to map `pending_user_confirmation`?
- [ ] **3.5 displayMessage** — Is anyone using Talaria on the TB host itself (else the button is dead UI)? Default-off setting acceptable?
- [x] **3.6 Send** — APPROVED 2026-11-24; **FLIPPED + VERIFIED LIVE 2026-11-25.** Flip-time open items resolved: threading trade-off accepted until WP 7.4 (live schema confirms `sendMail` carries no In-Reply-To/References); save-then-send with draft-to-Trash confirmed as the flow (one wrinkle: `skipReview` defaults FALSE = host-review window — direct send needed the flag explicit AND the block off; fixed in `sendCallArgs`).
- [x] **3.7 Delete** — APPROVED 2026-11-24 (staged); **FLIPPED + VERIFIED LIVE 2026-11-25.** Flip-time open items resolved: `emptyTrash`/`emptyJunk` landed with the flip behind the WP 7.3 dialog (live schema: account-scoped, not folder-scoped — the mapping was corrected to `{ accountId }` with a refuse-on-unresolved guard, never the all-accounts default); in-Trash single-message permanence stays out of scope (confirmed).
- [x] **All** — Probe shape: the existing single `tools/list` capability probe won — `canSend`/`canDelete`/the Settings matrix all read one names-checked report; no per-tier probes added. AGENTS.md wording: the flip is recorded as a dated owner decision with the rollback notes, not an invitation.
- [x] **All** — Rollback rehearsal DONE 2026-11-25 (flip → verify 25 tools → re-disable → verify 21 + four hidden → re-flip, ending ON; `blockSkipReview=false` present in prefs.js each flipped cycle). Findings recorded in `AGENTS.md` §Security posture rollback notes + `docs/local/ops-notes-tier3.md` (gitignored): TB restarts need BOTH sidecars `--force-recreate`d (compose won't do it on config-identity), and a line-removal rollback does NOT restore the skipReview block (pref persists in prefs.js — rollback must set it `true`).
