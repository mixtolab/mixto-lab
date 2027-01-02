# Replace a number along with what names it

Date: 2027-01-02

**What happened.** Renumbering a decision in the whole repository also changed a lock file and the list of common passwords. It was seen
in the list of changed files and undone before any commit.

**Cause.** The replacement looked for the four digits alone, and not for "ADR" followed by them.

**Since then.** A number is looked for with the word that gives it its meaning, only in the files that name it, and the list of what
changed is read before going on.

**Guarded by.** Nothing yet: a list of passwords with one different is still a valid list. The lock file is checked by the build.
