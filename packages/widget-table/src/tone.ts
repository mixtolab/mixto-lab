/** Whether a change is for the better: what its color and its word say. */
import { deltaDirection, deltaTone, deltaToneWord } from "@mixto/ui";
import type { GoodWhen } from "@mixto/widgets-kit/choices";

export type Tone = "better" | "worse" | "even";

/** `change` arrives as it is written: what is written as zero did not change. */
export function toneOf(change: number | null, goodWhen: GoodWhen): Tone {
  const word = deltaToneWord(deltaTone(deltaDirection(change, null), goodWhen));
  return word === "good" ? "better" : word === "bad" ? "worse" : "even";
}

export const TONE_COLOR: Readonly<Record<Tone, string>> = {
  better: "text-trend-up",
  worse: "text-trend-down",
  even: "text-muted-foreground",
};
