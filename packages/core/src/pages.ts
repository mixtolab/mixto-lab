/**
 * Lo que vale para una página guardada, fuera de su documento (ADR 0159): los topes de la ficha y
 * de sus versiones. La app y la base usan los mismos números.
 */
export const PAGE_TITLE_NAME_MAX_LENGTH = 200;
export const PAGE_SLUG_MAX_LENGTH = 80;
export const PAGE_FOLDER_MAX_LENGTH = 300;
export const PAGE_NOTE_MAX_LENGTH = 500;
/** Minúsculas, números y guiones sueltos entre medio: va en la dirección web. */
export const PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
