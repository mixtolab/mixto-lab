# Look at what the open branches change before building on the same files

Date: 2027-01-01

**What happened.** The new heat map was built for a day over `main`, while a branch not yet pushed changed the
same widget and the way the data of a chart are chosen. Nobody had compared them until someone asked.
Joined, they collided in six files, and one of the collisions was silent: see
[ask for what a figure needs where every change passes](ask-for-what-a-figure-needs-where-every-change-passes.md).

**Cause.** The branch was started from `main` alone. What others have open in this same machine was looked at
only when opening the pull request.

**Since then.** Before building, the files to be touched are looked for in the other branches
(`git log --all --oneline -- <folder>`), and both are joined in a copy to be thrown away, with the tests
of both, before saying that it is finished.

**Guarded by.** Nothing yet: a branch that was not pushed is only seen from the machine that has it.
