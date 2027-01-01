"use client";

/**
 * What was asked for about the data (ADR 0393). Whoever decides sees what everybody asked for, goes to
 * what it is about and answers it there; whoever asked, theirs and what they were told.
 */
import { DATA_REQUEST_ANSWER_MAX_LENGTH } from "@mixto/core";
import { Button, buttonClass, Sheet, TextArea } from "@mixto/ui";
import {
  Boxes,
  Check,
  CircleSlash,
  Inbox,
  type LucideIcon,
  Plus,
  Sigma,
  Table2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import type { DataRequestDecision, DataRequestDto } from "@/lib/data-requests/api";
import { createDataRequestClient } from "@/lib/data-requests/client";
import { datasetPageHref } from "@/lib/dataset-client";
import { modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import { useAppFormat } from "@/lib/use-format";
import { useRequestFailure } from "./failure";

const iconOf = ({ kind, about }: DataRequestDto): LucideIcon => {
  if (kind === "data") return Plus;
  if (kind === "measure") return Sigma;
  return about?.kind === "model" ? Boxes : Table2;
};

/** Where what it is about is seen; `null` if it is no longer there. */
function hrefOf(slug: string, { kind, about, part }: DataRequestDto): string | null {
  if (about === null) return null;
  if (about.kind === "dataset") {
    const column = part === null ? "" : `?column=${encodeURIComponent(part)}`;
    return `${datasetPageHref(slug, about.id)}${column}`;
  }
  // One that is proposed is not in the model yet.
  const place =
    part === null || kind === "measure" ? null : ({ kind: "measure", name: part } as const);
  return workspaceHref(slug, modelPath(about.id, place));
}

export function DataRequests({
  slug,
  initial,
  decides,
  open: startsOpen,
  ago,
}: {
  slug: string;
  initial: readonly DataRequestDto[];
  /** They change the data: they answer. */
  decides: boolean;
  /** Whoever arrives came for them. */
  open: boolean;
  ago: (at: string) => string;
}) {
  const t = useTranslations("dataRequests");
  const failure = useRequestFailure();
  const router = useRouter();
  const client = useMemo(() => createDataRequestClient(slug), [slug]);
  const [requests, setRequests] = useState(initial);
  const [open, setOpen] = useState(startsOpen);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const waiting = requests.filter((one) => one.state === "open");
  const answered = requests.filter((one) => one.state !== "open");

  /** Does something with one of them; `true` if it could. */
  const act = async (id: string, work: () => Promise<string | null>): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(id);
    setProblem(null);
    const text = await work();
    setBusy(null);
    if (text !== null) setProblem({ id, text });
    return text === null;
  };
  const decide = (id: string, decision: DataRequestDecision) =>
    act(id, async () => {
      const answer = await client.decide(id, decision);
      if (!answer.ok) return failure(answer);
      setRequests((all) => [
        ...all.filter((one) => one.state === "open" && one.id !== id),
        answer.value,
        ...all.filter((one) => one.state !== "open"),
      ]);
      // The model has one more, and the screen under this says so.
      if (decision.add) router.refresh();
      return null;
    });
  const withdraw = (id: string) =>
    act(id, async () => {
      const answer = await client.withdraw(id);
      if (!answer.ok) return failure(answer);
      setRequests((all) => all.filter((one) => one.id !== id));
      return null;
    });
  const list = (shown: readonly DataRequestDto[]) => (
    <ul className="flex flex-col divide-y">
      {shown.map((one) => (
        <Request
          key={one.id}
          slug={slug}
          request={one}
          decides={decides}
          ago={ago}
          busy={busy === one.id}
          problem={problem?.id === one.id ? problem.text : null}
          onDecide={(decision) => decide(one.id, decision)}
          onWithdraw={() => void withdraw(one.id)}
        />
      ))}
    </ul>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      title={t(decides ? "title" : "mine")}
      closeLabel={t("close")}
      trigger={
        <button type="button" className={buttonClass("secondary")}>
          <Inbox aria-hidden className="size-4 sm:hidden" />
          <span className="max-sm:sr-only">{t("title")}</span>
          {waiting.length === 0 ? null : (
            <span className="numeric rounded-pill bg-primary/12 px-1.5 text-caption text-primary">
              <span aria-hidden>{waiting.length}</span>
              <span className="sr-only">{t("waiting", { count: waiting.length })}</span>
            </span>
          )}
        </button>
      }
    >
      {requests.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">
          {t(decides ? "none" : "noneMine")}
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {waiting.length === 0 ? (
            <p className="text-muted-foreground">{t("nothingWaiting")}</p>
          ) : (
            list(waiting)
          )}
          {answered.length === 0 ? null : (
            <section aria-label={t("answered")} className="border-t pt-4">
              <h3 className="pb-1 text-caption text-muted-foreground">{t("answered")}</h3>
              {list(answered)}
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}

function Request({
  slug,
  request,
  decides,
  ago,
  busy,
  problem,
  onDecide,
  onWithdraw,
}: {
  slug: string;
  request: DataRequestDto;
  decides: boolean;
  ago: (at: string) => string;
  busy: boolean;
  problem: string | null;
  onDecide: (decision: DataRequestDecision) => Promise<boolean>;
  onWithdraw: () => void;
}) {
  const t = useTranslations("dataRequests");
  const format = useAppFormat();
  const [answering, setAnswering] = useState(false);
  const [answer, setAnswer] = useState("");
  const { kind, state, note, own, subject, partLabel, page, measures, part } = request;
  const Icon = iconOf(request);
  const href = hrefOf(slug, request);
  const name = kind === "data" ? t("moreData") : (partLabel ?? subject ?? "");
  /** The others of the page it is made with: they go to the model with it. */
  const others = Object.entries(measures ?? {}).flatMap(([own, one]) =>
    own === part ? [] : [one.label],
  );
  const open = state === "open";
  const close = async (decision: DataRequestDecision) => {
    if (await onDecide(decision)) setAnswering(false);
  };
  const said = (next: "done" | "declined") =>
    void close({ state: next, answer: answer.trim() === "" ? null : answer });
  return (
    <li className="flex gap-3 py-4 first:pt-0 last:pb-0">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <p className="min-w-0 break-words">
            {href === null ? (
              <span className="font-strong">{name}</span>
            ) : (
              <Link href={href} className="font-strong underline-offset-4 hover:underline">
                {name}
              </Link>
            )}
            {partLabel === null || subject === null ? null : (
              <span className="text-muted-foreground"> {t("of", { name: subject })}</span>
            )}
            {href === null && kind !== "data" ? (
              <span className="text-muted-foreground"> · {t("gone")}</span>
            ) : null}
          </p>
          <span className="shrink-0 text-caption text-muted-foreground">{ago(request.at)}</span>
        </div>
        {request.formula === null ? null : (
          <code className="font-mono text-support break-words">{request.formula}</code>
        )}
        {others.length === 0 ? null : (
          <p className="text-support text-muted-foreground">
            {t("with", { names: format.list(others) })}
          </p>
        )}
        {note === "" ? null : <p className="break-words whitespace-pre-line">{note}</p>}
        {own && page === null ? null : (
          <p className="text-caption text-muted-foreground">
            {own ? null : (request.askedBy ?? t("somebody"))}
            {own || page === null ? null : " · "}
            {page === null ? null : (
              <Link
                href={workspaceHref(slug, `/pages/${page.id}`)}
                className="underline-offset-4 hover:underline"
              >
                {page.name}
              </Link>
            )}
          </p>
        )}
        {open ? null : (
          <p className="flex items-start gap-2 text-support">
            {state === "done" ? (
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
            ) : (
              <CircleSlash aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 break-words">
              <b className="font-strong">{t(`state.${state}`)}</b>
              {request.decidedBy === null ? null : (
                <span className="text-muted-foreground"> · {request.decidedBy}</span>
              )}
              {request.answer === null ? null : (
                <span className="block whitespace-pre-line">{request.answer}</span>
              )}
            </span>
          </p>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-support text-danger">
            {problem}
          </p>
        )}
        {!open ? null : answering ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              said("done");
            }}
          >
            <TextArea
              label={t("answer")}
              rows={2}
              value={answer}
              maxLength={DATA_REQUEST_ANSWER_MAX_LENGTH}
              onChange={(event) => setAnswer(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={busy}>
                {t("state.done")}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => said("declined")}>
                {t("state.declined")}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => setAnswering(false)}>
                {t("cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2 empty:hidden">
            {decides && kind === "measure" && request.about !== null ? (
              <Button loading={busy} onClick={() => void close({ state: "done", add: true })}>
                {t("add")}
              </Button>
            ) : null}
            {decides ? (
              <Button variant="secondary" disabled={busy} onClick={() => setAnswering(true)}>
                {t("toAnswer")}
              </Button>
            ) : null}
            {own ? (
              <Button variant="ghost" disabled={busy} onClick={onWithdraw}>
                {t("withdraw")}
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </li>
  );
}
