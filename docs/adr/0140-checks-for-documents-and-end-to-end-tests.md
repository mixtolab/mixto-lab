# 0140. Checks of the documents and the walks

Date: 2026-11-24. Status: in main, not reviewed. Another pending item, track (b) of the maintenance pass between
F1 and F2. The issue asks for it; what is marked as a proposal was not asked for.

## What was decided

Each class of minor ones that can be looked at with a script has its own in `scripts/`, with its `node:test`
test that runs it over the real repo. They enter the check through the "Guiones" step
(`node --test scripts/*.test.mjs deploy/*.test.mjs`), without touching `ci.yml` or `package.json`. Each one goes
red, naming file and line, and also goes red when it cannot look.

### K6c: the ADR index (`scripts/check-adr-index.mjs`)

- Each `docs/adr/NNNN-tema.md` has a row in `docs/adr/README.md`, and each row a file. The rows carry no links:
  they are compared by number, and a number repeated in two files or in two rows goes red.
- It cannot look, and goes red: the folder or the index cannot be read; there is no table, header or rows; a
  row is not understood, is left outside the table or lost the bar at the start; in the folder there is
  something that is not `README.md` or `NNNN-tema.md`; there is no ADR.
- A proposal: the label of the third column for what comes out of a pass is `Pasada, #<issue>`.

### K6b: what the living guides name (`scripts/check-guides.mjs`)

- Living guides: `docs/installation.md`, `docs/deployment/` and `docs/connectors/` (those of the issue), plus
  two (a proposal): `README.md`, which is the first thing whoever arrives reads and says how to install and
  test, and `docs/security/key-inventory.md`, which whoever installs uses to know which keys there are. Left out
  are the ADRs and the logbook (they tell what happened), the internal log and `docs/templates/` (they name what
  does not exist yet) and the rest of `docs/security/`, the measurements and the goals (records of a review or of
  a measure).
- It looks at names, only those written as code, and at relative links (not their anchors). A path is what
  starts with `apps/`, `packages/`, `deploy/`, `scripts/`, `docs/` or `.github/`; names that are loose or
  relative to a connector's folder (`manifest.ts`, `testing/harness.ts`) are not looked at, because they do not
  say which folder they are from. A command is a `pnpm <guion>`; what goes after `exec` and pnpm's own orders
  are not looked at, and flags are skipped (of those that take a value only `--filter` is known; another one
  would give one warning too many, not one too few). A variable is a name in capitals with an underscore, and it
  exists if it shows up in `apps/`, `packages/`, `deploy/`, `scripts/` or `.github/`, without counting the
  comments of JavaScript and TypeScript, the tests, the `.md`, the `.env.example` (they are documentation: a
  variable that is only left there is no longer read) or the script itself. It does not open the `.env` either,
  or look at what the walks and an installation leave: they have secrets or are only in some copies.
- The paths that an installation or a build create go in `GENERADOS` and are not looked for on disk: that way the
  result does not change according to whether the copy was already built. A test compares that list with
  `.gitignore`.
- `EXCEPCIONES` goes per guide, with a reason; one that no guide uses any more goes red.
- It cannot look, and goes red: a guide, a code file or a `package.json` that cannot be read; an empty guides
  folder; a code block or quote left unclosed; no name of one of the classes.

### K4: each screen with its walk (`scripts/check-page-walks.mjs`)

- A screen is a `page.tsx` of `apps/web/src/app`. A walk opens it if it navigates to its address or checks it
  (`goto`, `waitForURL`, `toHaveURL`), in the `.spec.ts` or in a support function it calls. A comment, a loose
  text or a `.not.toHaveURL` do not count.
- The address is read from the text, the template, the regular expression or the constant. What is built at run
  time holds as any segment, and a path belongs only to the most precise screen, as in Next. A regular
  expression has to reach the end of the address: `/\/login/` does not open `/login/link`. A variable that
  arrives at run time (an invitation link) and a click without checking the address are not seen: they go to the
  exceptions. It is on purpose: doubt goes red.
- **Phone** (a proposal: 480 px wide or less): the visit that happens where a `test.use({ viewport })` or a
  `setViewportSize` of that width is in effect counts; in a support function, the width of where it is called
  from. Each screen with a walk also needs one on phone. The check looks that it opens, not that it looks good:
  each walk states that.
- Assumption: the width is that of the written scope of `test.use` or `setViewportSize`. A page of a
  hand-built context (`browser.newContext()`) inside that scope can have another width and count as phone all
  the same. If it happens, the error is one green too many; it touches no data.
- A screen in `sinRecorrido` is not looked at on phone either, even if a walk opens it without that being
  readable.
- The exceptions are in `apps/web/e2e/sin-recorrido.json`, in two lists (`sinRecorrido` and `sinTelefono`), with
  their reason. One for a screen that does not exist or that already has a walk goes red. Being in `sinTelefono`
  does not excuse from having a walk.
- It cannot look, and goes red: there are no screens or walks; a file cannot be read; its braces or parentheses
  do not match; the width is not a written number, or the `test.use` uses a device (`devices`) that cannot be
  read; the list is missing or does not have its shape.
- On coming in it marked nine screens: four stay in `sinRecorrido` (three are opened without that being readable
  and `/w/[slug]/settings` only redirects and no walk opens it) and five in `sinTelefono`. No new walk was
  written.

## For the tasks that follow

- A new screen comes in with its walk, also on phone, or with its reason in the list.
- K4 looks that the screen opens. That a flow is walked whole (paging, a notice, the keyboard) is still the
  review's business.

- K6b does not read sentences: a document that describes badly a name that does exist is still the review's
  business. A variable that is only left in a comment of a `.yml`, of a `Dockerfile` or of a console script
  counts as existing.
- Since this is in main, a branch that brings an ADR without its row goes red in the "Guiones" step.
- The order of the rows is not checked: today 0118 goes before 0115, and the branches that run at once add rows
  at the end.
