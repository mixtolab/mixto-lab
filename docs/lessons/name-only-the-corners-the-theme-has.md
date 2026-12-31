# Name only the corners the theme has: another one draws nothing and says nothing

Date: 2026-12-31

**What happened.** The buttons that say a finding over the combo asked for the corner
`rounded-theme-medium`. The theme has no such one. On pointing at them their background came out with
square corners, in a version already published. It was seen when the same buttons were taken to the
ranking.

**Cause.** Tailwind does not generate a class it does not know, and it does not warn. The tests
looked at the measures that come out of the classes, so one that comes out as nothing passed.

**Since then.** They ask for `rounded-theme`. A test takes every corner of the theme that the app and
the widgets name, compiles it and looks for it in what comes out.

**Guarded by.** `apps/web/src/lib/theme-tailwind.test.ts`.
