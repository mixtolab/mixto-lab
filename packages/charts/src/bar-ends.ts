/** The rounded tip of a bar, by the side it grows to (ADR 0198): four corners, from top left. */
import { chartScale } from "@mixto/core";

const R = chartScale.barRadius;
export const UP = [R, R, 0, 0];
export const DOWN = [0, 0, R, R];
export const SIDEWAYS = [0, R, R, 0];
export const BACKWARDS = [R, 0, 0, R];
