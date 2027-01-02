"use client";

/** The star of a published page (ADR 0299). */
import { Button, Icon } from "@mixto/ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

export function FavoritePage({ url, favorite }: { url: string; favorite: boolean }) {
  const t = useTranslations("viewer.favorite");
  const router = useRouter();
  const [on, setOn] = useState(favorite);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function toggle() {
    const next = !on;
    setBusy(true);
    setFailed(false);
    setOn(next);
    const response = await fetch(url, { method: next ? "POST" : "DELETE" }).catch(() => null);
    setBusy(false);
    if (response?.ok) {
      // The sidebar is drawn by the server: it lists the mark after this.
      router.refresh();
      return;
    }
    setOn(!next);
    setFailed(true);
  }

  return (
    <div className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        icon
        aria-pressed={on}
        aria-label={t("label")}
        title={t("label")}
        loading={busy}
        onClick={toggle}
      >
        <Icon name="star" className={on ? "size-4 fill-current" : "size-4"} />
      </Button>
      <span role="status" className="text-caption text-danger not-empty:ml-2">
        {failed ? t("failed") : ""}
      </span>
    </div>
  );
}
