# DESIGN.md — the Talaria design contract

The design language is **"The Registrar, second edition"** (2026-11-30, the
Mailflare uplift): the register **discipline** keeps governing behavior —
honesty, pending vocabulary, probe-gated writes, one solid primary per
surface — while the **skin and voice** move to a modern elevation world.
The mailbox is still a record you consult, never amend; it just no longer
dresses like one. Every surface answers "what does the record say?" with
product-grade craft: an elevated panel on a canvas ground, room to breathe,
natural motion, plain copy.

Tokens and rules live in `spa/src/style.css`; this file is the contract they
implement. When touching UI, work *with* these rules, and update both
together.

## Posture

- **Record, not inbox.** The list is the record of what arrived; the reader
  is the record of one message. Messages are messages; the reading pane is
  the reader. The metaphor stays in *code and docs*, never in UI copy.
- **Write actions confirm quietly.** Organize results confirm as small
  toasts (undo slips) — never dialogs unless irreversible-ish (discard
  draft, close unsaved composer). A batch of *reversible* moves (the filter
  run, mark-all) is also a slip: one explicit click on a control that names
  scope and count. Reads are optimistic (the opened row paints read
  instantly, rolls back if the open is abandoned) and can be turned off
  globally or per account (Settings → mark-as-read-on-open).
  Rapid actions queue instead of dropping: every write applies its
  optimistic change immediately and its backend round-trip runs on a FIFO
  write queue (`mail.pendingWrites` counts the in-flight tail; 2026-12
  polish, bug A1). After the open message moves away the selection
  ADVANCES to the configured neighbour (Settings → Reading & mail →
  "After moving or deleting", default next; bug A2). Flag/read writes
  carry Undo slips too, and `z` replays the most recent one while it
  lives. Delete in Trash/Junk names the honest remedy ("empty the folder")
  instead of failing silently.
- **Honesty over polish.** Loading, empty, error and truncation states say
  what is true ("Draft saved" = the addon accepted it, not IMAP-durable;
  the composer says so). A state that can't be verified is labeled as not
  verified. The copy is plain product voice: "Loading…", "No results",
  "Select a message to read". Stale reads NAME themselves: a bridge-down
  window answers from the sidecar's last-good cache under a quiet
  "Showing saved data from HH:MM" strip (below the session and degraded
  banners). A failed page-append keeps `hasMore` and offers an inline
  "Couldn't load more · Retry" footer row instead of ending the list. A
  scope/query change scrolls the register to the top and never diffs
  arrivals across different queries (same-key refreshes keep the banner).
- **Pending states are earned, rhythmic, and quiet (loading vocabulary,
  2026-11-27).** One small vocabulary serves every fetch surface: skeleton
  blocks (`.skeleton`) cut to mirror the surface's REAL row rhythm —
  register rows as meta lines, the rail tree with its indent, the contact
  card as its meta grid — and inline pending lines (`.pending-line`,
  role="status"). Never spinners, never progress guesses. The one decision
  lives in `composables/pending.ts`: **nothing appears before ~300 ms** — a
  fast answer never flickers a skeleton, a slow sidecar or IMAP walk earns
  one, and the flag drops the moment the fetch settles. During a re-file
  the stale page stays visible (the pending line carries the news); a
  waiting inline part (`data-cid-loading`) reads as arriving, never as the
  final "could not be recovered" look. `prefers-reduced-motion` collapses
  every pulse to a static block. Connection state surfaces in the header
  chip (one shared probe, `composables/connectionHealth.ts`); an expired
  access-gate session is named honestly — the "Session expired" banner
  offers the open-a-new-tab remedy (`stores/connection.ts`).
- **Send & delete are probe-gated affordances (Tier 1, owner decision
  2026-11-24; gates flipped live 2026-11-25, Tier 3 WP 3.6/3.7).** The seam
  carries the methods, but every affordance renders only where the
  `tools/list` probe lists the tool — a rolled-back gate means no Send
  button again, while delete keeps riding the always-enabled
  `updateMessage { trash }` (its rollback switch is the SPA-side flag).
  Send is honest ("Sending… / Sent · HH:MM / failed — reason"), deletes
  are Trash-semantics with an Undo slip, and permanence (empty Trash/Junk)
  stays behind the app's one dialog. Assertions live in
  `backend-seam.spec.ts` + the harnesses.
- **Composer sanitizer policy (WP 5.2).** Draft bodies may carry
  `data:image/*` sources — inline images are message content and do not
  phone home. Remote `http(s)` image sources stay forbidden in the
  composer, and the draft-reopen sanitizer keeps `data:image/*` instead
  of stripping all images. Anchors keep the reader's
  `/^(?:https?|mailto):/i` discipline — no `javascript:`, no `data:`
  hrefs. WP 5.3: a plain-text draft stores escaped text verbatim; the
  format locks at first save.
- **Mail bodies render as the sender built them — inside the gate
  (owner feedback item 8, 2026-11-26).** The reader's sanitizer keeps
  inline `style` attributes, but sanitizes their CONTENT: dangerous
  declarations (`expression()`, `javascript:`/non-http(s) `url()`
  targets, `-moz-binding`, `behavior`, `position: fixed/absolute`
  overlays) are stripped declaration-wise; safe design CSS survives.
  `<style>` tags, scripts, event handlers, forms and `srcset` stay
  dead, exactly as before. Classic email-table attributes
  (`bgcolor`, `width`, `height`, `align`, `valign`, `border`,
  `cellpadding`, `cellspacing`) pass. A body built from tables — the
  classic newsletter/notification design — escapes the 68ch prose
  measure (`.register-prose.prose-wide`); text mails keep the reading
  width. Remote images stay consent-gated with the per-sender-domain
  whitelist (see the Privacy posture below).

- **Privacy is consent-first (owner decision, feedback item 7,
  2026-11-26).** Remote images are stripped by default. Per record, the
  reader offers "Load images" (this message, this session) and "Always
  allow from <sender's domain>" — the whitelist remembers a sender
  (lowercased, exact domain match only: a parent never covers its
  subdomains, no wildcards). Tracked pixels from whitelisted senders
  WILL load; the copy says so, and Settings → Privacy lists the entries
  for removal. Tracking-pixel-sized images stay stripped regardless.
- **The rail is a classic folder tree (owner feedback items 1–4,
  2026-11-26).** Selecting an account lands the register on its INBOX
  (the URL carries the scope; a reload restores it). Folders sort by
  the classic priority — inbox, drafts, sent, outbox, archive — then
  custom folders alphabetically, then junk and trash LAST as ordinary,
  muted rows: the separate "Discarded" section is gone (the WP 1.7
  behavioral protections stay — no batch select / no match-all / no
  single-message delete in those scopes). Layout: fixed header areas,
  the folder area scrolls on its own (`flex-1 min-h-0`), searches,
  agenda and footer stay pinned below — a long folder list never pushes
  them into the page scroll. The rail's right column pair means ONE
  thing per column everywhere (round 2 finding 6c): totals in meta
  ink, then a "·", then the working unread number in primary — the same
  format on account rows and folder rows.
- **Per-account preferences are local on this device (Settings →
  Accounts).** A display-name override, a hue pin, a provider-glyph
  choice and a per-account mark-as-read-on-open ride in the settings
  snapshot's `accounts` map — client-side only, absent account = full
  defaults; the copy says "stored on this device" because the sidecar
  keeps no per-account settings.

## Elevation & radius (second edition)

- **The canvas ground.** The app sits on `--color-canvas` — near-white in
  the light identity (`#f5f7fb`; dark `#0b1220`), just deep enough that
  the white panels read as plates. The faint corner tints ("quiet drift")
  breathe on the canvas, never on panels.
- **Panels are the working surfaces.** Rail, register, reader, composer,
  settings sections are `.talaria-panel`s (or the `TalariaPanel`
  primitive): white plates with a 1px hairline border, radius
  `--panel-radius` (1.25rem), and a soft ambient shadow (`--panel-shadow`).
  Panels never nest more than one level — inside a panel, separation is
  spacing first: **register rows separate by whitespace, never by rules**;
  hairline rules survive only where data genuinely stacks (field stacks,
  the composer's footer, attachment inventories).
- **The radius scale:** fields 0.5rem (`--radius-field`), menus and
  dropdowns 0.75rem (`--radius-box`), buttons 0.625rem
  (`--radius-button`), panels 1.25rem (`--panel-radius`), pills full.
  The 0.25rem-everywhere rule is retired.
- **Shadows lift, never decorate.** One soft ambient shadow per panel and
  one stronger lift for floating surfaces (menus, composer); nothing else
  casts shadow.

## Surfaces

| Class | Role |
| --- | --- |
| `.talaria-panel` | The elevated working surface (canvas world; see Elevation) — `TalariaPanel.vue` is its component voice |
| `.record-sheet` | The reader/composer surface inside its panel (base-100 + sheet shadow) |
| `.register-row` | One register row; rhythm via `--row-pad-y` (0.75rem comfortable / 0.25rem compact) |
| `.agate` | Small tabular meta line — **12px floor** (11.5px retired), tabular-nums, 66% ink |
| `.initial-avatar` | The hue-tinted identity disc (`InitialAvatar.vue`) — rows, thread cards, reader meta, contacts; consumes `--acct-*` |
| `LogoMark.vue` | The identity mark (owner artwork, 2026-12-06): the geometric wing over the blue ground-shadow, inline SVG with theme-variable fills (`--mark-navy/sky/…` — dark overrides in the identity themes). Also favicon.svg + the rendered PWA/apple-touch set |
| `.unread-dot` | The accent-colored mark — always paired with heavier ink, never color alone |
| `.account-chip` | Per-account hue chip (6 stable hues mapped to semantic tokens) |
| `.account-letter` | The account's letter avatar — initial on the hue tint. Provider marks (`provider-*` in IconGlyph) are drawn SVG in the same 24×24/1.6-stroke discipline: bundled, monochrome `currentColor`, never fetched favicons (zero external requests) |
| `.register-prose` | Reading typography (Golos Text, 15.5px/1.65 default — scaleable S/M/L via the `--register-prose-size` setting; the register and meta never scale), measure `min(68ch, 34em)` — table-mail bodies escape the measure (`.prose-wide`) |
| `.marginalia` | Undo/toast slips (220ms rise+fade) |
| `.tag-chip` | A tag as a quiet SOLID chip — tint + ink (the badge rule) |
| `.pending-line` | Inline loading line — delayed ≥300 ms, never inside the fast-answer window |
| `.skeleton` | Pending shape — mirrors the surface's row rhythm, pulse collapses under reduced motion |
| `.route-loading-bar` | Indeterminate accent sweep for slow navigations (hidden under reduced motion) |
| `.flip-step` / `.arrive-step` | Motion: eased surface/page entries (220/260ms on `--ease-product`) — the steps() language is retired, class names survive |

## Color

daisyUI 5 semantic tokens on Tailwind v4. Components speak only semantic
classes (`base-100/200/300`, `base-content`, `primary`, `accent`, …) so the
37-theme system restyles everything with no component change. No raw hex in
components, no `dark:` variants — theming is a token remap.

- **Talaria Day / Talaria Night** are the identity themes: deep blue
  `#0a6ce0` primary (white-on-primary ≥ 4.5:1), bright blue `#0a84ff`
  accent (unread marks, the route bar), cool blue grounds.
- **Blue is the working color.** Rulings between data rows (inside panels)
  are `border-base-300`. Red survives only as `error` — reserved, never
  decorative.
- **Solid primary fills exactly ONE thing per surface (review
  2026-11-28).** In the app chrome that is the compose entry; inside a
  form or menu it is the one affirmative action (Send, Save draft, Keep,
  Create). Everything else that is merely *active* — filter toggles,
  active tag chips, chosen radio cards, selected rows and nav — speaks in
  tint (`bg-primary/10`) plus heavier ink, and where the surface has room,
  a quiet 2 px left rule (`.active-rule`, a 55% primary mix). Selection is
  never a gray fill: **selection answers "where am I?" in color.** A solid
  primary ring stays reserved for `:focus-visible` and the drop target.
- **Ink floors (review 2026-11-28; re-pinned for the second edition).**
  Meta TEXT sits at ≥ `text-base-content/65` — from the 12px floor up,
  anything below fails AA on the light grounds (measured: /55 ≈ 3.6:1,
  /60 ≈ 4.2:1, /65 ≈ 4.8:1; pinned by `tests/contrast-floor.spec.ts`
  against the theme tokens AND the canvas). Icons may stay at /55 — the
  floor is for text.
- The canvas is never flat: two faint corner tints ("quiet drift"),
  colored by the active theme.

## Type & space

- **Archivo Variable** for UI, **Golos Text Variable** for reading.
- **Base 15px UI** (14px retired), 15.5px reading, **meta floor 12px**
  (11.5px agate retired). The hierarchy leads: a register row's SENDER is
  14px medium (semibold when unread), SUBJECT 14px (semibold when unread),
  preview 12.5px; screen titles ("All mail", "Contacts", "Agenda",
  "Settings") 20px semibold; section headings 12px semibold caps at the
  ink floor (visible, never whisper). The reader's subject is 24px.
  (Sizes land per-surface as the phases rebuild them; the tokens lead.)
- **The prose measure is `min(68ch, 34em)`** (composer: `min(72ch,
  36em)`). In Golos Text `ch` is the width of "0", so a bare `68ch`
  renders ~80-character lines — the em arm is the honest ~64–68
  characters.
- Spacing rhythm: panels sit in a 12–16px gutter on the canvas; inside a
  panel, more space above a heading than below it; tight groups, generous
  separation.

## Motion

One vocabulary of natural eases — `--ease-product`
(`cubic-bezier(0.2, 0.8, 0.2, 1)`), fast start, gentle landing:

- **160ms** (`--dur-hover`): hover states, color and tint changes.
- **220ms** (`--dur-surface`): sheets, menus, dialogs (fade + rise 6px +
  scale 0.97→1), undo slips.
- **260ms** (`--dur-page`): page/pane content entries (fade + 4px rise).
- The **route loading bar** (`.route-loading-bar`) covers navigations that
  outrun the answer-already-there window.
- The **arrival banner** floats sticky inside the register scroller — it
  takes no flow height (mount/unmount never shifts the reading position;
  the tier2 `2.11.scrollPreserved` anchor gate pins this) and clears
  itself when the user scrolls back to the top.
- The **skeleton pulse** (1.4s loop) stays the one deliberate ambient
  motion — part of the pending vocabulary, earned only past the 300ms
  window.
- `prefers-reduced-motion` collapses ALL of it to opacity (the route bar
  hides entirely).

The steps() page-turn language is retired.

## Components (the primitive layer)

`spa/src/components/ui/` holds the dumb, typed primitives every surface
consumes — no stores, no fetching: `TalariaPanel` (elevated surface),
`SectionHeading` (12px caps), `FieldRow` (label + control + hint),
`IconButton` (icon-only with the aria-label + title + touch-target floor
built in), `Toolbar` (action row), `ToolbarOverflow` (kebab on the shared
`v-dismiss` directive), `StatusBadge` (tint+ink chip), `EmptyState`
(designed empty state), `InitialAvatar` (hue-tinted identity disc). New
surfaces speak through these before reaching for one-off classes.

## Accessibility floor

- Unread is never color-only (dot + semibold ink).
- Focus-visible: 2px primary outline, 2px offset.
- Touch targets: quiet icon controls carry a `.touch-target` ring —
  visually unchanged, ≥44 px hit area (`style.css`); the register stays
  quiet, the thumb gets a real target.
- Every icon-only control carries an `aria-label` (+ `title` — both,
  always); the register list is a `listbox` (`role=option` rows), the view
  switcher a `tablist`.
- **Floating surfaces share one dismissal (review round 2, 2026-11-28).**
  Every dropdown and popover — theme picker, Filter disclosure, date-range,
  list-mode menu, move/tag pickers, search-operators help, save-search, the
  digest slip, the record actions menu, the toolbar kebab — closes on an
  outside pointerdown, on Escape (focus returns to the trigger; the panel
  yields to the overlays that own the keyboard first: composer, palette,
  shortcuts, rail drawer, phone reader), and on a view or scope change. One
  directive, `composables/dismiss.ts`, owns this — no component rolls its
  own close logic. The rail's inline create forms (virtual folder,
  subfolder) follow the same contract and additionally die on navigation.
- **Icon-only is the default for unambiguous controls (owner feedback
  item 5, 2026-11-26).** When a drawn glyph names the control, it
  renders icon-only (with `aria-label` + `title` — both, always).
  Visible text is reserved for controls whose icon alone would be
  ambiguous or whose label carries required information: the compose
  entry ("New"), Send and Save draft, the match-all control's
  scope+count (WP 4.5's contract), search-operators help, active
  values (date-range label, tag chips), and pure navigation rows.
  2026-12 polish additions to the visible-text side: the body-search
  toggle is a labelled list-head chip while a query is active ("Search
  message bodies", `aria-pressed`), and the reader's empty state keeps
  a bare header row (no ghost toolbar buttons — a skeleton that lies
  about affordances is worse than empty space). Row hover actions pin
  to the TOP line's right side, swapping with the timestamp (160 ms
  fade on `--ease-product`) — never over the subject. The header stays
  lean: no posture badge (Diagnostics owns the capability story), one
  Settings entry per breakpoint, ⌘K/Ctrl K per platform. The register
  metaphor stays in code and docs — never in UI copy (pinned by
  `tests/ui-copy.spec.ts`).
- Print isolates the reader: chrome drops away (`print:hidden`,
  dedicated print rules).
