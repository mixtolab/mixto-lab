# 0363. What 1.0.0 needs, and how milestones and versions relate

Date: 2026-12-31. Status: accepted.

## Context

The releases so far are those of the desktop app, which is a preview. The milestones say what is
being built, in order, but not which of them has to be done for the app to stop being a trial, nor
in which version a milestone reached whoever uses it.

## Decision

- A milestone is a goal and a version is a delivery, so they do not go one to one. A version goes
  out whenever there is something to deliver.
- When a milestone is done, its description on GitHub says in which version it shipped.
- 1.0.0 is the first version that is not a trial. It needs four milestones done: pages that always
  load, connect your own agent, a visual editor of pages, and refreshing on its own.
- The builder inside the app is not needed for 1.0.0.

How the number goes up from one version to the next is written where versions are published
([publishing a version](../deployment/desktop.md#publishing-a-version)), not here.

## Why these four

Someone has to be able to rely on the app: a page loads every figure and it is right, it is built
without writing code, and its data does not get old because nobody remembered to refresh it. An
agent of one's own reading and building pages is what the app already offers on its front page, and
one thing is missing from it. The builder inside the app adds another way of building, over the same
pages and permissions, and nothing above waits for it.

## Not chosen

- One milestone for each version, or a version that waits for a milestone: what is ready would wait
  for what is not.
- A version number written in advance on each milestone: the number of a version is known when it is
  published.
