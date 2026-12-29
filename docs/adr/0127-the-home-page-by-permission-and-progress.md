# 0127. The workspace home page: steps with a link, by permission and by what is already done

Date: 2026-11-23. Status: in main, not reviewed. Fix, N2, of F1. It touches no sensitive
paths.

## Decision

- **The steps that already exist lead to their screen.** "Connect a data source" goes to
  `/connections/new` and "Run a query" to `/datasets/new`. "Create a page" is still
  "Coming soon" and without a link until F2.
- **The permission decides whether there is a link**, with the same one the target screen asks for:
  `connection.manage` for connections and `query.edit` for datasets (`ctx.allowed`). Whoever does not have
  it sees the step without a link and the line `home.restricted` ("whoever administers does it"). Never a
  link that ends in "no permission".
- **What is already done.** If the workspace has at least one connection (that is not being removed, ADR 0056),
  step 1 says "Done" and its link leads to the list of connections; the same for step 2 with
  datasets. It is calculated in `server/home.ts` with one `exists` query per thing: it brings no rows.
- **Only what the person can see is counted.** Without the step's permission, `getHomeProgress`
  returns `null` and queries nothing: whoever only reads does not see "Done" nor learns how many things there are.
- **The heading serves both cases**: "These are the steps to get this workspace
  ready." It no longer says that the workspace is empty.
- **Proposal (not asked for):** `data-step` and `data-done` on each step, so that the walk
  finds it without depending on the text.

## What is assumed and what happens if it fails

- It is assumed that the permission of the whole workspace decides access to the lists (today there are no permissions
  per connection or per dataset). If there are one day, "Done" could count something the person does not see
  in the list; it only changes a mark, no datum beyond a yes or a no is exposed.
- If two people create the first connection at the same time, the home page is calculated on each request: it
  stores nothing, so there is nothing to be lost or corrupted.

## For the tasks that follow

- F2: "Create a page" becomes a link and "Done" with the same pattern (permission `page.edit`, one
  more `exists` query in `getHomeProgress`).
- If per-object permissions appear, `getHomeProgress` has to count only the objects the
  person has access to.
