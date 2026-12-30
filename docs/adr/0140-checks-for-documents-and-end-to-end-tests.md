# 0140. Checks of the documents and the walks

Phase and task: Pass

Date: 2026-11-24. Status: in main, not reviewed. Another pending item, track (b) of the F1–F2
maintenance pass. The issue asks for it; anything marked as a proposal was not requested.

## What was decided

Each scriptable class of minor findings has its own script in `scripts/`, with a `node:test` running it
over the real repo. They enter the check via the "Guiones" step
(`node --test scripts/*.test.mjs deploy/*.test.mjs`), without touching `ci.yml` or `package.json`. Each
goes red naming file and line, and also when it cannot look.

### K6c: the ADR index (`scripts/check-adr-index.mjs`)

- Each `docs/adr/NNNN-tema.md` has a row in `docs/adr/README.md`, and each row a file. Rows carry no
  links: they are compared by number, and a number repeated across two files or rows goes red.
- Cannot look, goes red: unreadable folder or index; no table, header or rows; a row not understood,
  outside the table or missing its leading bar; anything in the folder besides `README.md` or
  `NNNN-tema.md`; no ADRs.
- Proposal: the third-column label for pass items is `Pasada, #<issue>`.

### K6b: what the living guides name (`scripts/check-guides.mjs`)

- Living guides: `docs/installation.md`, `docs/deployment/` and `docs/connectors/` (the issue's), plus
  two (a proposal): `README.md`, what newcomers read first, which says how to install and test, and
  `docs/security/key-inventory.md`, which installers use to know which keys exist. Excluded: the ADRs
  and logbook (they narrate what happened), the internal log and `docs/templates/` (they name things not
  yet existing) and the rest of `docs/security/`, measurements and goals (review or measurement
  records).
- It checks names, only those written as code, and relative links (not anchors). A path starts with
  `apps/`, `packages/`, `deploy/`, `scripts/`, `docs/` or `.github/`; bare or connector-folder-relative
  names (`manifest.ts`, `testing/harness.ts`) are skipped, as they do not say their folder. A command is
  a `pnpm <guion>`; what follows `exec` and pnpm's own commands are skipped, as are flags (only
  `--filter` is known to take a value; another would give one extra warning, not one fewer). A variable
  is an uppercase name with an underscore, and it exists if found in `apps/`, `packages/`, `deploy/`,
  `scripts/` or `.github/`, excluding JavaScript and TypeScript comments, tests, `.md`, `.env.example`
  (documentation: a variable left only there is no longer read) and the script itself. It does not open
  `.env`, or check what walkthroughs and installations leave: they hold secrets or exist only in some
  copies.
- Paths created by installation or build go in `GENERADOS` and are not looked up on disk, so results do
  not depend on whether the copy was built. A test compares the list with `.gitignore`.
- `EXCEPCIONES` is per guide, with a reason; one no longer used by any guide goes red.
- Cannot look, goes red: an unreadable guide, code file or `package.json`; an empty guides folder; an
  unclosed code block or quote; no name of one of the classes.

### K4: each screen with its walk (`scripts/check-page-walks.mjs`)

- A screen is a `page.tsx` in `apps/web/src/app`. A walkthrough opens it if it navigates to or checks
  its address (`goto`, `waitForURL`, `toHaveURL`), in the `.spec.ts` or a support function it calls.
  Comments, loose text and `.not.toHaveURL` do not count.
- The address is read from string, template, regular expression or constant. Runtime-built parts match
  any segment, and a path belongs only to the most specific screen, as in Next. A regular expression
  must reach the address end: `/\/login/` does not open `/login/link`. A runtime variable (an invitation
  link) and a click without an address check are not seen: they go to the exceptions. Deliberate: doubt
  goes red.
- **Phone** (a proposal: 480 px wide or less): a visit counts when a `test.use({ viewport })` or
  `setViewportSize` of that width is in effect; in a support function, the caller's width. Every screen
  with a walkthrough also needs a phone one. The check verifies it opens, not that it looks good: each
  walkthrough states that.
- Assumption: the width is that of the textual scope of `test.use` or `setViewportSize`. A page from a
  manual context (`browser.newContext()`) inside that scope may have another width and still count as
  phone. Then the error is one spurious green; no data touched.
- A screen in `sinRecorrido` is not checked on phone either, even if a walkthrough opens it unreadably.
- The exceptions are in `apps/web/e2e/sin-recorrido.json`, in two lists (`sinRecorrido` and
  `sinTelefono`), each with a reason. An entry for a nonexistent screen or one already walked goes red.
  Being in `sinTelefono` does not excuse lacking a walkthrough.
- Cannot look, goes red: no screens or walkthroughs; an unreadable file; mismatched braces or
  parentheses; a width that is not a literal number, or a `test.use` using an unreadable device
  (`devices`); a missing or malformed list.
- On arrival it flagged nine screens: four stay in `sinRecorrido` (three are opened unreadably and
  `/w/[slug]/settings` only redirects, with no walkthrough) and five in `sinTelefono`. No new
  walkthrough was written.

## For the tasks that follow

- A new screen arrives with its walkthrough, phone included, or its reason in the list.
- K4 checks that the screen opens. Whether a whole flow is exercised (paging, a notice, keyboard)
  remains review's job.

- K6b does not read sentences: a document misdescribing an existing name remains review's job. A
  variable left only in a `.yml`, `Dockerfile` or console script comment counts as existing.
- Once this is in main, a branch adding an ADR without its row goes red in the "Guiones" step.
- Row order is not checked: today 0118 precedes 0115, and concurrent branches append rows at the end.
