# 0320. A builder inside the app

Date: 30-Dec-2026. Status: accepted.

## Context

An editor wants a new dataset, a measure and a page. Today the model and page services
need published inputs to show the result. Publishing them first exposes untested changes.
The [analyst](0300-the-analyst-on-the-screen-first-slice.md) answers questions on published
pages and stays unchanged.

## Decision

1. **Try.** Show the exact changes, sources, reads and saves together. One decision saves
   personal drafts, estimates when possible, runs within limits and records columns.
   Draw published inputs privately with the person’s rights. Provider calls keep agent
   restrictions. Show unknown cost and enforceable bounds before Try. Costly reads still
   ask. Writing SQL never runs it. Draft SQL needs full agent access, no protected columns
   or row rules and one connection per model question using a draft dataset.
2. **Review and publish.** Show results and warn of missing figures until a required refresh.
   A person can publish the checked dataset, model and page in order. Check permissions
   and bases again. Commit each change with its receipt. Stop on failure and report what
   is live even when chat is off. No tool publishes, changes access or verifies measures.
3. **Share the [registry](0258-the-tool-contract.md).** Run as the current member through
   the session host. Separate proposal from application. Keep new tools, approvals and
   expanded previews closed to outside agents. Count calls per workspace membership.
4. **Own the loop.** Keep pi-ai behind one adapter, use the workspace key, checkpoint
   between steps and reserve tokens per person and workspace before each call. Show cost
   estimates. A library loop would still need these boundaries.
5. **Keep history private.** Offer Delete and expire conversations after seven idle days.
   Administrators can shorten retention or turn it off.
6. **Send samples only when enabled by an administrator for the workspace.** Explain what
   leaves and name the provider. Show the setting in the panel. It starts off and is checked
   on every call without a per-preview prompt. Keep all [agent data restrictions](0271-what-an-agent-receives-from-the-data.md).
   Mark values learned from permitted samples in proposals before Try. They can persist in
   SQL or drafts seen by other editors. Turning sharing off removes them from the next call.

## Consequences

The project’s maintainer accepted the [product decisions](../builder.md#product-decisions).
The [design and trials](../builder.md) cover the private page copy, renderer, draft resolver
and recovery from partial publication. Their cost remains unmeasured. Start with plans and
pages, then models over published datasets, SQL datasets and the complete chain in
[that order](../builder.md#delivery-order). This record changes no product behavior.
