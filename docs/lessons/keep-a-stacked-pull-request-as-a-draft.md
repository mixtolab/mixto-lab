# Keep a pull request stacked on another as a draft until its base is main

Date: 2026-12-31

**What happened.** A pull request was opened on the branch of another one, to be merged after it. With all
its checks green, GitHub offered its merge button, and it was pressed. Its commit went into the branch of
the first one and not into `main`, and from then on that one could not enter: two of its checks went red.

**Cause.** GitHub merges a pull request into its base, whatever it is, and nothing on the page says that it
is not `main`. The button writes the account of whoever presses it in the commit. On `main` that is not
looked at (ADR 0321); inside a pull request it is, and it was refused. Besides, the tests it changed were
declared in its own description, and the gate reads that of the pull request that carries them now.

**Since then.** The second one is opened as a draft, which has no merge button, and says which one it waits
for. It leaves the draft once the first is in `main` and its base is changed to `main`. A commit that is
already pushed is not rewritten: what had been merged by mistake is brought again, from its own branch, in
a pull request that goes to `main`, with the declarations of both.

**Guarded by.** Nothing yet: the checks run on the commits, and they do not know if a pull request is a
draft. GitHub has no rule to close the button only where the base is not `main`.
