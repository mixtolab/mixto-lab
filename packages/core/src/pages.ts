/**
 * What applies to a saved page, outside its document (ADR 0159): the caps of its details and of its
 * versions. The app and the database use the same numbers.
 */
export const PAGE_TITLE_NAME_MAX_LENGTH = 200;
export const PAGE_SLUG_MAX_LENGTH = 80;
export const PAGE_FOLDER_MAX_LENGTH = 300;
export const PAGE_NOTE_MAX_LENGTH = 500;
/** Lowercase letters, numbers and single hyphens in between: it goes in the web address. */
export const PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
