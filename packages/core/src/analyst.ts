/** Limits of the analyst on the screen (ADR 0300). */

/** Questions a person may ask in 24 hours unless the workspace says otherwise. */
export const ANALYST_QUESTIONS_PER_DAY_DEFAULT = 30;
export const ANALYST_QUESTIONS_PER_DAY_MAX = 1_000;
export const ANALYST_QUESTION_MAX_LENGTH = 500;
export const ANALYST_API_KEY_MAX_LENGTH = 500;

/** How a question to the model ended. */
export const ANALYST_TURN_OUTCOMES = ["ok", "failed"] as const;
export type AnalystTurnOutcome = (typeof ANALYST_TURN_OUTCOMES)[number];
