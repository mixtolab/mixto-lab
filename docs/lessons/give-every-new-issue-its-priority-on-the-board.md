# Give every new issue its priority on the project board

Date: 2026-12-31

**What happened.** An issue was split into five, and the three that stayed open entered the project board with no
priority. The review of issues and milestones made that day had not looked at the board; a question about it brought
both out.

**Cause.** Nothing in the repo named the board, how priorities are set or the one comment that says where an issue
stands: searching its documents and `.github/` found no mention. Whoever worked from the repo could not know.

**Since then.** `CONTRIBUTING.md` says how issues, milestones and the board are run, and `CLAUDE.md` sends there before
touching them. The three issues have the priority of the one they came from; the other open ones already had theirs.

**Guarded by.** Nothing yet: the board is private and the checks of the repo have no access to it.
