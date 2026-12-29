/**
 * The thread that applies shapes (ADR 0175). `shape-runner.ts` builds it. It receives the dataset
 * result and the shapes asked of it, and delivers one part per shape, in order: the applied shape or
 * the problem it had. If the group asks it for the turn, it comes back after the shape it is doing
 * and whoever asked goes on with the missing ones on another turn.
 *
 * An engine `AppError` crosses with its code and details: `shape_not_applicable` is the result of
 * that shape, and any other (a zone or a language that do not exist) belongs to the whole request
 * (`fatal`), as when the shape ran in the process thread. What is not an `AppError` ends the job as a
 * crash.
 *
 * A shape that is compared (ADR 0264) comes out with its alignment. If it cannot be compared, it
 * comes out all the same without it and with the reason: the comparison never leaves a shape without
 * its current data.
 *
 * It also runs the review of the data of a page before publishing it (ADR 0177): one part per widget,
 * with the same turn between one and another.
 */
import { type AppError, isAppError } from "@mixto/core";
import { type ShapeRequest, shapePacked, shapeResult } from "@mixto/query";
import { checkWidgetData } from "./page-references";
import { comparerOf } from "./shape-compare";
import {
  type ComparedPart,
  isPackedShapeJob,
  isReviewJob,
  isShapeJob,
  type ReviewPart,
  type ShapePart,
} from "./shape-protocol";
import { serveJobs } from "./worker-serve";

const failureOf = ({ code, message, details }: AppError) => ({ code, message, details });

serveJobs((request, emit, turnOver) => {
  if (isReviewJob(request)) {
    for (const task of request.widgets) {
      const check = checkWidgetData(request.page, request.facts, task);
      emit({ index: task.index, check } satisfies ReviewPart);
      if (turnOver()) return;
    }
    return;
  }
  if (!isShapeJob(request)) throw new Error("The shape job is malformed");
  // The rows arrive in a column table (`shape-runner.ts`); a request with rows, as is.
  const apply = isPackedShapeJob(request)
    ? (shape: ShapeRequest) => shapePacked(request.input, shape, request.context)
    : (shape: ShapeRequest) => shapeResult(request.input, shape, request.context);
  const compare = comparerOf(request);
  for (const [name, shape] of request.shapes) {
    let part: ShapePart;
    let compared: ComparedPart | undefined;
    try {
      const done = compare(name, shape);
      if (done !== null) {
        const { current, aligned } = done;
        emit({
          name,
          ok: true,
          result: current,
          compared: { ok: true, aligned },
        } satisfies ShapePart);
        if (turnOver()) return;
        continue;
      }
    } catch (error) {
      if (!isAppError(error) || error.code === "internal") throw error;
      compared = { ok: false, error: failureOf(error) };
    }
    try {
      part = { name, ok: true, result: apply(shape), compared };
    } catch (error) {
      if (!isAppError(error)) throw error;
      const failure = failureOf(error);
      if (error.details.reason !== "shape_not_applicable") {
        emit({ name, ok: false, error: failure, fatal: true } satisfies ShapePart);
        return;
      }
      part = { name, ok: false, error: failure };
    }
    emit(part);
    if (turnOver()) return;
  }
});
