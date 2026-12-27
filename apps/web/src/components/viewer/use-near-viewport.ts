"use client";

import { type RefObject, useEffect, useState } from "react";

/**
 * Si el elemento ya estuvo cerca de la pantalla: un widget fuera de ella no se dibuja ni carga su
 * código hasta acercarse. Una vez cerca, queda así. Al imprimir se dibujan todos. Sin
 * `IntersectionObserver`, se dibuja de inmediato.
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
