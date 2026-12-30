# 0136. Each API route asks for its permission: one declaration and a test that calls the route

Phase and task: Pass

Date: 2026-11-24. Status: accepted, reviewed. N4, permissions, maintenance pass before F2. It touches no
sensitive paths: these are new files in `apps/web/src/app/api/`, deliberately excluded by
`sensitive-routes.md`; it is exactly what the boundary review read by hand.

## What was decided

1. **A single declaration**, `apps/web/src/app/api/permisos.ts`. For each route (its folder under
   `src/app`) and method, the permissions required (`needs`) or sufficient alternatives (`either`, today
   only run history: `audit.view` or `query.edit`). Public ones go in a separate list, each with its
   reason and the test covering it. The app does not import this file.
2. **Routes are discovered on disk**: every `route.*` under `src/app`, actually imported, with its
   exported methods. It goes red (`declarationProblems`) on:
   - a route or a method not declared;
   - a declared one no longer existing;
   - one in both lists;
   - a workspace route without permission or recipe;
   - a public one without reason;
   - a route with `[slug]` declared public;
   - a read (`GET`), or a recipe naming no id, not saying whether its response includes workspace data
     (`shows`) or why not (`showsNothing`).
3. **The test calls the route** (`permisos.test.ts`) with the app, a test database and its recipe's
   request (`test-permisos-recetas.ts`: path params, `?`, body and success criteria). A route accepting
   several request forms (queries: dataset or ad hoc) has one recipe per form, each tested separately.
   It builds two workspaces with real services. Always: two connections, the catalog snapshot and a
   dataset with two versions and the owner's draft. Only if the recipe names them: half-uploaded and
   uploaded files with loaded table, a resource source with its table, and a long query with its run.
   Every name and datum carries its workspace's marker. For each route and method it requires:
   - **no session**: 401, no workspace markers;
   - **a person from another workspace** (owner of theirs): 404, no markers;
   - **that person in their own workspace, using the other's ids**: the ids the recipe names, in path or
     body, are crossed in every combination: singly, several together and all. Singly, one's own parent
     does not cover the other's child. Several together, two of the other's matching children do not
     slip through under one's own parent. All together, one's own child not matching the other's parent
     does not cover a service that fails to filter the parent. It must not succeed, and returns no
     markers or ids of the other. An id that only filters a list (`filters`) may succeed, empty;
   - **the other workspace's owner, with all their own**: what the recipe says, nothing of the first. So
     rejection with a crossed id is known to come from crossing, not a broken recipe. If the recipe says
     `shows` (lists and reads showing names), the response also carries its workspace's marker: an empty
     list does not pass as a filtering one. And that successful request in the other workspace changes
     nothing saved of the first, neither audit nor history: so a write not filtering by workspace shows
     up even if it names no id;
   - **a workspace member lacking the permission**, with all others: 403. With `either`, one permission
     from each alternative is removed, in every combination;
   - **a person with only that permission**: what the recipe says (if it answers in parts, it ends in
     `done`; with `shows: "always"`, it carries its workspace's marker. With `"owner"` this is required
     only of the owner: in history, `query.edit` alone sees only one's own, without a name);
   - **no rejected request changes saved data**: all tables with `workspace_id` are compared before and
     after, except audit and run history, which also record denials.
4. **The check tests itself** with invented routes never on disk: one not calling `can()`, one not
   filtering by workspace, one declaring a different permission, one succeeding with nothing from its
   workspace, one writing without filtering by workspace, one writing before checking permission and one
   letting through two of the other's matching ids. Each must report its route and what is missing. If
   the check stopped seeing that, the real-route test would prove nothing.
5. **Where it runs**: in `pnpm test` (a `*.test.ts` of `@mixto/web`), so the local check and `ci.yml`'s
   `test` step (with its Postgres) already run it. No other command needed.
6. **A route failing today** goes in `KNOWN_GAPS`, with its issue and the exact prefix of each failure.
   The test requires exactly those: a new failure, or a fixed route, turns it red and the entry is
   deleted. It is a dated patch (CLAUDE.md): the route fix goes in its issue.

## What is substituted, and why

Everything else is real: `handleApi`, `findMembership`, the services, `can()`, the database, the
materialization store, the cache in Postgres and the files on disk.

- **Session reading** (`getSession`): returns the case's person. Cookie and session have their tests in
  `server/auth/`, where another thread is working.
- **Configuration and database**: the test's.
- **Connector network**: resolves the `@mixto/connectors/testing` test source name.
- **The connector registry**: the test SQL source, the file one and an invented resource source. It uses
  the same hook as the walkthroughs (`__mixtoConnectorRegistry`).
- **A test role's permissions** (`findActor`): roles are fixed until F4, and no factory role is "only
  this permission" or "all but this one". The person is a real member with a test role key; `findActor`
  assigns the case's list. Factory roles are untouched.

## What is assumed, and what happens if it fails

- **That every service reads the actor via `@mixto/db`'s `findActor`** (today all of
  `apps/web/src/server/` do). If one read the member row another way, the case's person would have no
  permissions (their role key is not a factory one): the "only that permission" case goes red, not a
  false green.
- **That each object requested by id has its own workspace filter, or inherits it from one that does.**
  The test checks behavior, not code: if a service stops filtering but another read in the same request
  filters, the request still stays in the workspace and the test passes. Deliberately removing the
  dataset filter (`findRow` in `server/datasets.ts`) turned 8 route methods red; the other dataset ones
  have a second filter of their own.
- **That the workspace marker reaches the route's output.** A route leaking unmarked data (a bare
  number) is caught only by status: with a crossed id it must not succeed.
- **That the recipe does what the screen does.** If a recipe breaks, the owner of their own workspace
  does not get what `ok` says and the test reports it: never silently.

- **That no test takes over 30 seconds.** That is vitest's cap for each test building its two workspaces
  (`WORLD_TIMEOUT`), since with the whole suite at once they exceed the default five seconds. Nothing in
  the test waits on a deadline to proceed: background work is awaited with `localRunsIdle`, not the
  clock. The cap only cuts a hung test, red: never a false green.

None of these assumptions loses or corrupts data: the test database is deleted on finishing.

## What is left out, and why

- **Server actions and screens.** Not `route.ts` routes. They go through `getWorkspaceContext` and have
  their own tests.
- **Row policies, column classes and `sensitive_data.view`.** They decide which rows and columns a
  permitted user sees, not whether they get in. `data-access` and the engine cover them, listed in
  `sensitive-routes.md`.
- **The draft as a form of query** (`source: "draft"` in `run`, `estimate` and `jobs`). The two tested
  forms are the published dataset and ad hoc query. Drafts are per person; reading them by id is already
  crossed in the `draft` routes.
- **`shows` on reads not showing workspace names**: each says why in its recipe (`showsNothing`). They
  are a source's resource list (fixed table name), the draft (only query text), cache, catalog,
  comparison, long query and dataset uses (empty today). History requires it only of the owner:
  `query.edit` alone sees one's own, unnamed. All are still crossed by id, exposing nothing of the other
  workspace.
- **Cancelling a long query still queued or running.** Before the database snapshot the test waits for
  in-process ones to finish (`localRunsIdle`), so cancel sees a finished query. That route's permission
  failure is still seen (200, not 403). That it would also cancel a live one comes from reading
  `cancelQueryJob`, not the test.
- **What public routes guard** (the task secret, the provider-flow cookie). The tests named in each
  reason cover it.

## How a new route is added

1. Write the route. The test goes red: "not declared in permisos.ts".
2. Declare its permission in `permisos.ts`, or add it to the public ones with a reason.
3. Write its recipe in `test-permisos-recetas.ts`: a valid request and its response. If it names an
   object the world lacks, add it to `ID_KEYS` and `buildWorkspace`, with the workspace marker in its
   name or data. If it is a read or names no id, it states `shows`, and the world must build what it
   lists (with `world`, if the recipe does not name it), or states why it shows nothing of the workspace
   (`showsNothing`).
4. Run `pnpm --filter @mixto/web exec vitest run src/app/api/permisos.test.ts`.

## For the tasks that follow

- **F2 (pages, widgets, filters):** each new `app/api/` route arrives with its `permisos.ts` line and
  recipe. If a page adds data limiting access (seeing only certain pages), the recipe takes a person
  with the permission but without that access, and the case is added to `checkRoute`.
- **F4 (custom roles):** real custom roles saved in the workspace replace the `findActor` substitution.
  The test stays.
- **Possible addition:** server actions in the same form (a declaration and a test calling them). Today
  there is no on-disk list of them to read.

## Changes from the review

Reviewed by: Fable 5.2, high effort (2026-11-24, another change on `claude/arreglo-490`). The PR's four
breakages were repeated and give the reds it states. No app route skipping a permission or crossing
workspaces was found. Three kinds of broken route got a green from the check; each got a fix and a test
failing without it:

1. **A write not filtering by workspace and naming no id.** Accepted requests were compared with
   nothing: only rejected ones. A route asking for its permission and overwriting rows of every
   workspace passed. With one extra line in `datasetUpdate` (`update dataset` without `where`), all 68
   tests stayed green. Now, after the other workspace's owner's successful request there, the first's
   saved data is compared, audit and history included: nothing changes.
2. **A list of something the world does not build.** A new route listing a table without filtering by
   workspace, with a recipe without `shows`, returned empty in both and passed: the case of every new F2
   list. Now a read (`GET`) or id-less recipe states `shows` or why not (`showsNothing`); otherwise the
   declaration goes red. Today's 13 recipes showing no names say why.
3. **Two of the other's matching ids under one's own parent.** Ids were crossed one at a time and all
   together. A route filtering the parent but reading two children by id only passed: singly they do not
   match, and all together the parent is not found. Now every combination is crossed (`crossingsOf`):
   with three ids, seven requests, not four.

`snapshot` now reads all tables with `workspace_id`, and `changedTables` receives the ones to skip:
audit and history are skipped only for rejected requests.

Noted by the review, not fixed (into the report; minor findings, into issues):

- What each `either` alternative sees is unchecked. With `query.edit` alone, history answers 200 even if
  it shows everyone's runs.
- The saved-data snapshot ignores the cache (`cache_entry`, no `workspace_id`), files on disk and the
  materialization store.
- A crossed id answering 500 passes: it is only required not to succeed.
- Response headers are not checked, only the body.
- Server actions (`app/w/[slug]/settings/actions.ts`: settings, members, invitations) and screens with
  ids in the URL remain uncovered. The boundary review cannot stop reading those entry points or the
  services only they call.
