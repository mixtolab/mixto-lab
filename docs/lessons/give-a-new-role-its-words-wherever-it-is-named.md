# Give a new role its words wherever it is named

Date: 2027-01-01

**What happened.** The invitation of somebody with the new role said «You come in as page_editor.»

**Cause.** The name of each role and what is said to whoever is invited are in two parts of the texts. The second one
has a way out for the roles of each workspace, which only have a name, so a built-in one that is missing is not an
error: its key comes out.

**Since then.** The keys of the built-in roles are gone through in both languages and in both parts.

**Guarded by.** `apps/web/src/app/(public)/invite/[token]/role-intro.test.ts`.
