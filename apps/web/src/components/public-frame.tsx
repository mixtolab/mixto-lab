"use client";

import { Button } from "@mixto/ui";
import { Pause, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ArchLight } from "./arch-light/engine";

/**
 * `waiting`: the page has just arrived and the form can already be used. `lit`: the light is on.
 * `none`: this browser cannot draw it, and the form goes in its card in the middle.
 */
type Scene = "waiting" | "lit" | "none";

/**
 * The frame of the screens outside a workspace: the form on a wall, and beside it (above, on a
 * narrow screen) the light that comes in through the arches of the logo (ADR 0355).
 *
 * The form is always the same piece of the page: changing the scene only changes classes, so
 * nothing of what is being typed is lost.
 */
export function PublicFrame({ logo, children }: { logo: ReactNode; children: ReactNode }) {
  const t = useTranslations("auth.backdrop");
  const canvas = useRef<HTMLCanvasElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const light = useRef<ArchLight | null>(null);
  const [scene, setScene] = useState<Scene>("waiting");
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let gone = false;
    const start = async () => {
      const { lightArches } = await import("./arch-light/engine");
      if (gone || !canvas.current || !form.current) return;
      light.current = lightArches(canvas.current, form.current, () => setPaused(true));
      setScene(light.current ? "lit" : "none");
    };
    // If the piece cannot be downloaded, one can sign in all the same.
    start().catch(() => {
      if (!gone) setScene("none");
    });
    return () => {
      gone = true;
      light.current?.dispose();
      light.current = null;
    };
  }, []);

  const card = scene === "none";
  return (
    <div
      data-scene={scene}
      className={
        card
          ? "flex min-h-dvh flex-col items-center bg-sidebar px-4 py-10 sm:justify-center"
          : "grid min-h-dvh grid-cols-1 grid-rows-[auto_1fr] bg-background lg:grid-rows-1 lg:items-center lg:py-12"
      }
    >
      {/* It goes first so that everything else is on top of it. On a narrow screen, the row below. */}
      <div
        className={
          card ? "hidden" : "relative col-start-1 row-start-2 min-h-64 sm:min-h-96 lg:contents"
        }
      >
        <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full lg:fixed" />
      </div>
      <div
        ref={form}
        className={
          card
            ? "flex w-full max-w-md flex-col items-center"
            : "relative col-start-1 row-start-1 mx-auto flex w-full max-w-md flex-col items-start px-6 pt-10 pb-6 lg:mr-0 lg:ml-[8vw] lg:max-w-sm lg:p-0"
        }
      >
        {logo}
        <main
          className={
            card
              ? "w-full rounded-theme-large border bg-card p-6 text-card-foreground sm:p-8"
              : // The fields let the wall be seen through them.
                "w-full [--mx-background:transparent]"
          }
        >
          {children}
        </main>
      </div>
      {scene === "lit" ? (
        <Button
          variant="secondary"
          icon
          aria-label={paused ? t("resume") : t("pause")}
          className="relative col-start-1 row-start-2 m-4 self-end justify-self-end motion-reduce:hidden lg:fixed lg:right-0 lg:bottom-0"
          onClick={() => {
            light.current?.pause(!paused);
            setPaused(!paused);
          }}
        >
          {paused ? (
            <Play aria-hidden className="size-4" />
          ) : (
            <Pause aria-hidden className="size-4" />
          )}
        </Button>
      ) : null}
    </div>
  );
}
