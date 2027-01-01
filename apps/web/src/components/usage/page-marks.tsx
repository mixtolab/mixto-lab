"use client";

/**
 * The marks of the drawing of the use: a circle, or a tag for a page with no size to show. All answer
 * the same: pointing at one says what is known of it, and touching it, or Enter, leaves that open with
 * the way to the page.
 */
import { Popover } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from "react";
import { workspaceHref } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { type Circle, LINE } from "@/lib/usage/heaps";
import type { UsedPage } from "@/lib/usage/page-usage";
import { useAppFormat } from "@/lib/use-format";
import { PageFacts, useWhen } from "./page-facts";

type Mark = Element & { focus(): void };

const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  Home: Number.NEGATIVE_INFINITY,
  End: Number.POSITIVE_INFINITY,
};

/** What a mark needs to answer to the mouse, the finger and the keyboard. */
export type MarkProps = (page: UsedPage) => {
  role: "button";
  tabIndex: number;
  "data-page-mark": "";
  onFocus: () => void;
  "aria-label": string;
  onPointerEnter: (event: PointerEvent<Mark>) => void;
  onPointerLeave: () => void;
  onClick: (event: { currentTarget: Mark }) => void;
  onKeyDown: (event: KeyboardEvent<Mark>) => void;
};

/** `behind` says whether a page is among those left behind: opening it would take it out of them. */
export function PageMarks({
  slug,
  behind,
  first,
  children,
}: {
  slug: string;
  behind: (page: UsedPage) => boolean;
  /** Where the keyboard comes in: it is one stop, and the arrows go through the marks. */
  first: (id: string | null) => string | null;
  children: (mark: MarkProps) => ReactNode;
}) {
  const t = useTranslations("usage");
  const format = useAppFormat();
  const when = useWhen();
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<Mark | null>(null);
  const [pointed, setPointed] = useState<{ page: UsedPage; x: number; y: number } | null>(null);
  const [chosen, setChosen] = useState<UsedPage | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const stop = first(current);

  const choose = (page: UsedPage, mark: Mark) => {
    anchor.current = mark;
    setPointed(null);
    setChosen(page);
  };
  const markOf: MarkProps = (page) => ({
    role: "button",
    tabIndex: page.id === stop ? 0 : -1,
    "data-page-mark": "",
    onFocus: () => setCurrent(page.id),
    "aria-label":
      page.opens > 0
        ? t("markOpened", {
            name: page.name,
            count: page.opens,
            opens: format.number(page.opens),
            when: when(page),
          })
        : t("mark", { name: page.name, when: when(page) }),
    onPointerEnter: (event) => {
      if (event.pointerType !== "mouse" || box.current === null) return;
      const mark = event.currentTarget.getBoundingClientRect();
      const around = box.current.getBoundingClientRect();
      setPointed({
        page,
        x: mark.left + mark.width / 2 - around.left,
        y: mark.top - around.top,
      });
    },
    onPointerLeave: () => setPointed(null),
    onClick: (event) => choose(page, event.currentTarget),
    onKeyDown: (event) => {
      const way = STEPS[event.key];
      if (way !== undefined) {
        // Only those in view: the drawing is in the page twice, for a wide place and a narrow one.
        const marks = [
          ...(box.current?.querySelectorAll<SVGElement>("[data-page-mark]") ?? []),
        ].filter((one) => one.getClientRects().length > 0);
        const at = marks.indexOf(event.currentTarget as unknown as SVGElement);
        event.preventDefault();
        marks[Math.min(Math.max(at + way, 0), marks.length - 1)]?.focus();
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      choose(page, event.currentTarget);
    },
  });

  // Over the mark, and never out of the drawing by a side. The server draws none, and no `style`
  // attribute goes in what it sends: the policy of the app would block it.
  const place = useCallback(
    (tip: HTMLDivElement | null) => {
      if (tip === null || pointed === null || box.current === null) return;
      const room = box.current.clientWidth;
      const left = Math.min(
        Math.max(pointed.x - tip.offsetWidth / 2, 4),
        Math.max(4, room - tip.offsetWidth - 4),
      );
      const above = pointed.y - tip.offsetHeight - 6;
      tip.style.left = `${left}px`;
      tip.style.top = `${above}px`;
    },
    [pointed],
  );

  return (
    <div ref={box} className="relative">
      {children(markOf)}
      {pointed === null || chosen !== null ? null : (
        <div
          ref={place}
          aria-hidden
          data-usage-tip=""
          className="pointer-events-none absolute layer-popover rounded-theme border bg-menu p-3 text-menu-foreground shadow-floating"
        >
          <PageFacts page={pointed.page} />
        </div>
      )}
      <Popover
        anchor={anchor}
        label={chosen?.name ?? ""}
        open={chosen !== null}
        onOpenChange={(open) => {
          if (!open) setChosen(null);
        }}
      >
        {chosen === null ? null : (
          <div className="flex flex-col gap-3">
            <PageFacts page={chosen} />
            <div className="flex gap-4 border-t pt-2 text-body font-emphasis text-primary">
              {behind(chosen) ? null : (
                <Link className="hover:underline" href={pageHref(slug, chosen.slug)}>
                  {t("open")}
                </Link>
              )}
              <Link className="hover:underline" href={workspaceHref(slug, `/pages/${chosen.id}`)}>
                {t("edit")}
              </Link>
            </div>
          </div>
        )}
      </Popover>
    </div>
  );
}

/** A page as a circle, inside its mark (`group/mark`). `past`: it is among those left behind. */
export function CircleShape({ circle, past }: { circle: Circle; past: boolean }) {
  const format = useAppFormat();
  const { page, x, y, r, lines, size, figure } = circle;
  const rows = lines.length + (figure ? 1 : 0);
  const first = y - ((rows - 1) * LINE) / 2 + size / 3;
  return (
    <>
      <circle
        cx={x}
        cy={y}
        r={Math.max(2, r - 1)}
        className={`motion-colors group-focus-visible/mark:stroke-ring group-focus-visible/mark:stroke-2 ${
          past
            ? "fill-background stroke-muted-foreground group-hover/mark:fill-muted"
            : "fill-chart-1/20 group-hover/mark:fill-chart-1/40"
        }`}
      />
      {lines.map((line, at) => (
        <text
          key={line}
          x={x}
          y={first + at * LINE}
          fontSize={size}
          textAnchor="middle"
          className="pointer-events-none fill-foreground"
        >
          {line}
        </text>
      ))}
      {figure ? (
        <text
          x={x}
          y={first + lines.length * LINE}
          fontSize={11}
          textAnchor="middle"
          className="pointer-events-none fill-muted-foreground numeric"
        >
          {format.number(page.opens)}
        </text>
      ) : null}
    </>
  );
}
