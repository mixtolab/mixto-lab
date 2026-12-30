"use client";

import { Button, buttonClass, Icon } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Panel } from "@/components/panel";

/** What a button of the list does here, without leaving the home. */
export type TodoAct =
  | {
      readonly kind: "publish";
      readonly pageId: string;
      readonly versionId: string;
      readonly number: number;
    }
  | { readonly kind: "refresh"; readonly datasetId: string };

export interface Todo {
  /** Of the thing and of how it is: if it changes again, it is another one. */
  readonly key: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string | null;
  readonly href: string;
  /** What the link that opens it says. */
  readonly go: string;
  readonly act?: TodoAct & {
    readonly label: string;
    readonly busy: string;
    readonly failed: string;
  };
}

/** How many are shown before asking for the rest. */
const FIRST = 4;

function Item({
  todo,
  run,
  onDone,
}: {
  todo: Todo;
  run: (act: TodoAct) => Promise<boolean>;
  onDone: () => void;
}) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const { act } = todo;
  async function start(what: TodoAct) {
    setState("busy");
    if (await run(what)) onDone();
    else setState("failed");
  }
  return (
    <li className="enter-row flex min-w-0 gap-3 border-t px-4 py-3">
      {todo.icon}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 @lg:flex-row @lg:flex-wrap @lg:items-center">
        <div className="min-w-0 flex-1">
          <p className="break-words text-body font-emphasis">{todo.title}</p>
          {todo.detail === null ? null : (
            <p className="break-words text-caption text-muted-foreground">{todo.detail}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {act === undefined ? null : (
            <Button variant="secondary" loading={state === "busy"} onClick={() => void start(act)}>
              {state === "busy" ? act.busy : act.label}
            </Button>
          )}
          <Link href={todo.href} className={buttonClass(act === undefined ? "secondary" : "ghost")}>
            {todo.go}
          </Link>
        </div>
        {state === "failed" && act !== undefined ? (
          <p role="alert" className="text-caption text-danger">
            {act.failed}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** What needs someone, with the button that solves it (ADR 0306). */
export function TodoList({
  todos,
  waiting,
  run,
  onDone,
}: {
  todos: readonly Todo[];
  /** Some figures have not arrived: it is not yet known if there is nothing. */
  waiting: boolean;
  run: (act: TodoAct) => Promise<boolean>;
  onDone: (key: string) => void;
}) {
  const t = useTranslations("home.todo");
  const [all, setAll] = useState(false);
  const [told, setTold] = useState("");
  const shown = all ? todos : todos.slice(0, FIRST);
  return (
    <Panel
      title={t("title")}
      actions={
        todos.length === 0 ? null : (
          <span className="numeric text-body text-muted-foreground">{todos.length}</span>
        )
      }
    >
      <p aria-live="polite" className="sr-only">
        {told}
      </p>
      {todos.length === 0 ? (
        <div
          className={`flex flex-col items-center gap-1 border-t px-4 py-6 text-center text-body ${waiting ? "invisible" : ""}`}
        >
          <Icon name="success" className="size-5 text-success" />
          <p className="font-emphasis">{t("clear")}</p>
          <p className="text-muted-foreground">{t("nothing")}</p>
        </div>
      ) : (
        <ul className="@container flex flex-col">
          {shown.map((todo) => (
            <Item
              key={todo.key}
              todo={todo}
              run={run}
              onDone={() => {
                setTold(t("done", { title: todo.title }));
                onDone(todo.key);
              }}
            />
          ))}
        </ul>
      )}
      {todos.length > shown.length ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="border-t px-4 py-2.5 text-left text-caption font-emphasis text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          {t("more", { count: todos.length - shown.length })}
        </button>
      ) : null}
    </Panel>
  );
}
