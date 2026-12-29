/** The shape of what goes into and comes out of the sample route (ADR 0304). */
import { z } from "zod";
import { LOCALES } from "@/i18n/locales";

export const createSampleBody = z.strictObject({ locale: z.enum(LOCALES) });
export const createdSampleDto = z.strictObject({ page: z.string() });
