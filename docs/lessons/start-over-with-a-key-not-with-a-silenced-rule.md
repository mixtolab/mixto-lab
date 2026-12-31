# Start a component over with a key, not with a silenced lint rule

Date: 2026-12-31

**What happened.** A panel asked again after a failure by listing in an effect a counter it did not read, with
the lint rule silenced. The lint passed here; the test gate went red on GitHub for the added suppression.

**Cause.** The retry was written as a dependency of the effect instead of as a new start of what asks.

**Since then.** What asks is a component of its own, and its `key` changes on each try. Before pushing, look
for a new `biome-ignore` or `@ts-` comment in the diff.

**Guarded by.** `scripts/compuerta/`, which asks to declare each new suppression.
