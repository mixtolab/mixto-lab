"use client";

/** The «Share» button of a published page (ADR 0298). */
import { Button, Icon, inputClass } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { copyAddress } from "@/lib/viewer/share";

const COPIED_MS = 3_000;

export function SharePage() {
  const t = useTranslations("viewer.share");
  const [copied, setCopied] = useState(false);
  // The address to copy by hand, when the browser would not do it.
  const [manual, setManual] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        onClick={async () => {
          const address = window.location.href;
          const outcome = await copyAddress(navigator.clipboard, address);
          setCopied(outcome === "copied");
          setManual(outcome === "manual" ? address : null);
        }}
      >
        <Icon name={copied ? "check" : "share"} />
        {t("button")}
      </Button>
      <span role="status" className="text-caption text-muted-foreground">
        {copied ? t("copied") : ""}
      </span>
      {manual === null ? null : (
        <input
          readOnly
          aria-label={t("manual")}
          value={manual}
          onFocus={(event) => event.currentTarget.select()}
          className={`${inputClass} min-w-0`}
        />
      )}
    </div>
  );
}
