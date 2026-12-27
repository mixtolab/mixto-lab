/**
 * El hilo que aplica formas (ADR 0175). Lo arma `shape-runner.ts`. Recibe el resultado del dataset
 * y las formas que se le piden, y entrega una parte por forma, en orden: la forma aplicada o el
 * problema que tuvo. Si el grupo le pide el turno, vuelve después de la forma que está haciendo y
 * quien pidió sigue con las que faltan en otra vuelta.
 *
 * Un `AppError` del motor cruza con su código y sus detalles: `shape_not_applicable` es el
 * resultado de esa forma, y cualquier otro (una zona o un idioma que no existen) es del pedido entero
 * (`fatal`), como cuando la forma corría en el hilo del proceso. Lo que no es `AppError` termina el
 * trabajo como caída.
 *
 * Una forma que se compara (ADR 0264) sale con su alineado. Si no se puede comparar, sale igual sin
 * él y con la razón: la comparación nunca deja a una forma sin sus datos actuales.
 *
 * También corre la revisión de los datos de una página antes de publicarla (ADR 0177): una parte
 * por widget, con el mismo turno entre una y otra.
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
  // Las filas llegan en una tabla por columnas (`shape-runner.ts`); un pedido con filas, tal cual.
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
