# 0320. A builder inside the app

Date: 30-Dec-2026. Status: accepted.

## Context

Someone who can edit a page can ask an outside agent to save a draft. Inside the app there is
no way to ask for a related change to a dataset, a measure and a page, inspect the differences
and decide which ones to keep. The [analyst](0300-the-analyst-on-the-screen-first-slice.md)
answers questions on a published page. Its contract, settings and screen stay as they are.

## Decision

1. **Start in Home or an editor.** The builder reads the saved selection as the signed-in
   person. It shows a plan and then a comparison in the editor. Each save needs that person's
   approval of that exact change. Publishing stays a separate action in the editor.
2. **Use one registry and one way to run tools** ([ADR 0258](0258-the-tool-contract.md)).
   Supply the session in place of the outside key. Keep the journal, the limits and the
   [rules for agent data](0271-what-an-agent-receives-from-the-data.md). Count a person separately
   in each workspace. A trial with one counter per user refused the first call in a second workspace.
3. **Own the steps between model calls.** Keep the provider library behind the existing adapter.
   A small server loop can stop before a write, reserve its next call against both budgets and
   resume from a database record. A library that runs the tools itself still needs those same
   boundaries. A second provider stack would also need a second check on what leaves the app.
4. **Writing SQL never runs it.** A separate, approved preview can run a checked read on an
   eligible connection. The model engine can preview a checked draft against published datasets.
   No tool can publish, mark a measure verified or change access.

5. **Keep conversations private.** Delete is always available. Conversations expire after
   seven idle days. An administrator can shorten that period or turn history off.
6. **Let the workspace decide whether to send sample values.** The setting starts off.
   An administrator sees what would leave and which provider would receive it. When enabled,
   the panel says so and the builder can send eligible samples without prompting on each
   preview. Disabling it takes effect on the next call. All access and agent data rules still
   apply. Running draft SQL, costly reads and each save still require human approval. Keep
   sample values out of drafts and SQL.

## Consequences

The project’s maintainer accepted the [product decisions](../builder.md#product-decisions).
The [design and trials](../builder.md) specify the host, the alternatives, the tools and the
[delivery order](../roadmap.md#next-in-this-order). The first useful step is a plan. Review and
undo ship with the first write. The last step ties together the reviews of dependent drafts.
The design needs storage, changes to services and a built-app check before release. This record
adds none of them.
