"use client";

/**
 * Asking whoever changes the data for something (ADR 0393): what is missing, something of a table or
 * of a model, or that a measure of a page be of all of them. It is asked from where it was missed.
 */
import { DATA_REQUEST_NOTE_MAX_LENGTH, type QuestionFormulas } from "@mixto/core";
import { Button, Dialog, TextArea } from "@mixto/ui";
import { Boxes, CircleCheck, ExternalLink, type LucideIcon, Sigma, Table2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactElement, useId, useMemo, useRef, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import type { NewDataRequest, RequestAbout } from "@/lib/data-requests/api";
import { createDataRequestClient } from "@/lib/data-requests/client";
import { requestsHref } from "@/lib/data-requests/href";
import { useRequestFailure } from "./failure";

export type Wanted =
  | { readonly kind: "data" }
  | {
      readonly kind: "change";
      readonly about: RequestAbout;
      /** What it is called, and its column or its measure if it is about one. */
      readonly name: string;
      readonly part?: string | undefined;
    }
  | {
      readonly kind: "measure";
      readonly modelId: string;
      readonly model: string;
      readonly name: string;
      readonly label: string;
      /** With the others of the page it is made with. */
      readonly measures: QuestionFormulas;
      readonly pageId: string;
    };

const ICONS: Readonly<Record<RequestAbout["kind"], LucideIcon>> = { dataset: Table2, model: Boxes };

const requestOf = (wanted: Wanted, note: string, pageId: string | undefined): NewDataRequest => {
  const from = pageId === undefined ? {} : { pageId };
  if (wanted.kind === "data") return { kind: "data", note, ...from };
  if (wanted.kind === "change") return { kind: "change", note, about: wanted.about, ...from };
  const { modelId, name, measures } = wanted;
  return { kind: "measure", note, modelId, name, measures, pageId: wanted.pageId };
};

export function AskData({
  slug,
  wanted,
  pageId,
  trigger,
  onClosed,
}: {
  slug: string;
  wanted: Wanted;
  /** The page whoever asks is building. */
  pageId?: string | undefined;
  /** The button it is asked with. Without it, it is open from the start. */
  trigger?: ReactElement;
  onClosed?: () => void;
}) {
  const t = useTranslations("dataRequests");
  const failure = useRequestFailure();
  const client = useMemo(() => createDataRequestClient(slug), [slug]);
  const form = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [open, turn] = useState(trigger === undefined);
  const setOpen = (next: boolean) => {
    turn(next);
    if (!next) onClosed?.();
  };
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [asked, setAsked] = useState(false);
  const { kind } = wanted;
  const needsNote = kind !== "measure";
  const building = pageId !== undefined || kind === "measure";
  const Icon = kind === "data" ? null : kind === "measure" ? Sigma : ICONS[wanted.about.kind];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // What was written and not asked for stays; the next one starts again.
        if (next && asked) {
          setAsked(false);
          setNote("");
        }
        if (next) setProblem(undefined);
      }}
      {...(trigger === undefined ? {} : { trigger })}
      title={t(`ask.${kind}`)}
      closeLabel={t("close")}
      initialFocus={field}
      footer={
        asked ? (
          <>
            <Link
              href={requestsHref(slug)}
              className={buttonSecondary}
              // What is being built stays where it is.
              {...(building ? { target: "_blank" } : {})}
            >
              {t("seeMine")}
              {building ? <ExternalLink aria-hidden className="size-4" /> : null}
            </Link>
            <Button onClick={() => setOpen(false)}>{t("close")}</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              form={form}
              loading={busy}
              disabled={needsNote && note.trim() === ""}
            >
              {t(kind === "measure" ? "propose" : "send")}
            </Button>
          </>
        )
      }
    >
      {asked ? (
        <p role="status" className="flex items-start gap-2 text-body">
          <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
          {t("asked")}
        </p>
      ) : (
        <form
          id={form}
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            // A window is drawn apart, but its submit still reaches the form it is opened from.
            event.stopPropagation();
            if (busy) return;
            setBusy(true);
            setProblem(undefined);
            const answer = await client.ask(requestOf(wanted, note, pageId));
            setBusy(false);
            if (answer.ok) setAsked(true);
            else setProblem(failure(answer));
          }}
        >
          {Icon === null || wanted.kind === "data" ? null : (
            <p className="flex min-w-0 items-center gap-2">
              <Icon aria-hidden className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 truncate font-strong">
                {wanted.kind === "measure" ? wanted.label : (wanted.part ?? wanted.name)}
              </span>
              {wanted.kind === "measure" || wanted.part !== undefined ? (
                <span className="min-w-0 truncate text-muted-foreground">
                  {t("of", { name: wanted.kind === "measure" ? wanted.model : wanted.name })}
                </span>
              ) : null}
            </p>
          )}
          <TextArea
            ref={field}
            label={t(`note.${kind}`)}
            rows={4}
            value={note}
            required={needsNote}
            error={problem}
            maxLength={DATA_REQUEST_NOTE_MAX_LENGTH}
            onChange={(event) => setNote(event.target.value)}
          />
        </form>
      )}
    </Dialog>
  );
}
