# Hold what is typed above the tab that shows it, so that changing tab does not lose it

Date: 2026-12-30

**What happened.** What was typed and not saved in Cache, Saved copy and Details of the dataset editor
was lost on changing tab or running, and leaving the page did not ask.

**Cause.** Each form kept its state inside itself, and a tab is mounted only while it is open. Access had
been given its draft in the editor, and the other forms had not been looked at.

**Since then.** The editor holds the draft of every form that saves on its own, marks its tab and asks
before leaving (ADR 0341). A new tab with a form does the same.

**Guarded by.** `apps/web/e2e/dataset-pestanas.spec.ts`.
