/** Which data models a page version declares (ADR 0246). */
import { pageVersion } from "@mixto/db";
import { type SQL, sql } from "drizzle-orm";

/**
 * Condition on `page_version`: its document declares this model in `models`. It reads the saved
 * document, as it arrived: that is why it compares the ids in lowercase.
 */
export const versionDeclaresModel = (modelId: string): SQL =>
  sql`exists (select 1 from jsonb_each(coalesce(${pageVersion.document} -> 'models', '{}'::jsonb))
      as declared where lower(declared.value ->> 'id') = ${modelId.toLowerCase()})`;
