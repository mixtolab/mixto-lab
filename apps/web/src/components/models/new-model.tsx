"use client";

import {
  DATA_MODEL_DESCRIPTION_MAX_LENGTH,
  DATA_MODEL_NAME_MAX_LENGTH,
} from "@mixto/core/data-model";
import { Button, Dialog, TextArea, TextField } from "@mixto/ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { createModelClient } from "@/lib/model-client";
import { workspaceHref } from "@/lib/nav";

/** The «Nuevo modelo» button: asks for name and description and opens its editor. */
export function NewModel({
  slug,
  variant = "primary",
}: {
  slug: string;
  variant?: "primary" | "secondary";
}) {
  const t = useTranslations("models.create");
  const errors = useTranslations("models.errors");
  const router = useRouter();
  const client = useMemo(() => createModelClient(slug), [slug]);
  const form = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button variant={variant}>{t("title")}</Button>}
      title={t("title")}
      closeLabel={t("close")}
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
          <Button type="submit" form={form} loading={busy} disabled={name.trim() === ""}>
            {busy ? t("creating") : t("create")}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setProblem(undefined);
          const response = await client.create({
            name,
            description: description.trim() === "" ? null : description,
          });
          if (response.ok) {
            router.push(workspaceHref(slug, `/models/${response.value.id}`));
            return;
          }
          const key = (response.reason ?? response.code) as "unexpected";
          setProblem(errors.has(key) ? errors(key) : errors("unexpected"));
          setBusy(false);
        }}
      >
        <TextField
          label={t("name")}
          hint={t("nameHint")}
          error={problem}
          required
          value={name}
          maxLength={DATA_MODEL_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
        />
        <TextArea
          label={t("description")}
          rows={2}
          value={description}
          maxLength={DATA_MODEL_DESCRIPTION_MAX_LENGTH}
          onChange={(e) => setDescription(e.target.value)}
        />
      </form>
    </Dialog>
  );
}
