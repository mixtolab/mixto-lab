/**
 * The card that follows the pointer over a table, and the one beside what has the focus: what the
 * cell has no room to say. It moves without drawing the table again, and only what it says is drawn
 * again when the pointer goes to another cell.
 */
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface CardLine {
  readonly name: string;
  readonly text: string;
  /** What the card is about: the figure that is pointed at. */
  readonly strong?: boolean;
  /** The color of a change. */
  readonly tone?: string | undefined;
}

export interface CardContent {
  readonly title: string;
  readonly lines: readonly CardLine[];
  /** What is said of it against the others, apart. */
  readonly among?: readonly CardLine[];
}

export interface CardHandle {
  /** What it says, and beside which point of the window. `null`: nothing, and it goes. */
  readonly say: (content: CardContent | null, x: number, y: number) => void;
  readonly move: (x: number, y: number) => void;
}

/** How far it is from the pointer, and from the edge of the window. */
const AWAY = { x: 16, y: 14, edge: 8 } as const;

const Lines = ({ lines }: { lines: readonly CardLine[] }) =>
  lines.map(({ name, text, strong = false, tone = "" }) => (
    <div key={name} className={`flex gap-3.5 ${strong ? "font-emphasis" : ""}`}>
      <span className={`mr-auto ${strong ? "" : "text-muted-foreground"}`}>{name}</span>
      <span className={tone}>{text}</span>
    </div>
  ));

export function PointerCard({ ref }: { ref: Ref<CardHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const spot = useRef<SVGGElement>(null);
  const point = useRef({ x: 0, y: 0 });
  const [content, setContent] = useState<CardContent | null>(null);

  const place = () => {
    const card = box.current;
    if (!card) return;
    const { x, y } = point.current;
    const { offsetWidth: width, offsetHeight: height } = card;
    const right = x + AWAY.x + width > window.innerWidth - AWAY.edge;
    const left = Math.max(AWAY.edge, right ? x - width - AWAY.y : x + AWAY.x);
    const top = Math.max(AWAY.edge, Math.min(y + AWAY.y, window.innerHeight - height - AWAY.edge));
    spot.current?.setAttribute("transform", `translate(${Math.round(left)} ${Math.round(top)})`);
  };
  useImperativeHandle(ref, () => ({
    say: (next, x, y) => {
      point.current = { x, y };
      setContent(next);
    },
    move: (x, y) => {
      point.current = { x, y };
      place();
    },
  }));
  // Before it is seen: what it says decides how big it is, and how big it is, where it fits.
  useLayoutEffect(place);

  if (content === null) return null;
  const { title, lines, among = [] } = content;
  return createPortal(
    <svg
      // What it says is already in the table, or in what opens under the row.
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 layer-popover block size-full"
    >
      <g ref={spot}>
        <foreignObject className="h-0.5 w-80 overflow-visible">
          <div
            ref={box}
            data-table-card=""
            className="numeric w-max min-w-44 max-w-72 rounded-theme border-(length:--mx-border-thin) border-border-strong bg-card px-3 py-2 text-left text-caption text-card-foreground shadow-floating"
          >
            <p className="m-0 mb-0.5 break-words text-support font-strong">{title}</p>
            <Lines lines={lines} />
            {among.length > 0 ? (
              <div
                className={lines.length > 0 ? "mt-1.5 border-t-(length:--mx-border-thin) pt-1" : ""}
              >
                <Lines lines={among} />
              </div>
            ) : null}
          </div>
        </foreignObject>
      </g>
    </svg>,
    document.body,
  );
}
