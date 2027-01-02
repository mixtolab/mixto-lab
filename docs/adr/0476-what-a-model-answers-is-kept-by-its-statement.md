# 0476. What a model answers is kept by its statement

Date: 2027-01-02. Status: accepted. It closes what
[ADR 0246](0246-widgets-ask-the-model.md) left pending («without cache») and changes point 9 of permissions in
[ADR 0225](0225-data-model-contract.md).

## Context

The screen of a connection offers how often its tables are read again: live, every so often, once a day or when somebody
asks. It held for a page over tables and not for a page over a model, and nothing said so. A page with five tabs over a
model of nine tables and four million rows asked the source some sixty things each time somebody opened a tab, and the
second person waited the same as the first.

ADR 0225 asked for a key made of the question, the version of the model and the access of every one of its datasets.

## Decision

- **What is kept is each statement, under its own text.** The engine writes inside it everything that makes an answer
  another one: the text of the published version of each dataset, the dates of the question, the rows and columns whoever
  asks may see. Two people who see the same share it; two who do not have different statements. The key adds what ADR 0041
  already asks: the connection and its state, the limits and the generation of each dataset.
- **The decision of who may ask is still taken on each request, before looking.** Denying by the policies of the whole
  model comes before there is a statement to look for.
- **It holds as long as the dataset it reads that holds the least.** One that is always asked live is enough for what joins
  it not to be kept; what does not go through it still is.
- **Asking for a dataset to be read again** reaches every statement that goes through it, and asking it of a connection,
  all of them.
- **The statements of a question are kept one by one**, and the answer says the age of the oldest.

## Options that were left out

- The key by question of ADR 0225. Two widgets that ask for the same total with different columns beside it would not
  share it, and a change in how the engine writes a statement would keep delivering what the earlier one worked out.
- Delivering what expired while it is read again (ADR 0111). The background reading runs a dataset, and not a statement
  of a model; until there is one that does, what expired is asked.
- Keeping what is read from saved copies (ADR 0272). It does not reach the source, which is what the choice is about.

## Consequences

- By default nothing is kept, as until now: an installation or a connection has to say it.
- With «every so often», two widgets of one page can have been read minutes apart, as already happened over tables.
- The keys of what was kept over tables do not change.
