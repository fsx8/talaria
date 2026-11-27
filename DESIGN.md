# DESIGN.md — the Talaria design contract

The design language is **"The Registrar"**: the mailbox as a bound register
you consult — never amend. Every screen answers "what does the record say?",
not "what can I do?". Read/triage actions are quiet; write actions confirm
in marginalia; nothing ever destroys.

Tokens and rules live in `spa/src/style.css`; this file is the contract they
implement. When touching UI, work *with* these rules, and update both
together.

## Posture

- **Register, not inbox.** The list is a register page (rows, rulings,
  agate columns). Messages are *entries*; the reader is a *record sheet*.
- **Write actions are marginalia.** Organize results confirm as small
  toasts (marginalia slips) — never dialogs unless irreversible-ish
  (discard draft, close unsaved composer). A batch of *reversible*
  moves (WP 4.2's filter run, WP 4.5's mark-all) is also marginalia:
  one explicit click on a control that names scope and count.
- **Honesty over polish.** Loading, empty, error and truncation states say
  what is true ("Draft saved" = the addon accepted it, not IMAP-durable;
  the composer says so). A state that can't be verified is labeled as not
  verified.
- **Pending states are earned, rhythmic, and quiet (loading vocabulary,
  2026-11-27).** One small vocabulary serves every fetch surface: skeleton
  blocks (`.skeleton`) cut to mirror the surface's REAL row rhythm —
  register rows as agate lines, the rail tree with its indent, the
  contact card as its meta grid — and inline agate pending lines
  (`.pending-line`, "Consulting the register…", role="status"). Never
  spinners, never progress guesses. The one decision lives in
  `composables/pending.ts`: **nothing appears before ~300 ms** — a fast
  answer never flickers a skeleton, a slow sidecar or IMAP walk earns one,
  and the flag drops the moment the fetch settles. During a re-file the
  stale page stays visible (the pending line carries the news); a waiting
  inline part (`data-cid-loading`) reads as arriving, never as the final
  "could not be recovered" look. `prefers-reduced-motion` collapses every
  pulse to a static block.
- **Send & delete are probe-gated affordances (Tier 1, owner decision
  2026-11-24; gates flipped live 2026-11-25, Tier 3 WP 3.6/3.7).** The old
  "no send, no delete" invariant is rewritten: the seam carries the
  methods, but every affordance renders only where the `tools/list` probe
  lists the tool — a rolled-back gate means no Send button again, while
  delete keeps riding the always-enabled `updateMessage { trash }` (its
  rollback switch is the SPA-side flag). Send is marginalia-honest
  ("Sending… / Sent · HH:MM / failed — reason"), deletes are
  Trash-semantics with an Undo slip, and permanence (empty Trash/Junk)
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
  them into the page scroll.

## Surfaces

| Class | Role |
| --- | --- |
| `.record-sheet` | The lifted paper of reader/composer (base-100 + sheet shadow) |
| `.register-row` | One register page row; rhythm via `--row-pad-y` (density) |
| `.agate` | Small tabular meta line (11.5px, tabular-nums, 66% ink) |
| `.masthead-rule` | The 2px accent rule under the wordmark |
| `.unread-dot` | The accent-colored mark — always paired with heavier ink, never color alone |
| `.account-chip` | Per-account hue chip (6 stable hues mapped to semantic tokens) |
| `.register-prose` | Reading typography (Golos Text, 15.5px/1.65 default — scaleable S/M/L via the `--register-prose-size` setting, WP 2.23; the register and agate never scale), max 68ch — table-mail bodies escape the measure (`.prose-wide`, item 8) |
| `.marginalia` | Toast slips (180ms rise) |
| `.pending-line` | Inline agate loading line — delayed ≥300 ms, never inside the fast-answer window |
| `.skeleton` | Pending shape — mirrors the surface's row rhythm, pulse collapses under reduced motion |
| `.flip-step` / `.arrive-step` | Motion: ≤120 ms two-frame steps, no long eases |

## Color

daisyUI 5 semantic tokens on Tailwind v4. Components speak only semantic
classes (`base-100/200/300`, `base-content`, `primary`, `accent`, …) so the
37-theme system restyles everything with no component change.

- **Talaria Day / Talaria Night** are the identity themes: deep blue
  `#0a6ce0` primary (white-on-primary ≥ 4.5:1), bright blue `#0a84ff`
  accent (masthead rule + unread marks), cool blue-paper grounds.
- **Blue is the working color.** Rulings between data rows are
  `border-base-300`. Red survives only as `error` (and the light theme's
  paper drift), reserved — never decorative.
- The app ground is never flat: two faint corner tints ("quiet drift"),
  colored by the active theme.

## Type & space

- **Archivo Variable** for UI, **Golos Text Variable** for reading.
- Base 14px UI, 15.5px reading; agate for meta.
- Radii are sharp (`0.25rem` everywhere) — a printed register, not an app
  card farm. Shadows exist to lift sheets, not to decorate.

## Motion

Two-frame steps, ≤120 ms, `steps(2, end)` — page turns, not physics.
Reduced-motion collapses to opacity (see `prefers-reduced-motion` block).

The skeleton pulse is the one deliberate exception to "no long eases": a
1.4 s opacity loop so a waiting surface reads as alive. It is part of the
pending vocabulary (see "Honesty over polish" in Posture) — earned only
past the 300 ms window, and static under reduced motion.

## Accessibility floor

- Unread is never color-only (dot + semibold ink).
- Focus-visible: 2px primary outline, 2px offset.
- Touch targets: quiet icon controls carry a `.touch-target` ring —
  visually unchanged, ≥44 px hit area (`style.css`); the register stays
  agate-subtle, the thumb gets a real target.
- Every icon-only control carries an `aria-label`; the register list is a
  `listbox` (`role=option` rows), the view switcher a `tablist`.
- **Icon-only is the default for unambiguous controls (owner feedback
  item 5, 2026-11-26).** When a drawn glyph names the control, it
  renders icon-only (with `aria-label` + `title` — both, always).
  Visible text is reserved for controls whose icon alone would be
  ambiguous or whose label carries required information: the compose
  entry ("New"), Send and Save draft, the match-all control's
  scope+count (WP 4.5's contract), search-operators help, active
  values (date-range label, tag chips), and pure navigation rows.
- Print isolates the record sheet: chrome drops away (`print:hidden`,
  dedicated print rules).
