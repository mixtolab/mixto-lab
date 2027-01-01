"use client";

import { useTranslations } from "next-intl";
import type { ApiFailure } from "@/lib/dataset-client";

const OWN = ["too_many_requests", "request_closed", "unknown_target", "not_found", "forbidden"];

/** Why it could not be asked for or answered. */
export function useRequestFailure(): (failure: ApiFailure) => string {
  const t = useTranslations("dataRequests.errors");
  const models = useTranslations("models.errors");
  return ({ code, reason }) => {
    const own = [reason, code].find((one) => one !== null && OWN.includes(one));
    if (own) return t(own as "not_found");
    // Adding a measure can be rejected by its model.
    const key = (reason ?? code) as "unexpected";
    return models.has(key) ? models(key) : t("other");
  };
}
