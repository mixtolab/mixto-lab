import type { ReactNode } from "react";

/** The content of each tab, that is new every time: it arrives and the tabs stay (ADR 0305). */
export default function SettingsTab({ children }: { children: ReactNode }) {
  return <div data-enter="panel">{children}</div>;
}
