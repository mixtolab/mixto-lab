/** What moves in the front page: the light, the same one as in the sign-in of the app, and the film. */
import type { ArchLight } from "@mixto/arch-light";

/** A button that stops something and starts it again. It appears with its first state. */
function pausing(button: HTMLButtonElement, act: (stopped: boolean) => void) {
  let stopped = false;
  const say = (next: boolean) => {
    stopped = next;
    button.dataset.state = next ? "stopped" : "moving";
    button.setAttribute("aria-label", (next ? button.dataset.play : button.dataset.pause) ?? "");
  };
  button.addEventListener("click", () => {
    say(!stopped);
    act(stopped);
  });
  return { say, isStopped: () => stopped };
}

async function light(hero: HTMLElement): Promise<void> {
  const canvas = hero.querySelector("canvas");
  const words = hero.querySelector<HTMLElement>("[data-words]");
  const button = hero.querySelector("button");
  if (!canvas || !words || !button) return;
  const { lightArches } = await import("@mixto/arch-light");
  let arches: ArchLight | null = null;
  const pause = pausing(button, (stopped) => arches?.pause(stopped));
  arches = lightArches(canvas, words, () => pause.say(true));
  if (!arches) return;
  hero.dataset.scene = "lit";
  pause.say(false);
  // Nobody sees it below the first screen: it does not work there either.
  new IntersectionObserver(([entry]) => {
    arches?.pause(pause.isStopped() || !entry?.isIntersecting);
  }).observe(hero);
}

/** The film weighs more than the rest of the page: it is asked for when it is going to be seen. */
function film(box: HTMLElement): void {
  const button = box.querySelector("button");
  const sources = [...box.querySelectorAll<HTMLSourceElement>("source[data-moving]")];
  if (!button || window.matchMedia("(max-width: 40rem)").matches) return;
  const stills = sources.map((source) => source.srcset);
  const show = (stopped: boolean) => {
    for (const [i, source] of sources.entries()) {
      source.srcset = (stopped ? stills[i] : source.dataset.moving) ?? "";
    }
  };
  const pause = pausing(button, show);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    pause.say(true);
    return;
  }
  const seen = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      seen.disconnect();
      pause.say(false);
      show(false);
    },
    { threshold: 0.4 },
  );
  seen.observe(box);
}

const hero = document.querySelector<HTMLElement>("[data-hero]");
const box = document.querySelector<HTMLElement>("[data-film]");
// Without them the page is whole: the arches are drawn and the film has its last picture.
if (hero) light(hero).catch(() => {});
if (box) film(box);
