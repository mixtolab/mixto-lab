# 0136. Each API route asks for its permission: one declaration and a test that calls the route

Date: 2026-11-24. Status: accepted, reviewed. N4, permissions, maintenance pass before F2. It does not touch
sensitive paths: they are new files of `apps/web/src/app/api/`, which `sensitive-routes.md` leaves out on
purpose; it is exactly what the boundary review read by hand.

## What was decided

1. **A single declaration**, `apps/web/src/app/api/permisos.ts`. For each route (its folder from `src/app`) and
   each method, the list of permissions it asks for (`needs`) or the paths that suffice (`either`, today only
   the run history: `audit.view` or `query.edit`). The public ones go in another list, each one with its reason
   and the test that looks after its own. The app does not import this file.
2. **Routes are found on disk**: every `route.*` under `src/app`, really imported, with the methods it exports.
   It goes red (`declarationProblems`):
   - a route or a method not declared;
   - a declared one that no longer exists;
   - one that is in both lists;
   - a workspace one without a permission or without a recipe;
   - a public one without a reason;
   - a route with `[slug]` declared public;
   - a read (`GET`), or a recipe that names no id, that does not say whether its answer brings what belongs to
     its workspace (`shows`) or why not (`showsNothing`).
3. **The test calls the route** (`permisos.test.ts`) with the app, a test database and the request of its recipe
   (`test-permisos-recetas.ts`: parts of the address, `?`, body and what it answers well). A route that accepts
   several forms of request (the queries: a dataset or a loose query) has one recipe per form, and each one is
   tested separately. It builds two workspaces with the real services. Always: two connections, the catalog
   snapshot and a dataset with two versions and the owner's draft. Only if the recipe names them: files half
   uploaded and uploaded with their table loaded, a resource source with its table, and a long query with its
   run. Each name and each piece of data carries a mark of its own workspace. For each route and method it
   demands:
   - **without a session**: 401, without the workspace's marks;
   - **a person of another workspace** (owner of theirs): 404, without marks;
   - **that person in their workspace, with ids of the other**: the ids the recipe names, whether in the address
     or in the body, are crossed in every combination: one at a time, several at once and all together. One at a
     time, one's own parent does not cover the other's child. Several at once, two children of the other that
     match each other do not get through by going with one's own parent. All together, a child of one's own that
     does not match the other's parent does not cover a service that does not filter the parent. It does not
     answer well and brings no marks or ids of the other. An id that only filters a list (`filters`) may answer
     well, empty;
   - **the owner of the other workspace, with everything of theirs**: what the recipe says, with nothing of the
     first. That way it is known that the rejection with the crossed id came from the crossing and not from a
     broken recipe. If the recipe says `shows` (the lists and the reads of an object that show names), the
     answer also brings the mark of its workspace: an empty list does not pass as one that filters. And that
     request, made well in the other workspace, changes nothing saved of the first, neither its audit nor its
     history: that way a write that does not filter by workspace is seen even if it names no id;
   - **a person of the workspace without the permission**, with all the others: 403. With `either`, one
     permission of each path is removed, in every combination;
   - **a person with only that permission**: what the recipe says (if it answers in parts, it ends in `done`;
     with `shows: "always"`, it brings the mark of its workspace. With `"owner"` it is demanded only of the
     owner: in the history, with only `query.edit` one's own are seen and without a name);
   - **no rejected request changes what is saved**: all the tables with `workspace_id` are compared before and
     after, except the audit and the run history, which also note what was denied.
4. **The check tests itself** with invented routes that are never on disk: one that does not call `can()`, one
   that does not filter by workspace, one that declares another permission, one that answers well but with
   nothing of its workspace, one that writes without filtering by workspace, one that writes before asking for
   the permission and one that lets through two ids of the other that match each other. Each one has to come out
   with its route and what is missing. If the check stopped seeing that, the test of the real routes would prove
   nothing.
5. **Where it runs**: in `pnpm test` (it is a `*.test.ts` of `@mixto/web`), so the local check and the `test`
   step of `ci.yml` (with its Postgres) already run it. No other command is needed.
6. **A route that does not comply today** goes in `KNOWN_GAPS`, with its issue and the exact start of each
   failure. The test demands exactly those failures: if another one shows up, or if the route gets fixed, it
   goes red and the entry is deleted. It is a patch with a date (CLAUDE.md): the fix of the route goes in its
   issue.

## What is substituted, and why

Everything else is real: `handleApi`, `findMembership`, the services, `can()`, the database, the
materialization store, the cache in Postgres and the files on disk.

- **The session read** (`getSession`): it returns the person of the case. The cookie and the session have their
  tests in `server/auth/`, and another thread is working there.
- **The configuration and the database**: those of the test.
- **The connectors' network**: it resolves the name of the test source of `@mixto/connectors/testing`.
- **The connector registry**: the test SQL source, the file one and an invented resource source. It goes through
  the same place the walks use (`__mixtoConnectorRegistry`).
- **The permissions of a test role** (`findActor`): roles are fixed until F4, and "only this permission" or "all
  but this one" do not exist among the factory ones. The person is a real member with a test role key;
  `findActor` puts on them the list of the case. The factory roles are not touched.

## What is assumed, and what happens if it fails

- **That every service reads the actor with `findActor` of `@mixto/db`** (today all those of
  `apps/web/src/server/` do). If one read the member row by another path, the person of the case would be left
  without permissions (their role key is not a factory one): the "only that permission" case goes red, not a
  false green.
- **That each object asked for by id has its own workspace filter, or inherits it from one that has it.** The
  test looks at what the route does, not at how it is written: if a service stops filtering but another read of
  the same request does filter, the request still does not leave the workspace and the test passes. Removing on
  purpose the dataset filter (`findRow` of `server/datasets.ts`) gave red in 8 route methods; the other dataset
  ones have a second filter of their own.
- **That the workspace mark reaches what the route returns.** A route that leaked a piece of data without a mark
  (a loose number) is only seen by the status: with a crossed id it cannot answer well.
- **That the recipe does what the screen does.** If a recipe breaks, the owner of their own workspace does not
  receive what `ok` says and the test says so: it never happens in silence.

- **That no test takes more than 30 seconds.** It is vitest's cap for each test that builds its two workspaces
  (`WORLD_TIMEOUT`), put because with the whole suite at once they go past the default cap of five seconds.
  Nothing in the test waits for a deadline to go on: what runs apart is waited for with `localRunsIdle`, not
  with the clock. The cap only cuts a test that hangs, and cuts it in red: it never gives a false green.

None of these assumptions loses or corrupts data: it is a test over a database that is deleted on finishing.

## What is left out, and why

- **Server actions and screens.** They are not `route.ts` routes. They go through `getWorkspaceContext` and have
  their own tests.
- **Row policies, column classes and `sensitive_data.view`.** They decide which rows and columns whoever already
  has the permission sees, not whether they get in. `data-access` and the engine look after them, and those are
  in `sensitive-routes.md`.
- **The draft as a form of query** (`source: "draft"` in `run`, `estimate` and `jobs`). The two forms tested are
  the published dataset and the loose query. The draft belongs to each person; its read by id is already crossed
  in the `draft` routes.
- **`shows` in the reads that do not show workspace names**: each one says why in its recipe (`showsNothing`).
  They are the resource list of a source (the table name is fixed), the draft (only the query text), the cache,
  the catalog, the comparison, the long query and the uses of a dataset (empty today). The history demands it
  only of the owner: whoever has only `query.edit` sees their own, without a name. All are still crossed by id
  and without letting anything of the other workspace be seen.
- **Cancelling a long query that is still queued or running.** Before the database snapshot the test waits for
  those of the process to finish (`localRunsIdle`), so cancel sees an already finished query. The permission
  failure of that route is seen all the same (it answers 200, not 403). That with a live one it would also cancel
  it comes from reading `cancelQueryJob`, not from the test.
- **What the public routes look after** (the task secret, the cookie of the provider flow). The tests each reason
  names test it.

## How a new route is added

1. The route is written. The test goes red: "not declared in permisos.ts".
2. The permission it asks for is declared in `permisos.ts`, or it is added to the public ones with its reason.
3. Its recipe is written in `test-permisos-recetas.ts`: a request that holds and what it answers. If it names an
   object the world does not have, it is added to `ID_KEYS` and to `buildWorkspace`, with the workspace mark in
   its name or in its data. If it is a read or names no id, it says `shows`, and then the world has to build
   what it lists (with `world`, if the recipe does not name it), or it says why it shows nothing of the
   workspace (`showsNothing`).
4. `pnpm --filter @mixto/web exec vitest run src/app/api/permisos.test.ts` is run.

## For the tasks that follow

- **F2 (pages, widgets, filters):** each new route of `app/api/` comes in with its line in `permisos.ts` and its
  recipe. If a page adds a piece of data that limits who gets in (seeing only certain pages), the recipe takes a
  person with the permission but without that access, and the case is added to `checkRoute`.
- **F4 (custom roles):** the substitution of `findActor` is replaced by real custom roles, saved in the
  workspace. The test stays the same.
- **What could be added:** the server actions with the same form (a declaration and a test that calls them).
  Today there is no list of them to read from disk.

## Changes from the review

Reviewed by: Fable 5.2, high effort (2026-11-24, another change over `claude/arreglo-490`). The four breakages
of the PR were repeated and give the red it says. No route of the app was found that skips a permission or
crosses workspaces. There were three forms of broken route with which the check gave green; each one was left
with its fix and a test that fails without it:

1. **A write that does not filter by workspace and names no id.** Accepted requests were not compared with
   anything: only the rejected ones. A route that asks for its permission and overwrites rows of all workspaces
   passed. With one extra line in `datasetUpdate` (`update dataset` without `where`), the 68 tests stayed green.
   Now, after the request the owner of the other workspace makes well in theirs, what is saved of the first is
   compared, audit and history included: nothing changes.
2. **A list of something the world does not build.** A new route that lists a table without filtering by
   workspace, with a recipe without `shows`, answered empty in both workspaces and passed. It is the case of
   every new list of F2. Now a read (`GET`) or a recipe without ids says `shows` or why not (`showsNothing`);
   without that the declaration goes red. The 13 recipes of today that show no names say why.
3. **Two ids of the other that match each other, with one's own parent.** Ids were crossed one at a time and all
   together. A route that filters the parent and reads two children only by their id passed: one at a time they
   do not match each other, and all together the parent is not found. Now they are crossed in every combination
   (`crossingsOf`): with three ids there are seven requests, not four.

`snapshot` now brings all the tables with `workspace_id`, and `changedTables` receives those that are not looked
at: audit and history are skipped only in rejected requests.

What the review leaves noted and does not fix (it goes to the report: the minor ones, to their issues):

- What each path of an `either` sees is not checked. With only `query.edit`, the history answers 200 even if it
  shows everyone's runs.
- The snapshot of what is saved does not look at the cache (`cache_entry`, without `workspace_id`), the files on
  disk or the materialization store.
- A crossed id that answers 500 passes: it is only demanded that it not answer well.
- The response headers are not looked at, only the body.
- Server actions (`app/w/[slug]/settings/actions.ts`: settings, members, invitations) and screens with ids in
  the address are still out. The boundary review cannot stop reading those entries or the services only they
  call.
