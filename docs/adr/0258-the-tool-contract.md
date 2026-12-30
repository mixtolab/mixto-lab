# 0258. The agents' tool contract and its suite

Phase and task: F2b · 1

Date: 27-Dec-2026. Status: in force. Task 1 of F2b. It is not among the contracts that
the team approves (the internal record, "One-time contracts"). What is marked as a
proposal was not asked for by the plan.

## Context

A tool is an action an agent can ask for: list datasets, bring rows, save a
draft. The same ones serve the door for outside agents (F2b), the analyst (F5a) and the
builder (F5b). The plan asks that they be declared like a connector or a widget, that whoever serves the
agent name none, that they answer with the permissions of whoever asks and that they can only leave
drafts.

## Decision

The code lives in `packages/tools` (`@mixto/tools`), which depends only on `core`.

**1. A definition** has a manifest, `input` and `output` (Zod), `screen` if there is one, and `run`. The
manifest says the name, title in es and en, description for the agent, class of effect, permissions,
caps and which list of the output can be shortened.

**2. What cannot be declared.**

- There are three classes of effect: `read_structure`, `read_data` and `write_draft`. There is none for publishing.
- The permissions come from a closed list of five. The administration ones are not in it.
- A schema that lets through something it does not declare is not registered, at any depth. A value
  open on purpose (a page document, which has its own check) is marked with
  `openValue`. What Zod accepts is checked, without the annotations: a node counts as described only if it
  brings a key that bounds the value (`type`, `enum`, `anyOf` and the like), and a dictionary that can
  contain itself, like that of `z.json()`, counts as open.
- What is delivered (`output` and `screen`) is checked on both sides. The input side shows an
  object that silently drops what it does not declare; the output side, a value that goes in as text and comes out
  converted into anything (`z.codec`, `.pipe`). Of the tool's input what is checked is what
  the agent sends: what `run` receives does not travel.
- What is delivered comes out of `run`. In `output` and `screen` there are no `.default`, `.prefault` or `.catch`:
  with them, a tool that forgets a field or its list would answer as if nothing happened, and Zod does not
  check the one that `.default` and `.catch` put. A `z.promise` is not published either.
- The list that is shortened is looked for in what is delivered, which is what gets cut. That is why one that
  arrives as something else and comes out as a list is valid.
- Each field of the input carries its description.

**3. A call always goes through `runTool`.** What is the same for all is there, and a tool
cannot forget it:

| Step                  | What it does                                                                                 | If it fails                                      |
| --------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Who calls             | It is read again on each call: person, permissions and scope                                 | It is not executed                               |
| Turn                  | Calls per minute                                                                             | `rate_limited`, and it is added to a counter     |
| Note the start        | Who, which tool and a keyed fingerprint of the input. Never a value                          | It is not executed                               |
| Scope and permissions | The scope is enough and the person has each permission, plus `agent.use`                     | `forbidden`                                      |
| Input                 | Size and schema                                                                              | `validation_failed`, with the path of each field |
| `run`                 | With a deadline. It is cut even if the tool does not pay attention                           | `timeout` or `cancelled`                         |
| Output                | It is validated, the list is shortened if it does not fit and the cut is told with the total | Error without detail                             |
| Note the end          | Result, duration, rows and which datasets they came out of                                   | The data does not go out                         |

The turn goes before the note. In the opposite order, an agent in a loop would write two notes for
each held-back call, without a cap. The one that gets no turn is recorded in a counter per
authorization, tool and minute (`journal.limited`): it is seen in the activity and does not grow with each
call.

Nothing of what `run` returns is believed without checking: also the rows it says it delivered (up to
200, whatever its list is) and where they came from (a known class and an identifier).

**4. The reply** is `{ ok, notice, data, cut }` or `{ ok, notice, error }`. What is inside
`data` is content of the workspace and `notice` tells the agent to treat it as data. That guides the
model, it does not protect: the protection is that no tool publishes, deletes or sends.

**5. An error** carries a code, reason, message and a hint: what to correct, the fields with their path or the
similar names among those the person sees (`closestNames`). Of the original error only those
fields come out. The message and the hint come out if the tool wrote them, with `toolError`. Those of a
service may bring the name a person gave or the value of a row: in their place goes a fixed
text per code. The problems and the suggestions do carry names, and `notice` covers them.

**6. A write that fails after starting** answers that the draft may have been saved and that
it has to be read before repeating. In the note it is left `uncertain`. Presenting it as a simple error would make
the agent write twice.

**7. The suite, `checkToolContract`,** receives the tool and a harness that builds a test
workspace. It has ten checks: definition, examples, bad inputs, permissions, other workspace,
limits, effect, cut, noting and leaks. The effect is checked by comparing what is saved before and
after: a read one changes nothing, and a draft one changes only drafts of that person's
workspace. Leaks are looked for with odd texts placed in the data. The cut is checked with a
call that the source holds back (`held`): on cutting it, the work in the source has to finish. It is
mandatory in a tool that reads data, because a query that keeps running when nobody
is waiting for it anymore piles up with each retry of the agent. A harness that does not let one check anything
also fails.

**8. What the person sees of a step** goes apart, in `screen`, and never travels to the model. The
Agents tab asks for it; the door of F2b does not use it.

## Proposals

- Every call asks for `agent.use`, besides the permissions of the tool.
- The description for the agent goes in English, the same as the API error messages. The title,
  which a person reads, goes in both languages.
- Names go in lowercase with underscores, up to 48 letters: narrower than the protocol, so
  that they are valid with any provider.

## What is assumed

- The tool tells the truth about its rows and where they came from when it does not declare a list of
  rows. `runTool` requires it to say it, but cannot count them.
- The `message` and `hint` texts of `toolError` are written by whoever makes the tool and are fixed. A
  name that a person wrote goes in `suggestions`.
- The tool asks the services with the person it receives. The services do not come tied to
  them: if it asked with another, the suite catches it (`hidden` and `elsewhere` marks), not `runTool`.
- The `masked` mark of a harness really exists in the data. The suite cannot know it: by design
  it must not see it.
- The protocol specification was read on 27-Dec-2026 in its 2026-07-28 version: the input is an
  object, the structured output meets its schema, the order of the list is stable, and an error of the
  tool comes back as a result so that the agent corrects itself.

## For the tasks that follow

- **Where the tools go:** each one in its folder,
  `apps/web/src/server/agent-tools/<nombre>/`, because they call services of the app and no package
  imports the app. Task 3 adds the generated file that gathers them, like that of the connectors, so
  that adding one touches nothing else, and adds that folder to the sensitive paths.
- **Task 2:** the scopes are `TOOL_SCOPES` and one is saved per key. `caller()` reads the key and the
  member on each call, and throws `unauthenticated` if it expired or was revoked.
- **Task 3:** it adds a rule in `scripts/`: outside `packages/tools`, nobody calls the `run` of a
  definition; everything goes through `runTool`. It also decides whether `$schema` is published and the size cap of
  `screen`. `inputSchema` and `outputSchema` of each `ToolDescription` go as they are. `text` is sent,
  which is what was measured. A reply with `ok: false` carries `isError`. As long as task
  12 does not exist, the turn is counted with what there already is for sign-in (`auth_throttle`) or the door is not
  switched on.
- **Tasks 5 to 9:** harness against the real database. `snapshot` has to summarize all the tables
  except those of drafts and that of calls, not a list of those one believes change. `held` is
  built with a source that does not answer until it is cut. Parity with the interface and the permission matrix go apart.
- **Task 6:** the output level per connection and the masking are applied inside the tool,
  before returning. The suite checks them with the `masked` marks.
- **Task 12:** a call that started and did not finish is one that was cut, for example on restarting. The
  per-day limit and the general one go in `takeTurn`. `journal.limited` adds on a single row per
  authorization, tool and minute, and the activity shows it. A call without a valid authorization has nobody
  to be noted to: the door writes it in its log.
- **F5a and F5b:** the cap of 16 per agent is applied on choosing which ones each uses; the registry admits
  200. The cost of each call to the model is noted by the loop, not by the tool.

## Ruled out

- **The server building the permission and the caps per tool.** It would force naming them.
- **Silently removing what the output does not declare.** It would hide a leak until someone sees it.
- **Keeping versions of each tool, like widgets.** No saved document names one:
  the agent asks for the list again.
