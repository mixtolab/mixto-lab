"use client";

/** Bringing a table from the place for data: what comes next is its model or, on its own, itself. */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ComponentProps, useCallback } from "react";
import type { Brought } from "@/lib/bring/api";
import { newQueryHref } from "@/lib/bring/client";
import { datasetPageHref } from "@/lib/dataset-client";
import { modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import { BringScreen } from "./bring-screen";

export function BringPlace({
  slug,
  ...rest
}: Pick<
  ComponentProps<typeof BringScreen>,
  "slug" | "files" | "canConnect" | "environment" | "start" | "modelId"
>) {
  const t = useTranslations("nav");
  const router = useRouter();
  const onBrought = useCallback(
    ({ datasetId, model }: Brought) =>
      router.push(
        model === null
          ? datasetPageHref(slug, datasetId)
          : workspaceHref(slug, modelPath(model.id)),
      ),
    [router, slug],
  );
  return (
    <BringScreen
      slug={slug}
      {...rest}
      back={workspaceHref(slug, "/data")}
      backLabel={t("data")}
      apart={false}
      onSql={(connectionId) => router.push(newQueryHref(slug, connectionId))}
      onBrought={onBrought}
    />
  );
}
