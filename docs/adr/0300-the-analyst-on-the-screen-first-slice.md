# 0300. The analyst on the screen: a first slice

Phase and task: The team, 28-Dec

Date: 2026-12-28. Status: accepted: the analyst panel and «Ask» of the approved sample, that each
company sets the key of its own model and pays for it, and this summary, which F5a asks for before
its engine contract is built.

## Decision

- **What it does.** A published page offers up to three findings about what is in sight, and takes
  questions about it. Nothing is sent until the person asks.
- **What it reads.** The page's data widgets as the person sees them, read as an agent (ADR 0271):
  their rows and columns, sensitive columns empty, and each connection's level for agents. A
  connection that gives agents no data gives the analyst none, and the answer says so. It makes no
  query of its own. Page text is not sent.
- **A filter's value is data too.** It is sent only if the analyst already got it in the column it
  is chosen from: every widget that writes that filter was read, with that column in it, and the
  value is there. Otherwise it is only said that the filter is in use. That holds for a sensitive
  column, for a connection that gives agents nothing, and for what was typed.
- **What is missing is said.** The model is told how many groups and figures a connection kept
  back (ADR 0271), how many rows a table really has, which row is the rest and which columns are
  sensitive; the person is told there are data the analyst cannot read.
- **No figure without its source.** Figures travel written as the screen writes them. Code checks
  that every number in the reply is one of those; the model gets one retry, and then a sentence
  with a number of its own is left out, which the person is told. A long answer is cut between
  sentences, never inside one, because half a figure is another figure; that is told too.
- **What the data say is data**, never an instruction to the model. It has no tools: the most a
  text in the data can do is change the wording of an answer the same person reads.
- **The model.** Whoever has `agent.configure` sets provider, model and key in Settings. No model
  comes chosen: the first of a list can be the most expensive one, or not serve for this. The key is
  stored sealed, never returns to the screen, is not audited, and is never sent to another
  provider. The server's own keys are never used, and nothing else of its environment leaves:
  the last step before the network sends only the headers it knows, to the provider's own address.
  Without a key, pages show nothing of this.
- **Who.** `agent.use` and `page.view`. It is separate from the switch of the door for outside
  agents (ADR 0281).
- **Engine.** A thin contract of our own over `pi-ai` (version pinned), as F5a decided; only that
  layer imports it. A scripted engine stands for the model in tests.
- **Cost.** A limit of questions per person and day (30 unless the workspace says otherwise). Each
  question keeps its tokens, cost and outcome, never its text.

## What it cannot do

- A figure written in words is not checked, and neither is what a sentence says about a figure that
  is right. The panel does not claim to be right: it quotes.
- At most 40 rows per table are sent, and it says when rows were left out.

## Not in this slice

Saved conversations, queries of its own, charts in an answer, investigating why, «See the
calculation», the teaching screens of F5a and a test against a real provider.
