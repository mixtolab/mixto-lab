/**
 * What is asked for about the data by whoever uses it and does not change it (ADR 0393): data that is
 * missing, a change in what there is, or a measure of a page for everybody.
 */
export const DATA_REQUEST_KINDS = ["data", "change", "measure"] as const;
export type DataRequestKind = (typeof DATA_REQUEST_KINDS)[number];

export const DATA_REQUEST_STATES = ["open", "done", "declined"] as const;
export type DataRequestState = (typeof DATA_REQUEST_STATES)[number];

/** How much is written on asking and on answering. */
export const DATA_REQUEST_NOTE_MAX_LENGTH = 1000;
export const DATA_REQUEST_ANSWER_MAX_LENGTH = 500;

/** How many a person can have waiting: whoever decides has to be able to read them. */
export const DATA_REQUESTS_OPEN_MAX = 50;
