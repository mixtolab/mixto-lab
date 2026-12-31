# 0127. Space home page: steps with links, by permission and progress

Phase and task: F1

Date: 2026-11-23. Status: in main, not reviewed. F1 fix, N2. It touches no sensitive paths.

## Decision

- **Existing steps link to their screen.** "Connect a data source" goes to `/connections/new` and "Run a
  query" to `/datasets/new`. "Create a page" stays "Coming soon", unlinked until F2.
- **Permission decides whether there is a link**, the same one the target screen requires:
  `connection.manage` for connections, `query.edit` for datasets (`ctx.allowed`). Without it, the step
  shows without a link plus `home.restricted` ("whoever administers does it"). Never a link ending in
  "no permission".
- **Progress.** If the space has at least one connection (not being removed, ADR 0056), step 1 says
  "Done" and links to the connection list; likewise step 2 with datasets. Computed in `server/home.ts`
  with one `exists` query each: no rows fetched.
- **Only what the person can see counts.** Without the step's permission, `getHomeProgress` returns
  `null` and queries nothing: read-only users see no "Done" and learn nothing about counts.
- **One heading serves both cases**: "These are the steps to get this workspace ready." It no longer
  says the space is empty.
- **Proposal (not asked for):** `data-step` and `data-done` on each step, so the walkthrough finds it
  without relying on text.

## What is assumed and what happens if it fails

- It assumes space-wide permission governs list access (no per-connection or per-dataset permissions
  today). If those appear, "Done" could count something the person cannot see in the list; it only
  changes a mark, exposing nothing beyond yes or no.
- If two people create the first connection at once, the home page is computed per request: nothing
  stored, so nothing to lose or corrupt.

## For the tasks that follow

- F2: "Create a page" gets a link and "Done" with the same pattern (`page.edit` permission, one more
  `exists` in `getHomeProgress`).
- With per-object permissions, `getHomeProgress` must count only objects the person can access.
