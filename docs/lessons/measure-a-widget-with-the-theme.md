# Measure a widget with the theme, and run the tests that read every widget

Date: 2026-12-30

**What happened.** The pull request of the line chart went red in three checks after its own tests had
passed. One class of the headline, `gap-px`, was a fixed measure.

**Cause.** Only the tests of the package that changed were run. The one that forbids fixed measures
reads the source of all the widgets and lives in the app.

**Since then.** A separation of one pixel is `gap-(--mx-border-thin)`. After changing how a widget looks,
the tests that read them all are run too. They read the comments as well, like Tailwind does: a loose word
that is also a class, such as `ring`, puts that class in the app.

**Guarded by.** `apps/web/src/lib/theme-tailwind.test.ts`.
