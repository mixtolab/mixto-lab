# 0268. The discovery tools

Phase and task: F2b · 5

Date: 27-Dec-2026. Status: in force. Task 5 of F2b. Touches sensitive paths
(`server/agent-door/`, `server/agent-tools/`, `app/api/mcp/`). It adds no migrations or dependencies and
does not change the tool contract. What is marked as a proposal was not asked for by the plan.

## Context

The plan asks that an agent be able to see which connections, datasets, widgets, pages and themes exist,
without bringing data, and without seeing more than the person in the app.

## Decision

**1. Ten tools, all `read_structure`.** Each one asks for the permission the app asks for to see
the same, so whoever only looks receives four and whoever edits, the ten.

| Tool                 | What it returns                                                    | Asks for     |
| -------------------- | ------------------------------------------------------------------ | ------------ |
| `describe_workspace` | Name, language, regional format, zone, currency and week           | `page.view`  |
| `get_theme`          | The tokens of the active theme                                     | `page.view`  |
| `list_pages`         | The pages; without `page.edit`, only the published ones            | `page.view`  |
| `get_page`           | The published document or the last saved one (this, `page.edit`)   | `page.view`  |
| `list_connections`   | Name and type of each connection, nothing of its configuration     | `query.edit` |
| `list_datasets`      | The datasets and whether they are published                        | `query.edit` |
| `get_dataset`        | Columns and parameters of the published version, without the query | `query.edit` |
| `list_widget_types`  | The installed types and what they are for                          | `page.edit`  |
| `get_widget_type`    | Slots, options, sizes, events and an example                       | `page.edit`  |
| `get_page_schema`    | The schema of the page document and an empty one                   | `page.edit`  |

All of them go besides through `agent.use` (ADR 0258) and work with the smallest scope.

**2. They are a thin layer.** They call the services the screens already use
(`listConnectionChoices`, `findDatasets`, `getVersion`, `findPages`, `getPageVersion`), which check the
permission again. What those services do not filter (workspace, theme and widget types) is covered by the
tool's permission.

**3. The search of the lists looks at names, not at the query.** The search of the datasets service
also looks at the text of the query. Through the door, that would let one guess the values that the query
names by trying texts. The services add `findDatasets` and `findPages`, which look only at name,
description and folder, without distinguishing capitals or accents.

The cap is applied after searching. The app lists cut at 1,000 datasets and 500 pages; if
the tool filtered what was already cut, what is left out could not be found and the agent would take it
as nonexistent. That way the search reaches everything and the total that the answer says is the real one.

**4. The examples come out of what each type declares.** `get_widget_type` builds the example page
with the same function the editor gallery uses, over a fake dataset with columns
`your_<type>_column`. No widget is named: a new one brings its example by itself. A test
checks that that of each installed widget passes the page validation.

**5. The door lends two more things to the tools:** the widget registry and the connector one
(`AgentToolServices`).

**Proposals** (numbers that the plan did not ask for): 200 items per list, 120 calls per minute and
per tool, and replies of up to 200 KB (600 KB a dataset or a widget; the contract maximum,
a page). Task 12 makes the door's caps into settings; these go with them.

## What is assumed

- Searching reads the name, description and folder of all the datasets or pages of the workspace. With
  thousands it is little; if a workspace gets to hundreds of thousands, the search without accents has to move to the
  database.
- The names and labels they return were written by a person: they travel inside `data`, which the
  agent treats as content (ADR 0258).

## What was left out

- **Data models.** The plan leaves the semantic model for F5a and in F2b the agent works with
  datasets. A page that asks a model is read, but the agent cannot list its metrics.
- The design guide and the workspace's own instructions (task 11).
- A list of themes: the app today uses only the active one.
- Rows, profiles and sensitive columns (task 6). Another pending item has to be closed first.
