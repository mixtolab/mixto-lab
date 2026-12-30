"use client";

/**
 * In the desktop app, that there is a newer version (ADR 0319). In a browser it draws nothing, and the code
 * of the button and its box is only asked for when there is a version to show.
 */
import { useLocale } from "next-intl";
import { type ComponentType, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { onAppUpdate, readAppUpdate, type AppUpdate as Update } from "@/lib/app-update";
import { createComponentLoader } from "@/lib/component-loader";

type Box = ComponentType<{ update: Update }>;
const boxes = createComponentLoader<Box>({
  update: async () => (await import("./app-update-box")).AppUpdateBox,
});
const said = () => window.mixtoUpdate;
const nothing = () => undefined;

export function AppUpdate() {
  const locale = useLocale();
  const now = useSyncExternalStore(onAppUpdate, said, nothing);
  const update = useMemo(() => readAppUpdate(now, locale), [now, locale]);
  return update ? <Loaded update={update} /> : null;
}

function Loaded({ update }: { update: Update }) {
  const [Box, setBox] = useState<Box>();
  useEffect(() => {
    let here = true;
    boxes.load("update").then(
      (loaded) => {
        if (here) setBox(() => loaded);
      },
      // Without the box the version is put in place all the same, on closing.
      (error: unknown) => console.warn(error),
    );
    return () => {
      here = false;
    };
  }, []);
  return Box ? <Box update={update} /> : null;
}
