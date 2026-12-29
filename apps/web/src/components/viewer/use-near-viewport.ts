"use client";

import { type RefObject, useEffect, useState } from "react";

/**
 * Whether the element was already near the screen: a widget outside it is not drawn and does not
 * load its code until it gets near. Once near, it stays so. On printing all are drawn. Without
 * `IntersectionObserver`, it is drawn at once.
 */
export function useNearViewport(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "50% 0px" },
    );
    observer.observe(element);
    const print = () => setNear(true);
    window.addEventListener("beforeprint", print);
    return () => {
      observer.disconnect();
      window.removeEventListener("beforeprint", print);
    };
  }, [near, ref]);
  return near;
}
