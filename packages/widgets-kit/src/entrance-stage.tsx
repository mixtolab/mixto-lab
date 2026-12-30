"use client";

/**
 * Where the content of a cell arrives (ADR 0302). The viewer puts it around the component of the
 * widget, inside its waiting boundaries: it is mounted when there is something to draw, and again
 * each time the data are asked for with other values. That is what decides that the entrance plays,
 * so drawing again with the same data repeats nothing.
 */
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createEntrance, EntranceContext, enterScreen } from "./entrance";

/** Whether the cell has already been seen with something in it: one per cell, for its whole life. */
export function useEntranceMemory(): RefObject<boolean> {
  return useRef(false);
}

export function EntranceStage({
  cell,
  memory,
  children,
}: {
  cell: RefObject<HTMLElement | null>;
  memory: RefObject<boolean>;
  children: ReactNode;
}) {
  const [entrance] = useState(createEntrance);
  // Before painting: what is going to arrive is never seen in its place first.
  useLayoutEffect(() => {
    const element = cell.current;
    if (!element) return;
    return entrance.begin(element, memory.current ? "data" : "open", () => {
      memory.current = true;
    });
  }, [entrance, cell, memory]);
  return <EntranceContext value={entrance}>{children}</EntranceContext>;
}

/** The first screen has arrived by then: from here on, whoever opens another one moves it. */
const FIRST_SCREEN_MS = 1000;

/**
 * Where the screens of the app arrive (ADR 0305). It goes once, around whatever changes from one
 * screen to another, and each screen only marks its pieces with `data-enter`: its blocks with
 * `panel` and the lines of its lists with `row`. Everything a cell of the viewer understands also
 * works in any screen.
 *
 * It plays once per screen, when its first marked piece is in the page: a waiting shape has none, so
 * it does not use it up. Searching, sorting or filtering stays in the same screen, and nothing moves.
 *
 * The first screen comes already drawn from the server: hiding it to bring it in would be a blink.
 * It is moved by the style sheet (`globals.css`), from its first frame, and only its panels.
 */
export function ScreenEntrance({
  screen,
  className,
  children,
}: {
  /** Which screen it is: its address, without what it searches or filters. */
  screen: string;
  className?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const opened = useRef(screen);
  /** The panels that already arrived: those that stay from one screen to another do not repeat. */
  const arrived = useRef(new WeakSet<Element>());

  useEffect(() => {
    const done = setTimeout(() => {
      document.documentElement.dataset.opened = "";
    }, FIRST_SCREEN_MS);
    return () => clearTimeout(done);
  }, []);

  // Before painting: what is going to arrive is never seen in its place first.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const panels = () => [...element.querySelectorAll('[data-enter="panel"]')];
    const seen = () => {
      for (const one of panels()) arrived.current.add(one);
    };
    if (opened.current === screen) {
      seen();
      return;
    }
    document.documentElement.dataset.opened = "";
    let settle: (() => void) | undefined;
    const enter = () => {
      if (panels().every((one) => arrived.current.has(one))) return false;
      opened.current = screen;
      settle = enterScreen(element, (one) => !arrived.current.has(one));
      seen();
      return true;
    };
    const print = () => settle?.();
    window.addEventListener("beforeprint", print);
    // The browser tells of a change before painting it.
    const watcher = new MutationObserver(() => {
      if (enter()) watcher.disconnect();
    });
    if (!enter()) watcher.observe(element, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      window.removeEventListener("beforeprint", print);
    };
  }, [screen]);

  return (
    <div ref={root} className={className}>
      {children}
    </div>
  );
}
