/**
 * One made before (ADR 0411) keeps saying what it said: its list is still one line for each, about
 * its goal, and its sentence is still that of the goal. Whoever has it turns on the rest when they
 * want it.
 */
import { type FindingsOptions, type NewsKind, told } from "./options";

type Options = Readonly<Record<string, unknown>>;

/** What it knew how to say, from what it said first. */
const BEFORE: readonly NewsKind[] = [
  "lowest",
  "never",
  "missed",
  "reached",
  "highest",
  "always",
  "missing",
  "reaching",
];
const LIMIT_BEFORE = 3;

export function fromVersion1({ look, ...options }: Options): Options {
  const quiet: Partial<FindingsOptions> = {
    look: look === "sentence" ? "sentence" : "list",
    about: look === "sentence" ? "goal" : "news",
    news: BEFORE.map(told),
    // Each one had its line, also to say what is always true of it.
    often: "all",
    limit: LIMIT_BEFORE,
    showQuiet: false,
    showTotal: false,
    showMarks: true,
    // At the end of each line went how much of its goal it was.
    showFigure: false,
    showShare: true,
    change: "none",
  };
  return { ...quiet, ...options };
}
