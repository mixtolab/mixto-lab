"use client";

/** The «Share» button of a published page (ADR 0298). */
import { Button, Icon, inputClass } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { copyAddress } from "@/lib/viewer/share";
import { ICON_ON_PHONE } from "./bar-classes";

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
    <div className="flex min-w-0 items-center">
      <Button
        variant="secondary"
        className={ICON_ON_PHONE}
        onClick={async () => {
          const address = window.location.href;
          const outcome = await copyAddress(navigator.clipboard, address);
          setCopied(outcome === "copied");
          setManual(outcome === "manual" ? address : null);
        }}
      >
        <Icon name={copied ? "check" : "share"} />
        <span className="max-md:sr-only">{t("button")}</span>
      </Button>
      <span role="status" className="text-caption text-muted-foreground not-empty:ml-2">
        {copied ? t("copied") : ""}
      </span>
      {manual === null ? null : (
        <input
          readOnly
          aria-label={t("manual")}
          value={manual}
          onFocus={(event) => event.currentTarget.select()}
          className={`${inputClass} ml-2 min-w-0`}
        />
      )}
    </div>
  );
}
