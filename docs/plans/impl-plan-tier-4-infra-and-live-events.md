# Implementation plan — Tier 4: infrastructure & live events

*Draft · 2026-11-24 · companion plans: `docs/plans/impl-plan-tier-1-unused-addon-capabilities.md`, `impl-plan-tier-2-webmail-ux-gaps.md`, `impl-plan-tier-3-posture-changes.md`*

## Scope

Sidecar- and addon-side infrastructure work: the live-event upgrade from the
README roadmap (change journal), richer SSE/push payloads with scoped
refresh, the scoped search fast path, an offline body cache, multi-tab
coordination, and ops-honesty polish. No gate changes, no new write tools —
the security posture is untouched; the privacy-posture changes below (rich
push, offline bodies) are opt-in and covered in Constraints.

| WP | Name | Effort | Roadmap anchor |
| --- | --- | --- | --- |
| 4.1 | Change-journal SSE | L | "Lower-latency live events" |
| 4.2 | Richer event payloads + scoped refresh | M | (follows 4.1) |
| 4.3 | Push enrichment + deep links | M | "Push polish" |
| 4.4 | Scoped search fast path | M | "A scoped search fast path" |
| 4.5 | Offline body cache | M | — |
| 4.6 | Multi-tab coordination (BroadcastChannel) | S | — |
| 4.7 | Ops/status honesty polish | S | — |

## Current state

| Area | Today |
| --- | --- |
| SSE | 60 s unread poll: `POLL_CALL` (`searchMessages countOnly unreadOnly`, index.js ~line 88; `TALARIA_POLL_CALL` override) in `pollUnread()` (~line 400). On change: `flushTool('searchMessages'/'listFolders')` (cache.js ~line 165), `broadcastMail` → `event: mail` `{ unread, previous, ts }` (~line 384), bootstrap re-warm, push fan-out (`push.notifyAll`). |
| `hello` | `{ unread, pollMs, heartbeatMs, pollError, ts }` (index.js ~line 636); the SPA reads only `unread`/`ts` (`real-backend.ts` ~line 957) and ignores the rest. |
| SPA handling | `mail.onMailEvent()` (`stores/mail.ts` ~line 743) seeds the folio, then full `scheduleRefresh(1_200)` + `refreshUnread()` — every tab refetches everything. Each tab opens its own `EventSource("/events")` (`real-backend.ts` ~line 955); `isHello` suppresses the refresh burst. |
| Cache | TTL allowlist keyed by canonical args (`canonicalJson`/`cacheKey`, cache.js ~lines 86–99); `flushTool` drops by tool-name prefix — per-tool, not per-scope. Keys depend on the **hour-floored** `startDate`: `recentQueryArguments()` (`real-backend.ts` ~line 399) ↔ `recentQueryArgs()` (index.js ~line 278) both say "KEEP IN SYNC"; nothing enforces it. |
| Push | `push.js` stores subscriptions in `push-subscriptions.json` (`/app/data` volume); payloads `{ unread, ts, test? }`. `push-sw.js` renders title/body from `unread`; `notificationclick` focuses a window or opens "/" — no routing. |
| PWA | Workbox precaches the shell (`spa/vite.config.ts`, VitePWA + `importScripts` of `push-sw.js`); POST `/api/tools/call` traffic is not runtime-cacheable by default. |
| Ops | `/api/health` (`commonpost` + `uptime`, index.js ~line 543) and `/api/cache` (sizes/ages, `cacheSnapshot()`, cache.js ~line 186) exist but are unsurfaced. |

## Constraints & invariants

- **The decided write tier holds everywhere.** Send/delete are Tier 1 WP 7.x features behind the Tier 3 WP 3.6/3.7 gate flips and the capability probe; no WP adds a tool call beyond the approved set. `spa/tests/backend-seam.spec.ts` stays the enforcement point — WP 7.1 rewrites its assertion (absence → probe-honesty) in the same commit as the WP 7.1 code.
- **`MailEvent` contract stays.** `hello`/`mail` shapes and `isHello`
  semantics are the SPA-side contract (`backend-interface.ts`); 4.1/4.2 may
  *extend* payloads, but every extension must degrade to today's behavior on
  an addon without the journal. The hour-floored `startDate` sync between
  `recentQueryArguments()` (spa) and `recentQueryArgs()` (sidecar) is a hard
  invariant — 4.4 must not break it.
- **Addon is stateless; `success:true` ≠ durable.** Journal reads get the
  same treatment: re-derive from authoritative tool calls when in doubt.
- **Deployment reality:** addon changes live in the TB profile's addon, not
  this repo's image — shipping them means updating the TB container's addon
  and, after any TB restart, recreating **both** sidecars (netns gotcha,
  `AGENTS.md` §Deployment model). Sidecar changes ship via the
  `ghcr.io/fsx8/talaria` image rebuild.
- **Privacy:** push payloads and offline caches carry mail content — anything
  richer than a count is opt-in and documented.

## Work packages

### WP 4.1 — Change-journal SSE (effort: L)

Port the change journal from StefanoSalsano/thunderbird-mcp-rag (MIT —
license-clean; keep it a **port**, not a fork) as an addon-side experiment
API, and feed SSE from it instead of (or ahead of) the 60 s poll.

- **Addon side:** port `getChangesSince`/`waitForNewMail` into the commonpost
  experiment layer; expose through commonpost's tool surface (upstreamable,
  preferred) or a sibling experiment endpoint on the same loopback :8780
  server — a sibling forks the bridge contract this repo documents.
- **Sidecar:** on boot, probe for the journal (one cheap
  `getChangesSince`-style call). Present: a **bounded** listener loop —
  `waitForNewMail { timeoutSeconds ≈ 10, debounceMs }` (upstream signature
  verified: `{timeoutSeconds ≤ 300, debounceMs}` → `{events, timedOut}`; it
  is a long-poll that *returns*, not an open stream) fits inside
  `RPC_TIMEOUT_MS` = 20 s (`index.js:79`); per wake-up,
  `getChangesSince(nextToken)` reconciles (`{ changes, nextToken,
  resyncRequired }` — on `resyncRequired`, fall back to a full refresh),
  flushes affected cache keys **including `getRecentMessages`** (the 60 s
  poller never flushes it — cache.js:34 — and Tier 1 WP 1.9's digest goes
  stale otherwise), and broadcasts `mail`. Keep `pollUnread()` as a slower
  reconciliation tick (e.g. 5 min). Absent: behave exactly as today (60 s
  poll) — **automatic fallback**, no configuration. An in-addon SSE endpoint
  remains the optional later upgrade — not a hidden prerequisite.
- **SPA contract:** unchanged when the journal works. Optional extension
  (only what 4.2 needs) behind a `hello` capability field, e.g.
  `journal: true` — old SPAs already read only `unread`/`ts` and ignore it.
- **Deployment note:** the one WP shipping addon code: addon into the TB
  profile → **restart TB → recreate both sidecars** (netns gotcha) → then
  the journal-aware talaria image. The fallback lets the halves land
  independently, in either order.
- **Verification:** (1) vitest — change→event mapping + fallback decision as
  an importable pure module, tests mirroring `folio.spec.ts` conventions;
  (2) mock harness: none meaningful (no journal in mock) — assert only that
  the SPA contract is untouched; (3) real: `real-check.mjs` stays green +
  a live timing check (message delivered → `mail` event in seconds, not
  ≤60 s) in `docs/local/` ops notes, not CI.
- **Risk concentration:** upstream API shape of the journal; keep the wrapper
  thin, fallback default-on.

### WP 4.2 — Richer event payloads + scoped refresh (effort: M)

Depends on 4.1 for the "which folder/account changed" signal; valuable
before that via the cheaper intermediate below.

- **With the journal:** events carry the changed folder/account; the sidecar
  flushes only cache keys whose args match that scope (add a
  `flushWhere(tool, predicate)` beside `flushTool` in `cache.js`) and
  includes the scope in the `mail` payload (e.g.
  `{ unread, previous, ts, changed: [{ accountId, folderPath }] }`).
  Missing/unknown scope → today's whole-scope behavior.
- **SPA:** `mail.onMailEvent()` refreshes only the affected scope: re-run the
  current query if it overlaps, patch folder tallies instead of a full
  `refreshUnread()`. This is what makes the Tier 2 "N new mail" banner and a
  per-folder pulse cheap and correct.
- **Intermediate (no journal needed; do first if 4.1 stalls):** scoped count
  probes in the poller — `searchMessages` has **no `accountId` param** (live
  schema), so per-account counts mean one `countOnly` call per account root
  with `includeSubfolders: true` (probe that shape live first; if the root
  misses sibling folders like Sent/Archive, fall back to folder-scoped
  counts, or keep the global count and scope only the refresh — Tier 2 WP
  2.11's banner already diffs client-side). This is new poller plumbing (an
  array of calls) — the `TALARIA_POLL_CALL` override merely `Object.assign`s
  the single `POLL_CALL` (index.js:98–106). Broadcast one `mail` event per
  changed account with a `changed: [{ accountId }]` hint.
- **Verification:** (1) vitest — payload mapping + scope-overlap decision
  tests (pure functions) + `flushWhere` eviction tests; (2) mock harness —
  Tier 2 banner/pulse behaviors, asserting only the affected pane refreshes
  (mock synthesizes scoped events); (3) real — one live message-in-one-account
  check asserting the other account's data is untouched (compare via
  `/api/cache` ages).

### WP 4.3 — Push enrichment + deep links (effort: M)

**Explicit dependency: Tier 2 URL routing.** Deep links need
message-addressable SPA URLs; without them `notificationclick` can only open
"/" as it does today (`push-sw.js` ~line 44). Does not proceed without the
routing.

**Files** — `sidecar/src/push.js` (`addSubscription` currently rebuilds
records as `{ endpoint, keys, addedAt }` and **drops unknown fields** —
preserve `rich`), `spa/src/api/real-backend.ts` (push section: POST the
flag beside `subscription.toJSON()`), `PushControl.vue`/`stores/settings.ts`
(the opt-in flag), `push-sw.js` (renderer + routing).

- **Payload:** opt-in sender/subject. The sidecar learns the new message from
  the journal (4.1 — its events already carry `messageId`/`folderPath`) or
  the poll delta (which needs one search read per event); enrich `notifyAll`
  payloads with
  `{ sender, subject, messageRef }` **only for subscriptions that asked** —
  a settings-store privacy flag (`settings.ts` pattern: `DEFAULTS` +
  validated `load()`) sent at subscribe time and stored on the subscription
  record (`push.js`, `rich: true`). Backward-compatible:
  `validSubscription` keeps accepting records without it, old records keep
  count-only payloads; re-subscribing refreshes the flag (re-subscribes
  already rotate keys via `push.js addSubscription`, so the re-POST
  naturally rewrites the record).
- **Service worker:** `push-sw.js` renders a richer body ("Sender — subject")
  when present, today's copy otherwise; `notificationclick` routes to the
  message via the Tier 2 URL when `messageRef` is present — an existing
  window needs `client.navigate(url)` (or a `postMessage` to the app) after
  `focus()`; `focus()` alone changes nothing. Badge-on-click:
  `navigator.setAppBadge(unread)` on the focused/opened client (`clearAppBadge`
  at unread 0) — guarded, phone-first nicety.
- **Privacy posture:** default stays count-only; the settings UI labels the
  lock-screen trade-off plainly.
- **Verification:** (1) vitest — payload shape/back-compat (rich and
  count-only both parse; missing fields never crash renderer logic extracted
  as a pure function); (2) mock harness — notification copy branches via the
  synthesized payload path; (3) real — the README roadmap's "push polish"
  item: end-to-end on installed PWAs (desktop + phone, production origin),
  documented in `docs/local/`, not CI.

### WP 4.4 — Scoped search fast path (effort: M)

README roadmap: typed queries walk the full corpus (~2.5 s); scope-first
typing cuts that.

- **Behavior:** when a typed query carries an explicit scope —
  `settings.searchScope` (`settings.ts`, `"all" | "account" | "folder"`) or
  an explicit folder chip — send folder-scoped `searchMessages` args instead
  of a global text query. The mail store's scope switch (`stores/mail.ts`
  ~line 171) already resolves the scope; the change passes it as
  `folderPath`/account args in the `real-backend.ts` query builder.
- **Cache:** free — keys are canonical args (`canonicalJson`), so scoped
  queries partition the cache naturally; no new eviction logic, and scoped
  keys flush under the same `flushTool('searchMessages')` umbrella.
- **Hard invariant, make it enforced:** the hour-floored `startDate` in
  `recentQueryArguments()` (`spa/src/api/real-backend.ts` ~line 399) and
  `recentQueryArgs()` (`sidecar/src/index.js` ~line 278) must stay identical,
  or bootstrap prewarm stops covering the SPA's boot query. Prescribe a sync
  test: extract the formula into a dependency-free pure module (e.g.
  `sidecar/src/recent-query.js`) and compare **computed values** against the
  SPA-side constant — `startDate` equality (± the hour floor) plus
  array-equality of `fields`; the two sides differ in shape (SPA returns an
  ISO string, `real-backend.ts:399–401`; sidecar returns the full arg
  object incl. `fields`, `index.js:278–288`) and in numeric-separator
  formatting, so a character-for-character source scan fails as written.
  vitest imports plain ESM outside its root fine — the real constraint is
  "no import side effects": never import `index.js` itself, whose module
  scope fails fast. Either way the test lives in the always-on vitest suite.
- **Default posture:** date-bounded typed queries — unscoped typed searches
  still get a `startDate` bound (configurable, defaulting wide) so the
  full-corpus walk stays opt-in. Debounce stays 300 ms (`AGENTS.md` gotcha).
- **Verification:** (1) vitest — query-arg builder tests (scope → args shape,
  date-bounding, `startDate` floor math) + the sync test above; (2) mock
  harness — `stage2-mock-check.mjs` extension: chip-scoped typing issues a
  scoped query and renders scoped results; (3) real — timing assertion
  against the live sidecar, noted in `docs/local/` since latencies vary.

### WP 4.5 — Offline body cache (effort: M)

Goal: opened messages re-open offline (PWA on phone, flaky connections).

- **Option A (recommended): new sidecar GET route** —
  `GET /api/message?folder=<encoded>&id=<id>` (query string, not a path
  segment — IMAP folder URIs contain `/` and `%2F` through proxies is
  fragile; a token map also works but the query string is cheaper). Returns
  the JSON payload `getMessage` maps today with **pinned upstream args**:
  `bodyFormat: "html"` (schema default is markdown) and `maxBodyChars:
  200_000` mirroring the SPA (schema default 20 000) + `bodyOffset` paging —
  otherwise the cache silently stores truncated bodies (`parseToolResult`
  handles text-JSON results, so no MCP image-block parser work is needed).
  Workbox runtime-caches GETs under that path (`vite.config.ts` workbox
  `runtimeCaching`), `Cache-Control`-driven — workbox already owns the SW
  lifecycle (if Option B is ever taken, its custom fetch handler must be
  added after workbox's and never short-circuit precached assets).
- **Option B: SW-level Cache API over the existing POST** — a custom fetch
  handler in `push-sw.js` intercepts `POST /api/tools/call` for `getMessage`
  and mirrors bodies into a Cache. More moving parts, no workbox
  integration; only if a GET route is rejected.
- **Bound:** manual LRU — periodic `cache.keys()` walk, fixed cap (e.g. 100
  bodies, oldest evicted); Cache API has no native eviction.
- **Privacy:** bodies persist in the browser profile's disk storage —
  document in README + a Settings notice; opt-in setting, default off.
- **Consent-gate consistency:** cache the addon's body payload as received;
  do **not** cache the DOMPurify-sanitized, image-stripped HTML —
  sanitization stays client-side on every render, so "Load images" consent
  keeps working offline and cached bytes never diverge from what a consent
  change should show.
- **Verification:** (1) vitest — LRU eviction + URL mapping as pure
  functions; (2) mock harness — offline toggle in the Playwright context,
  re-open a previously read message from cache; (3) real — airplane-mode
  check on the deployed PWA (docs/local note) + stale-after-move/delete
  checks (cache flush hooks on the write tier, including Tier 1's delete WP).

### WP 4.6 — Multi-tab coordination (effort: S)

- **Problem:** every tab opens its own `EventSource("/events")`
  (`real-backend.ts` ~line 955); N tabs = N SSE connections + N refresh
  bursts per event.
- **Design:** `BroadcastChannel("talaria")` leader election (heartbeat/
  oldest-id rule). The leader owns the EventSource and rebroadcasts
  `hello`/`mail` to followers, which feed the same `listeners` fan-out —
  store code untouched, only the transport in `real-backend.ts` wrapped.
  Leader loss (channel silence) → a follower promotes itself and reconnects.
- **Optional phase 2:** selection/read-state sync — a product decision, not
  infra necessity; behind a settings flag if built at all.
- **Verification:** (1) vitest — election state machine as a pure module
  (mock BroadcastChannel); (2) mock harness — two pages, kill the leader,
  assert one follower promotes and exactly one connection exists; (3) real —
  covered by `real-check.mjs` staying green.

### WP 4.7 — Ops/status honesty polish (effort: S)

Surface what the sidecar already reports; DESIGN.md's "honesty over polish"
applies to ops state too.

- **`hello.pollMs` / `pollError`** (sent today, ignored by the SPA): plumb
  through the `MailEvent` transport into a store field; render a quiet agate
  line in the rail footer (`SidebarPane.vue`) and a Settings status block:
  "live feed: 60 s poll" / "feed degraded: <pollError> — retrying". Red
  stays reserved for error text (`DESIGN.md` §Color).
- **`/api/cache` widget in Settings:** `cacheSnapshot()` already returns
  `{ size, entries: [{ tool, ageMs }] }`, no payloads — a small About table
  ("cached answers: N, oldest X s"), refreshed on demand.
- **Deploy/version surfacing:** `/api/health` already answers
  `{ ok, commonpost, uptime }` (index.js ~line 543) — add sidecar version +
  image tag next to the SPA version in Settings About. One Dockerfile change
  the plan must list: an ARG/ENV plumbing the version at build
  (`sidecar/package.json` is 0.3.0; no build-arg plumbing exists today;
  never anything private).
- **Verification:** (1) vitest — component test in the `folio.spec.ts` style
  (mount, stub children, assert agate line renders given a synthetic
  pollError); (2) mock harness (CI net) — a new `status-mock-check.mjs` or a
  `phase4-check.mjs MODE=mock` extension (status block present, cache widget
  renders, no real hostnames leak into screenshots); `settings-check.mjs` is
  not the vehicle — it needs a production build + reachable sidecar, so its
  status-block assertion belongs to the real tier; (3) real — read-only
  smoke against the live sidecar (`settings-check.mjs`/`real-check.mjs`
  extension), asserting shape, not values.

## Sequencing

1. **WP 4.7** — independent, immediately valuable, zero-risk warm-up.
2. **WP 4.4** — independent of the journal; lands the sync test every later
   cache-key change leans on.
3. **WP 4.6** — small, reduces noise before event semantics change.
4. **WP 4.1** — the big one; ships addon-side first.
5. **WP 4.2** — after 4.1 (or its per-account intermediate).
6. **WP 4.3** — after Tier 2 URL routing; otherwise last.
7. **WP 4.5** — independent; slot by product need (phone usage).

4.1/4.2 share the `changed`-scope payload shape — review together even if
landed apart; the 4.2 intermediate may land first if the journal stalls.

## Verification plan

Three levels, fastest first (per `AGENTS.md` §Verification discipline):

1. **vitest (`spa/tests/`) — always-on, in CI (`vue-tsc --noEmit` + `vitest run`; the pre-push hook was dropped in `ca4c0b7`):** all pure logic — event payload
   mapping, scope-overlap and flush decisions, push payload shape and
   back-compat, capability/probe parsing, LRU eviction, leader election, and
   the 4.4 `startDate` sync test. Sidecar-side pure logic should be
   extracted into importable modules so vitest can reach it; where that is
   not practical, use source-scan tests that assert the two sides match.
2. **Mock Playwright harnesses (`stage2-mock-check.mjs`, `w1-mock-check.mjs`,
   `stage3-mock-check.mjs`, `phase4-check.mjs MODE=mock`) — run in CI on
   every push** (official Playwright image) and locally while iterating:
   scoped refresh behaviors, offline replay, two-tab coordination, status
   blocks. Mock mode synthesizes events; no real mailbox involved;
   screenshots to `docs/local/screenshots/`. (`settings-check.mjs` sits
   outside this net — production build + reachable sidecar — so WPs touching
   Settings surfaces pair a CI mock harness with a real check.)
3. **Real harnesses (live sidecar + TB):** `real-check.mjs` must stay green
   across every WP — contract preservation is the point of Tier 4. Per-WP
   live checks for latency/richness assertions are documented in
   `docs/local/` rather than committed where they'd imply CI expectations.

Order per WP: `npx vue-tsc --noEmit` → `vite build` → vitest → mock dev
server + level 2 → deploy (image rebuild for sidecar changes) → level 3.
Addon-touching WPs additionally: addon install → TB restart → recreate both
sidecars → re-run level 3.

## Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| Journal port diverges from upstream (license/API drift) | MIT port, keep the wrapper thin; fallback-to-poll is the default path, journal is an enhancement. |
| Event storm after journal lands (previously 60 s-throttled) | Sidecar coalesces journal bursts into ≤1 broadcast per interval; SPA refresh stays debounced (`scheduleRefresh`). |
| `startDate` sync breaks silently during 4.4 refactor | Enforced by the vitest sync test (level 1), not by comment discipline. |
| Scoped flush misses a key shape → stale reads | `flushWhere` predicate tests; on unknown scope, fall back to whole-tool flush (current behavior). |
| Rich push leaks subjects to lock screens | Opt-in per subscription, default count-only; payload builder drops rich fields unless the record asks. |
| Offline cache bloat or stale bodies | Hard entry cap + LRU; flush on W1 writes; opt-in setting with a documented privacy note. |
| Multi-tab leader split-brain (two EventSources) | Heartbeat election with deterministic tiebreak; at worst a redundant connection, never lost events. |
| Addon-side changes stranded by a missed sidecar recreation | Fallback mode keeps the old behavior working; the deployment note in 4.1 is a checklist item, and `AGENTS.md` already owns the gotcha. |

## Open questions

- 4.1: upstream the journal into commonpost's tool surface, or ship a
  sibling experiment endpoint? (Recommend: upstream first.)
  **RESOLVED FOR THIS TIER (owner decision 2026-11-25, fallback-only):
  the addon-side port is DEFERRED** — the sidecar journal client landed
  with automatic fallback (probe → absent is cached for the process
  lifetime; today's 60 s poll continues; `hello` gains `journal: true`
  only when live). The pending port step (patch-against-0.26.1 +
  install checklist) lives in `docs/local/ops-notes-tier4.md`.
- 4.1: reconciliation tick once the journal works — 5 min, or drop the poll
  and trust reconnect replay? (Landed: 5 min while the journal is live,
  60 s otherwise.)
- 4.2: is the per-account probe intermediate worth building at all if 4.1 is
  near, or is it a throwaway? **RESOLVED (owner decision 2026-11-25):
  SKIPPED** — owner usage (occasional sessions + manual Sync now) makes
  it unnecessary; the plan's own open question flagged it as a possible
  throwaway once 4.1 exists. Real scopes ship journal-ready instead
  (flushWhere + the `changed` payload), exercised in vitest + the mock
  harness with synthetic scoped events.
- 4.3: desktop-only deep links, or phone cold-start routing too? (Affects
  Tier 2 routing design.)
- 4.5: acceptable on shared computers, or should the opt-in default differ
  by platform?
- 4.6: is selection/read-state sync wanted, or does it fight the "register
  consulted independently" model?
- 4.7: should poll degradation rise above a quiet agate line (folio pill
  state), or is Settings-only honest enough?
