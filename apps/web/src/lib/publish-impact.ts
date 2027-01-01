/**
 * What publishing a dataset or a model would stop working (ADR 0358), as its routes answer it and
 * the editors show it before publishing.
 */
import { z } from "zod";

const pieceDto = z.strictObject({
  /** `null`: it has no title of its own, and `type` says what it is. */
  title: z.string().nullable(),
  /** The name of the widget type in each language; `null` for what is not a widget. */
  type: z.strictObject({ es: z.string(), en: z.string() }).nullable(),
  /** What it would no longer find. Empty: it is still there, and no longer fits. */
  missing: z.array(z.string()),
});

export const publishImpactDto = z.strictObject({
  /** All that uses it was looked at. If not, what is listed may not be all. */
  complete: z.boolean(),
  broken: z.array(
    z.strictObject({
      kind: z.enum(["page", "data_model"]),
      /** Empty, like the name and its pieces, if whoever asks cannot see it. */
      id: z.string(),
      name: z.string(),
      pieces: z.array(pieceDto),
    }),
  ),
  /**
   * The datasets that read from this one, when it loses a column or changes its type: whether they
   * need it is only known by running them.
   */
  readers: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});
export type PublishImpactDto = z.output<typeof publishImpactDto>;

/** Whether there is something to say before publishing. */
export const impactMatters = ({ complete, broken, readers }: PublishImpactDto): boolean =>
  !complete || broken.length > 0 || readers.length > 0;
