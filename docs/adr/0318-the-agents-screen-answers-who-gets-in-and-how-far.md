# 0318. The agents screen answers who gets in and how far

Phase and task: The team, 30-Dec

Date: 30-Dec-2026. Status: proposed, not reviewed. It goes on top of
[ADR 0317](0317-an-agent-is-connected-by-following-the-screen.md) and changes its points 1, 2, 4 and 6,
and the screen of [ADR 0281](0281-switch-limits-and-activity-of-agents.md). It adds no migration, no
dependency and no route.

## Context

Settings → Agents had seven boxes one under the other: the switch and its limits, the guide, the keys,
the analyst of the pages, what was held back and the log of calls. Everything was there, and nobody
could answer the question that brings someone to it: who can get in with my data, how far, and what did
they do. The answer had to be put together from three lists, with one key at a time in a filter.

## Decision

**1. The screen starts with the answer.** One sentence says how many agents can get in and how many
drafts they started, and under it goes the exception, if there is one: the key that ends soonest, when
it has 14 days or fewer left. With agents turned off, the sentence says that and nothing else.

**2. One row per key, with its reach drawn.** The three scopes of a key (ADR 0259) include one another,
so they are drawn as one track in three parts. The dashed line is how far the key may go; the fill, what
the agent did in the last 30 days. A key that may build pages and has only looked is seen at once: it is
the one that can be given less. A call beyond the reach was refused, so it does not fill the track; it
is in the list, with its reason. In "Build pages" what is counted are the changes that were made: a
failed one is a call.

**3. The rest of the screen hangs from the row.** Choosing an agent shows its calls by day, and choosing
a part of its track, only those. What is chosen is in the address, so it can be shared and the browser
goes back. A call that went well says nothing more; one that did not says why. The internal name, the
time it took and the size appear on hovering. What was held back in the last 24 hours goes with the
agent it belongs to. The filter by outcome of ADR 0281 is gone: what went wrong stands out in the list.

**4. The activity outlives its key.** The revoked and expired keys are folded under the list, along with
those already deleted that still have stored calls. Choosing one shows what it did.

**5. Each setting is saved on its own.** The switch acts when it is touched, and the two limits are
changed inside the sentence that states them. The action sends only what changes, and what it does not
send stays: before, two people changing two things at once undid one another. The audit row still
carries the whole before and after.

**6. Connecting is three steps, and the last one answers.** Create the key, paste it, ask the agent for
something. While someone waits, the page looks every 3 seconds whether the key has already made a call
and says it, without reloading. It looks only with the page in view and agents turned on, and it stops
on the first call. Confirming who one is stays inside the first step.

**7. The key lives in the frame of the screen, not in the panel that shows it.** The answer that brings
the key also brings the list already rebuilt, where nothing asks for the panel any more: the panel went
away and took the only copy of the key with it. It was seen in the walk of the first key. While there is
a key, the panel stays; closing it or choosing an agent forgets the key.

**8. The analyst has its own tab.** It is not an agent that gets in: it is the app calling a model. It
asks for the same permission.

## What it costs

The 30 days are added up on each visit, by the index the list already used. With 1.5 million stored
calls, half a million of them in the window, it took 0.18 s on a Mac; it is no reason for another index
or a table of totals.

## What was left out

- Giving less reach to a key that already exists. Today it is revoked and another one is created.
- A notice outside the app when a key is about to end.
