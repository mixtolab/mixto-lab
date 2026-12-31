# What we learned from our mistakes

One file per mistake: what happened, why, and what is done since. **The name and the first line are the
rule**, so the list can be read in a minute:

```sh
node scripts/check-lessons.mjs --list
```

Read that list before changing something, and open the ones that touch what you are going to do.

## When one is written

The same day something fails that should not have, and in the same pull request as its fix: a check
that goes red over the change, a failure someone finds using the app, or work that had to be done
again. Look first whether one already says it. If it does and it happened again, the rule was not
enough: change that file and give it a better guard.

A choice between options is not a mistake: that is a [decision](../adr/README.md).

## How it is written

One new file, `the-rule-in-a-few-words.md`. Nothing else is edited, so two pull requests never collide.

```markdown
# The rule, as one sentence that says what to do

Date: 2026-12-30

**What happened.** What was seen, by whoever used it or by the check.

**Cause.** Where it was born, proven. If it is a guess, it says so.

**Since then.** What is done now, and where else it was looked for.

**Guarded by.** `path/of/the/test.ts`, that fails with the old mistake.
```

If nothing can guard it, the last part starts with `Nothing yet:` and says why. The scripts' tests check
the folder. There are no names of people, customers or data that are not made up.
