"use client";

import { useSyncExternalStore } from "react";

/** Whether the shortcuts of this keyboard go with ⌘. Only in a browser. */
export const hasAppleKeys = (): boolean => /mac|iphone|ipad/i.test(navigator.platform);

/** It does not change while the page is open. */
const never = () => () => {};

/** The same, to write the shortcut: the server does not know it, and writes that of the rest. */
export const useAppleKeys = (): boolean => useSyncExternalStore(never, hasAppleKeys, () => false);
