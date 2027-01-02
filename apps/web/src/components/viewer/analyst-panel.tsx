"use client";

/**
 * «What the analyst noticed» on a published page (ADR 0300). Nothing is sent to the model until
 * the person asks, and what is shown is only what the server could check against the data.
 */
import { Button, Icon } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { DATA_PROTOCOL } from "@/lib/viewer/protocol";
import { ICON_ON_PHONE } from "./bar-classes";

const QUESTION_ID = "analyst-question";
const QUESTION_MAX = 500;

export interface AnalystView {
  readonly url: string;
  readonly versionId: string;
  readonly widgets: readonly string[];
  readonly variables: Readonly<Record<string, unknown>>;
}

interface Answer {
  readonly lines: readonly string[];
  readonly removed: number;
  readonly unread: number;
  readonly cut: boolean;
  readonly shortened: boolean;
}

const FAILURES = [
  "analyst_daily_limit",
  "analyst_key_rejected",
  "analyst_rate_limited",
  "analyst_off",
  "stale_page_version",
] as const;
type Failure = (typeof FAILURES)[number] | "failed";

async function ask(view: AnalystView, question?: string): Promise<Answer | Failure> {
  const { url, versionId, widgets, variables } = view;
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ protocol: DATA_PROTOCOL, versionId, widgets, variables, question }),
  }).catch(() => null);
  if (response === null) return "failed";
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body !== null) return body as Answer;
  const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details
    ?.reason;
  return FAILURES.find((one) => one === reason) ?? "failed";
}

/** The header's «Ask»: takes the person to the question field. */
export function AskButton() {
  const t = useTranslations("viewer.analyst");
  return (
    <Button
      variant="secondary"
      className={ICON_ON_PHONE}
      onClick={() => document.getElementById(QUESTION_ID)?.focus()}
    >
      <Icon name="sparkles" className="size-4" />
      <span className="max-md:sr-only">{t("ask")}</span>
    </Button>
  );
}

function Reply({ reply }: { reply: Answer | Failure }) {
  const t = useTranslations("viewer.analyst");
  if (typeof reply === "string") {
    return <p className="text-body text-danger">{t(`failures.${reply}`)}</p>;
  }
  return (
    <>
      {reply.lines.map((line) => (
        <p key={line} className="text-body">
          {line}
        </p>
      ))}
      {reply.lines.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("nothing")}</p>
      ) : null}
      {reply.removed > 0 ? (
        <p className="text-caption text-muted-foreground">{t("removed")}</p>
      ) : null}
      {reply.unread > 0 ? (
        <p className="text-caption text-muted-foreground">{t("unread")}</p>
      ) : null}
      {reply.cut ? <p className="text-caption text-muted-foreground">{t("cut")}</p> : null}
      {reply.shortened ? (
        <p className="text-caption text-muted-foreground">{t("shortened")}</p>
      ) : null}
    </>
  );
}

export function AnalystPanel(view: AnalystView) {
  const t = useTranslations("viewer.analyst");
  const [findings, setFindings] = useState<Answer | Failure | null>(null);
  const [reply, setReply] = useState<{ question: string; answer: Answer | Failure } | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState<"findings" | "question" | null>(null);

  async function load() {
    setBusy("findings");
    setFindings(await ask(view));
    setBusy(null);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const asked = question.trim();
    if (asked === "" || busy !== null) return;
    setBusy("question");
    setReply({ question: asked, answer: await ask(view, asked) });
    setBusy(null);
  }

  return (
    <section
      aria-label={t("title")}
      className="flex min-w-0 flex-col gap-3 rounded-theme-large border bg-card p-4 text-card-foreground"
    >
      <header>
        <h2 className="text-body font-strong">{t("title")}</h2>
        <p className="text-caption text-muted-foreground">{t("checked")}</p>
      </header>
      <div role="status" className="flex flex-col gap-2">
        {findings === null ? null : <Reply reply={findings} />}
      </div>
      {findings === null || typeof findings === "string" ? (
        <div>
          <Button variant="secondary" loading={busy === "findings"} onClick={load}>
            {t("findings")}
          </Button>
        </div>
      ) : null}
      <div role="status" className="flex flex-col gap-2">
        {reply === null ? null : (
          <>
            <p className="text-body font-emphasis">{reply.question}</p>
            <Reply reply={reply.answer} />
          </>
        )}
      </div>
      <form onSubmit={send} className="flex flex-col gap-2 sm:flex-row">
        <input
          id={QUESTION_ID}
          type="text"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={QUESTION_MAX}
          placeholder={t("question")}
          aria-label={t("question")}
          className={`${inputClass} min-w-0 flex-1`}
        />
        <Button type="submit" variant="secondary" loading={busy === "question"}>
          {t("ask")}
        </Button>
      </form>
    </section>
  );
}
