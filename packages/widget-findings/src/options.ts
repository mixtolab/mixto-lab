/**
 * The options of what happened, read in the browser without Zod. The lists and limits are the same
 * ones the schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ABBREVIATE,
  choice,
  DEFAULT_FORM,
  FORMATS,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  MAX_DECIMALS,
  MAX_WORD,
  option,
  SIDE_TONES,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { type NameLook, readLooks } from "@mixto/widgets-kit/names";
import { intOf } from "@mixto/widgets-kit/parts";

/** What is rarest with its proof and the others under it, one line for each, or a single sentence. */
export const LOOKS = ["front", "list", "sentence"] as const;
export type Look = (typeof LOOKS)[number];

/** What the sentence is about: what happened the last time, or how far each one is from its goal. */
export const ABOUTS = ["news", "goal"] as const;
export type About = (typeof ABOUTS)[number];

/** What is looked at each time. `auto`: each date, as it comes. */
export const LEVELS = ["auto", "day", "week", "month", "quarter", "year"] as const;
export type Level = (typeof LEVELS)[number];

/** What each time is compared with: the one before, or the same one a week or a year earlier. */
export const AGAINST = ["previous", "week", "year"] as const;
export type Against = (typeof AGAINST)[number];

/** What is done with the last one while it is not over. */
export const RUNNING = ["out", "in"] as const;
export type Running = (typeof RUNNING)[number];

/** A goal is to be reached, or not to be gone over. */
export const GOAL_IS = ["reach", "stay"] as const;
export type GoalIs = (typeof GOAL_IS)[number];

/** How seldom something has to happen to one for it to be told. */
export const OFTEN = ["rare", "some", "more", "all"] as const;
export type Often = (typeof OFTEN)[number];

/** Everything that can be told, in the order it is offered. */
export const NEWS = [
  "gone",
  "new",
  "highest",
  "lowest",
  "rise",
  "fall",
  "up",
  "down",
  "broke",
  "back",
  "first",
  "still",
  "missed",
  "reached",
  "missing",
  "reaching",
  "never",
  "always",
] as const;
export type NewsKind = (typeof NEWS)[number];
export const NEW_NEWS: NewsKind = "highest";
export interface NewsChoice {
  readonly says: NewsKind;
  /** Empty, as the piece calls it in each language. */
  readonly name: string;
}

/** Which one goes first: the rarest, what changed the most, the largest, or as they are listed. */
export const ORDERS = ["rare", "change", "size", "listed"] as const;
export type Order = (typeof ORDERS)[number];

/** How a change is said. `auto`: in percent, unless the figure is one or may be under zero. */
export const CHANGES = ["auto", "percent", "amount", "both", "none"] as const;
export type Change = (typeof CHANGES)[number];

/** How tall the drawing is. `auto`: it takes what the cell has left. */
export const HEIGHTS = ["auto", "small", "medium", "large"] as const;
export type Height = (typeof HEIGHTS)[number];

export const MAX_GROUPS = NEWS.length;
export const MAX_ROWS = 50;

type Side = (typeof SIDE_TONES)[number];

export interface FindingsOptions {
  readonly look: Look;
  readonly about: About;
  readonly every: Level;
  readonly against: Against;
  readonly running: Running;
  readonly goalIs: GoalIs;
  readonly goodWhen: GoodWhen;
  readonly often: Often;
  readonly news: readonly NewsChoice[];
  readonly order: Order;
  /** Those the same thing happened to go together. */
  readonly together: boolean;
  readonly maxGroups: number;
  /** How many of each thing are seen, and how many when they do not go together. */
  readonly each: number;
  readonly limit: number;
  /** Those nothing happened to, in a line. */
  readonly showQuiet: boolean;
  readonly showSearch: boolean;
  readonly showSince: boolean;
  readonly showFigure: boolean;
  /** How much of its goal each one is. */
  readonly showShare: boolean;
  readonly change: Change;
  readonly showRank: boolean;
  /** Beside each name, its drawing or its initials. */
  readonly showMarks: boolean;
  /** How each name looks. */
  readonly names: readonly NameLook[];
  readonly showDrawing: boolean;
  readonly height: Height;
  readonly showWindow: boolean;
  readonly showBefore: boolean;
  readonly showLevel: boolean;
  readonly showGoal: boolean;
  readonly showGrid: boolean;
  readonly color: Side;
  readonly missColor: Side;
  readonly showTotal: boolean;
  readonly totalName: string;
  readonly valueName: string;
  readonly format: ValueForm["format"];
  readonly decimals: ValueForm["decimals"];
  readonly abbreviate: ValueForm["abbreviate"];
  readonly changeDecimals: number | null;
  readonly showCard: boolean;
  readonly showPlace: boolean;
  readonly showUsual: boolean;
}

export const told = (says: NewsKind): NewsChoice => ({ says, name: "" });

export const DEFAULT_OPTIONS: FindingsOptions = {
  look: "front",
  about: "news",
  every: "auto",
  against: "previous",
  running: "out",
  goalIs: "reach",
  goodWhen: "neither",
  often: "some",
  news: NEWS.map(told),
  order: "rare",
  together: true,
  maxGroups: 9,
  each: 5,
  limit: 15,
  showQuiet: true,
  showSearch: true,
  showSince: true,
  showFigure: true,
  showShare: false,
  change: "auto",
  showRank: false,
  showMarks: false,
  names: [],
  showDrawing: true,
  height: "auto",
  showWindow: true,
  showBefore: true,
  showLevel: true,
  showGoal: true,
  showGrid: true,
  color: "chart1",
  missColor: "chart3",
  showTotal: true,
  totalName: "",
  valueName: "",
  format: DEFAULT_FORM.format,
  decimals: DEFAULT_FORM.decimals,
  abbreviate: DEFAULT_FORM.abbreviate,
  changeDecimals: null,
  showCard: true,
  showPlace: true,
  showUsual: true,
};

const wordOf = (given: unknown): string =>
  typeof given === "string" && given.length <= MAX_WORD ? given : "";

/** One that tells something that is not known is left out, and not the whole list. */
function newsOf(given: unknown): readonly NewsChoice[] {
  if (!Array.isArray(given)) return DEFAULT_OPTIONS.news;
  return given.slice(0, NEWS.length).flatMap((one) => {
    const says = NEWS.find((kind) => kind === option(one, "says"));
    return says === undefined ? [] : [{ says, name: wordOf(option(one, "name")) }];
  });
}

const decimalsOf = (given: unknown): number | null => {
  const value = intOf(given, 0, MAX_DECIMALS, -1);
  return value < 0 ? null : value;
};

export function readOptions(given: unknown): FindingsOptions {
  const of = (key: keyof FindingsOptions) => option(given, key);
  const usual = DEFAULT_OPTIONS;
  const one = <T extends string>(list: readonly T[], key: keyof FindingsOptions, fallback: T) =>
    choice(list, of(key), fallback);
  return {
    look: one(LOOKS, "look", usual.look),
    about: one(ABOUTS, "about", usual.about),
    every: one(LEVELS, "every", usual.every),
    against: one(AGAINST, "against", usual.against),
    running: one(RUNNING, "running", usual.running),
    goalIs: one(GOAL_IS, "goalIs", usual.goalIs),
    goodWhen: one(GOOD_WHEN, "goodWhen", usual.goodWhen),
    often: one(OFTEN, "often", usual.often),
    news: newsOf(of("news")),
    order: one(ORDERS, "order", usual.order),
    together: flag(of("together"), usual.together),
    maxGroups: intOf(of("maxGroups"), 1, MAX_GROUPS, usual.maxGroups),
    each: intOf(of("each"), 1, MAX_ROWS, usual.each),
    limit: intOf(of("limit"), 1, MAX_ROWS, usual.limit),
    showQuiet: flag(of("showQuiet"), usual.showQuiet),
    showSearch: flag(of("showSearch"), usual.showSearch),
    showSince: flag(of("showSince"), usual.showSince),
    showFigure: flag(of("showFigure"), usual.showFigure),
    showShare: flag(of("showShare"), usual.showShare),
    change: one(CHANGES, "change", usual.change),
    showRank: flag(of("showRank"), usual.showRank),
    showMarks: flag(of("showMarks"), usual.showMarks),
    names: readLooks(of("names")),
    showDrawing: flag(of("showDrawing"), usual.showDrawing),
    height: one(HEIGHTS, "height", usual.height),
    showWindow: flag(of("showWindow"), usual.showWindow),
    showBefore: flag(of("showBefore"), usual.showBefore),
    showLevel: flag(of("showLevel"), usual.showLevel),
    showGoal: flag(of("showGoal"), usual.showGoal),
    showGrid: flag(of("showGrid"), usual.showGrid),
    color: one(SIDE_TONES, "color", usual.color),
    missColor: one(SIDE_TONES, "missColor", usual.missColor),
    showTotal: flag(of("showTotal"), usual.showTotal),
    totalName: wordOf(of("totalName")),
    valueName: wordOf(of("valueName")),
    format: one(FORMATS, "format", usual.format),
    decimals: decimalsOf(of("decimals")),
    abbreviate: one(ABBREVIATE, "abbreviate", usual.abbreviate),
    changeDecimals: decimalsOf(of("changeDecimals")),
    showCard: flag(of("showCard"), usual.showCard),
    showPlace: flag(of("showPlace"), usual.showPlace),
    showUsual: flag(of("showUsual"), usual.showUsual),
  };
}
