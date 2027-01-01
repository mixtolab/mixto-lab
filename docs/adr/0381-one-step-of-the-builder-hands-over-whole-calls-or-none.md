# 0381. One step of the builder hands over whole calls or none

Date: 2027-01-01. Status: accepted.

## Context

The [builder](../builder.md) needs one step of the conversation with the model: its text as it
arrives, the calls it asks for, why it stopped and what it cost
([ADR 0320](0320-a-builder-inside-the-app.md), issue 74). The analyst's engine asks one question and
keeps only text, and its contract stays as it is.

## Decision

- `BuilderEngine.step` is a second contract in `packages/agent`, beside the analyst's. Only
  `pi-engine.ts` knows the library. Running the calls, approvals, budgets, retries and stored
  conversations belong to the loop, which is not built.
- **A reply's calls are handed over all together or not at all.** A tool that was not offered, a
  repeated or missing id, input that is not a JSON object, a call that was never closed or a stop
  that does not ask for tools reject the whole reply, with its reason and what it cost. A cut call
  keeps whatever could be read of its input and looks whole, so what counts is that it was closed.
- The input of a call is not checked against its schema here: `runTool` already does.
- A reply carries an opaque `replay` with what the provider wants back, such as the signature of its
  reasoning. It is used only while the text and the calls of its message are the ones it came with:
  whoever takes a sample out of a message does not send it again inside the replay. Reasoning can
  also speak of what only a tool result had: taking out samples means dropping the replay too.
- The input tokens include what the provider counts apart as read from or written to its cache.
- A step is sent once. Its time limit covers the whole reply, not only its start.
- **No redirect is followed, by the builder or by the analyst.** The check of the destination looks at
  the first address only, and `fetch` takes the other key headers and the body along.

## Not chosen

- Handing over the calls that are fine and rejecting the rest: the model asked for them together, and
  the person would approve something other than what it proposed.
- Keeping the reasoning as typed parts of a message: every editor, table and event would learn the
  shape of each provider.

## Not covered

A batch that mixes reads with proposals is the loop's to judge: a step does not know what a tool
does. A provider that refuses to answer arrives as `unavailable`, with no reason of its own.
