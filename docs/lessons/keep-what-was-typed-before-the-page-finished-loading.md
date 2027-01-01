# Keep what was typed before the page finished loading

Date: 2027-01-01

**What happened.** In the CI, a walk wrote the name of the workspace and the form answered that it was
missing. The field was empty. On a faster machine the same walk always passed.

**Cause.** The form is on the screen before its code. What is typed in between stays there when React takes the
form over, but React does not tell the state of a field that carries its own `value`: the next drawing puts back
the one from before. Keeping the code waiting for a moment makes it happen every time. The name of the
workspace already had it; the account of the first start got it when its fields went from `defaultValue` to
`value`.

**Since then.** A text field with its own `value`, in a form that arrives drawn from the server, takes its `ref`
from `useTypedBefore` (`apps/web/src/components/forms/typed-before.ts`). One that does not need to know what is
being typed uses `defaultValue`, which does not have this problem. It was looked for in the sign-in and in the
settings; the forms of connections, datasets and pages have the same kind of fields and were not tried.

**Guarded by.** `apps/web/e2e/typed-before-it-loads.spec.ts`, that types while the code of the page waits. It
fails in both forms with the code from before.
