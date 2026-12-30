# 0277. No commit goes out with the wrong email

Phase and task: Publishing

Date: 2026-12-28. Status: proposed, not reviewed.

## Context

Daily work moves to a public repo. A commit carries the name and email of whoever wrote it and
of whoever saved it, and git takes them from the machine's general configuration, which is usually that of another
job. Once pushed to a public repo, that email could already be copied: deleting it afterwards is of no use.
`check-agnostic.mjs` does not see it, because it looks at files and not commits.

## Decision

Two checks, each in its place.

**A brake in the clone, before pushing.** `scripts/install-authorship-guard.mjs` stores in that clone, and
only in it, the name and email chosen, and puts a `pre-push` hook. The hook looks at each commit and
each annotated tag that the destination does not have, and cuts off the whole push if any carries an email that
is not allowed: in the author, in whoever saved it or in the message.

- It is a list of what is allowed and not of what is forbidden: that way the email to be protected does not have to be written
  anywhere, and it also stops one nobody thought of. The chosen email, those
  of `scripts/hooks/allowed.json` and the domains reserved for examples are allowed.
- The hook is copied to the git folder. If it ran from the repo files, a branch from before
  this change would not bring it and would push without a brake.
- What the destination already has is asked of the destination, at the address git is going to push to. What
  the clone remembers of that name is of no use: the name may have pointed before to another repo, a private one for
  example, and its history would pass as published. If the destination does not answer, the whole history is checked.
- It also looks at an email written where the name goes. A name in itself it does not judge: the
  GitHub check does that.
- If something is missing (node, the list, an object), the push is cut off.
- It is not installed on top of another `pre-push` hook, nor if git looks at another hooks folder
  (`core.hooksPath`): it would be left in place without running.

**A check in GitHub, with the private list.** `scripts/check-commits.mjs` looks for the forbidden
words (ADR 0216) in the names, the emails and the message of the commits of each PR and of each
push to main. It does not use the list of allowed emails, because whoever contributes from outside publishes the
email they like. It requires the list where ADR 0260 already requires it.

No warning repeats the email or the word, not even if git fails halfway. On a machine they say the commit
and the field. In GitHub the check says only how many commits: that log is public, and with the commit and the
field one can guess which word is in the private list.

## What is assumed

- **That the brake is installed in each clone that is pushed from.** git does not let a repo put in hooks by itself.
  If it is missing, the GitHub check keeps the commit from getting into main through a PR, but it was already pushed to its branch.
- **That nobody skips it on purpose.** `git push --no-verify` does not run hooks.
- **That nobody changes the hooks folder afterwards** (`core.hooksPath`), as hook managers
  do. git would stop calling the brake without saying so. The installer detects it if it is run again.
  The clone's email is still the chosen one, so only a commit saved with another by hand would go out.
- **That whoever chooses the email chooses a publishable one.** With the private list the installer rejects a
  forbidden one; without it, it warns that it could not check it.
- **That the tags come out of a clone with the brake.** The GitHub check looks at commits, not tags.
- **That what is merged in GitHub carries a publishable email.** That email is put by the account of whoever
  merges ("Keep my email addresses private"). The brake does not see it, and the check looks at it when it is already
  in main. (Changed by [ADR 0321](0321-who-merges-with-the-button-is-not-looked-at.md): the private address of GitHub
  is no longer looked at there.)
- **That the clone is up to date with the destination.** If not, it cannot follow what the destination says it has: it checks
  more than needed and may stop a commit that is already out. It is fixed with `git fetch`.

In a repo whose history already carries the email it does not clean it: the check looks only at what comes in from now on.
