"use client";

/**
 * The drawing of the use where there is room for it (ADR 0401): a heap per group, over one floor, and
 * the limit that says from where a page counts as left behind. The limit is dragged, moved with the
 * arrows or chosen with the buttons of the header.
 */
import { useWidth } from "@mixto/widgets-kit/measured";
import { useTranslations } from "next-intl";
import { type PointerEvent, useMemo, useRef } from "react";
import { HEAPS_FOOT, HEAPS_HEIGHT, heaps, TAG_HEIGHT } from "@/lib/usage/heaps";
import { USAGE_GROUPS, type UsageLimit, type UsedPage } from "@/lib/usage/page-usage";
import { useAppFormat } from "@/lib/use-format";
import { CircleShape, type MarkProps } from "./page-marks";

const HEIGHT = HEAPS_HEIGHT + HEAPS_FOOT;

export function UsageHeaps({
  pages,
  sinceDays,
  limit,
  limits,
  onLimit,
  behind,
  mark,
}: {
  pages: readonly UsedPage[];
  sinceDays: number;
  limit: UsageLimit | null;
  limits: readonly UsageLimit[];
  onLimit: (limit: UsageLimit) => void;
  behind: (page: UsedPage) => boolean;
  mark: MarkProps;
}) {
  const t = useTranslations("usage");
  const format = useAppFormat();
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box) ?? 0;
  const drawn = useMemo(
    () => (width > 0 ? heaps(pages, sinceDays, width) : null),
    [pages, sinceDays, width],
  );
  /** Where each limit falls: at the end of its group. */
  const ends = new Map(
    limits.map((one) => {
      const id = USAGE_GROUPS.find(({ upTo }) => upTo === one)?.id;
      const group = drawn?.groups.find((each) => each.id === id);
      return [one, group ? group.x + group.width : 0];
    }),
  );
  const edge = limit === null ? null : (ends.get(limit) ?? null);

  const follow = (event: PointerEvent<SVGGElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || box.current === null) return;
    const x = event.clientX - box.current.getBoundingClientRect().left;
    const nearest = [...ends].reduce((a, b) => (Math.abs(b[1] - x) < Math.abs(a[1] - x) ? b : a));
    if (nearest[0] !== limit) onLimit(nearest[0]);
  };
  const step = (key: string): UsageLimit | undefined => {
    const at = limit === null ? -1 : limits.indexOf(limit);
    if (key === "ArrowLeft" || key === "ArrowDown") return limits[Math.max(0, at - 1)];
    if (key === "ArrowRight" || key === "ArrowUp")
      return limits[Math.min(limits.length - 1, at + 1)];
    if (key === "Home") return limits[0];
    if (key === "End") return limits.at(-1);
    return undefined;
  };

  return (
    <div ref={box} className="h-112">
      {drawn === null ? null : (
        // biome-ignore lint/a11y/useSemanticElements: an SVG drawing has no `fieldset`
        <svg
          width={width}
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          role="group"
          aria-label={t("drawing")}
          className="block touch-pan-y"
        >
          {edge === null ? null : (
            <rect x={edge} width={width - edge} height={HEIGHT} className="fill-muted/60" />
          )}
          <path d={`M0 ${HEAPS_HEIGHT}H${width}`} className="stroke-border" />
          <g>
            {drawn.circles.map((circle) => (
              <g
                key={circle.page.id}
                {...mark(circle.page)}
                className="group/mark cursor-pointer outline-none"
              >
                <CircleShape circle={circle} past={behind(circle.page)} />
              </g>
            ))}
            {drawn.tags.map(({ page, x, y, width: wide, text }) => (
              <g key={page.id} {...mark(page)} className="group/mark cursor-pointer outline-none">
                <rect
                  x={x}
                  y={y}
                  width={wide}
                  height={TAG_HEIGHT}
                  rx={6}
                  className="fill-card stroke-border-strong motion-colors group-hover/mark:fill-accent group-focus-visible/mark:stroke-2 group-focus-visible/mark:stroke-ring"
                />
                <text
                  x={x + 8}
                  y={y + 16}
                  fontSize={12}
                  className="pointer-events-none fill-foreground"
                >
                  {text}
                </text>
              </g>
            ))}
          </g>
          {drawn.groups.map(({ id, x, count }) => (
            <g key={id}>
              <text
                x={x + 10}
                y={HEAPS_HEIGHT + 19}
                fontSize={12}
                className="fill-muted-foreground"
              >
                {t(`groups.${id}`)}
              </text>
              <text
                x={x + 10}
                y={HEAPS_HEIGHT + 36}
                fontSize={13}
                className={`numeric ${count === 0 ? "fill-muted-foreground" : "fill-foreground font-strong"}`}
              >
                {format.number(count)}
              </text>
            </g>
          ))}
          {edge === null || limit === null ? null : (
            <g
              role="slider"
              tabIndex={0}
              aria-label={t("limit")}
              aria-valuemin={limits[0]}
              aria-valuemax={limits.at(-1)}
              aria-valuenow={limit}
              aria-valuetext={t(`limits.d${limit}`)}
              transform={`translate(${edge} 0)`}
              className="group/limit cursor-ew-resize touch-none outline-none"
              onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
              onPointerMove={follow}
              onKeyDown={(event) => {
                const next = step(event.key);
                if (next === undefined) return;
                event.preventDefault();
                onLimit(next);
              }}
            >
              <rect x={-12} width={24} height={HEIGHT} className="fill-transparent" />
              <path
                d={`M0 0V${HEIGHT}`}
                strokeDasharray="3 3"
                strokeWidth={1.5}
                className="stroke-foreground"
              />
              <rect
                x={-37}
                y={10}
                width={74}
                height={24}
                rx={6}
                className="fill-foreground stroke-transparent group-focus-visible/limit:stroke-ring group-focus-visible/limit:stroke-3"
              />
              <text
                y={26}
                fontSize={12}
                textAnchor="middle"
                className="pointer-events-none fill-background font-emphasis"
              >
                {t(`limits.d${limit}`)}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
