# 0239. Saving, publishing and verifying the data model

Phase and task: F5a · 3

Date: 2026-12-27. Status: proposed. It builds F5a task 3 on the contract of ADR 0225. What is
marked as **proposal** was not asked for.

## Context

The plan asks for named metrics that are created, versioned, verified and can go back to an
earlier version. The model contract already says that the measures live in the `data-model` document and
that it has published versions that do not change, like a dataset.

## Decision

1. **A metric is a measure of the model.** There is no separate table: it is versioned with the model. One can
   bring back the whole model (publish an earlier version, noted as a rollback) or a single
   measure (it is copied from an old version to the draft). The history of a measure is the versions in
   which what it computes changed.
2. **A draft per person and versions that do not change** (`data_model`, `data_model_version`,
   `data_model_draft`), the same as datasets. The draft has to be a well-built model; what
   does not fit the published datasets is warned of and only prevents saving the version. A dataset
   that is not of this workspace does not go into the draft; one that was already there and was deleted afterwards stays and is
   warned of, so as not to leave the draft unable to be saved.
3. **Who can.** Seeing and editing asks for `query.edit` on each dataset of the model. Publishing and deleting ask
   besides for full access to the connections of those datasets, those of the new version and those of the
   published one. Changing which dataset is left open for which attribute (`openTables`) asks for
   `data_access.manage` and stays in the audit; the table and its dataset are compared, because changing
   either of the two opens something else (a second table of the same dataset, without the relationships
   that limit it, would show rows too many).
4. **A dataset that filters by whoever asks** (`{{user.…}}`) does not go into a model. It is checked on
   saving and on publishing, reading its published query; if it cannot be read, it is rejected. Since the
   dataset can be published again afterwards, whoever runs the question has to check it again.
5. **Verifying** asks for a new permission, `content.verify`, that owner and administrator have
   (**proposal**, the same one the F4 plan puts by default), and full access: whoever says the
   figure is right has to be able to see it whole. A measure of the published version is verified, and
   it needs a description. Whoever verifies sends the model version, those of the datasets and the
   workspace settings they have in view: if something changed meanwhile, it is rejected.
6. **The mark falls by itself.** What is saved is which version of the model was looked at, which published version
   each dataset had and the workspace settings that can change the figure: the time zone and the first
   day of the week (the dataset queries receive them) and, if the measure can be an amount,
   the currency (it is that of the amount that does not say its own). The language and the formats only change how it is
   ordered and shown. A mark without those settings noted (earlier than migration 0044) is left
   to be reviewed. On reading it is compared with today's: the measure, the tables it reaches through
   the relationships, those relationships, the calendar, the rates if it is not a count (it can take the currency
   of its column without the model saying it), the time and the open tables. If something changed, it is left "to be reviewed"; if one goes back to the verified version, it holds again.
   Comparing already converted documents makes a change of schema version not knock it down by itself.

## Consequences

- The comparison is broad on purpose: changing the label of a reached table, or the zone of the
  workspace even if no query uses it, leaves the mark to be reviewed. It is preferable to a mark
  placed on something that changed.
- Formulas came in with version 2 of the document ([ADR 0250](0250-the-data-model-version-2.md)).
  What is saved in version 1 is converted on reading. A formula measure depends also on the measures
  it uses: its mark falls and its history adds a version when any of them changes.
- The route that answers questions about the published model is missing: it is the next step, before
  a widget uses it (task 6). The editor is task 5.
- The owner of each verified thing and the "obsolete" state arrive with F4 task 21.
