# Look for what ends a text from its end, and not with an expression

Date: 2027-01-02

**What happened.** The security review of GitHub stopped a pull request: what counts the decimals of a figure used `/0+$/`. With 16,000
zeros before another digit it took 466 ms for a single figure. Two other files had already been corrected by hand for the same reason,
each one on its own, and seven more still had it.

**Cause.** An expression that ends in `$` tries again from each zero. Each correction stayed in its own file, so whoever
wrote the next one did not find it.

**Since then.** `withoutEndingZeros` and `withoutPadding`, in `@mixto/core/format`, are what takes the zeros out of a figure, and all of them
use it. Only a text whose length is fixed, such as the microseconds of a date, may keep the expression.

**Guarded by.** `packages/core/src/format.test.ts`, with a figure of 200,000 zeros, and by CodeQL in each pull request.
