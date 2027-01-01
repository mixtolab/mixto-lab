"use client";

/** What the server answers to a question that changes: the previous one is cut, and cannot win. */
import { useEffect, useRef, useState } from "react";
import type { ApiFailure, ApiResult } from "@/lib/dataset-client";

export interface Answer<T> {
  /** What was answered to this question. */
  readonly value: T | null;
  /** The last thing that was answered, even to another question. */
  readonly last: T | null;
  readonly failure: ApiFailure | null;
  readonly waiting: boolean;
}

/** `key` is the question: with another one it is asked again, and with `null` nothing is. */
export function useAnswer<T>(
  key: string | null,
  ask: (signal: AbortSignal) => Promise<ApiResult<T>>,
): Answer<T> {
  const [got, setGot] = useState<{ readonly key: string; readonly result: ApiResult<T> } | null>(
    null,
  );
  const [last, setLast] = useState<T | null>(null);
  const asking = useRef(ask);
  useEffect(() => {
    asking.current = ask;
  });
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    void asking.current(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setGot({ key, result });
      if (result.ok) setLast(() => result.value);
    });
    return () => controller.abort();
  }, [key]);
  const result = got !== null && got.key === key ? got.result : null;
  return {
    value: result?.ok === true ? result.value : null,
    last,
    failure: result?.ok === false ? result : null,
    waiting: key !== null && result === null,
  };
}
