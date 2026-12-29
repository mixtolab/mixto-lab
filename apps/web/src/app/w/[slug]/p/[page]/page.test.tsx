/** The published page's one filled button is editing it, as in the approved sample (ADR 0296). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buttonPrimary } from "@/components/state-panel";

vi.mock("@/components/viewer/page-viewer", () => ({ PageViewer: () => null }));
vi.mock("@/server/access", () => ({
  getWorkspaceContext: async () => ({
    allowed: () => true,
    actor: {},
    workspace: { id: "w", slug: "books" },
  }),
}));
vi.mock("@/server/page-api", () => ({ getPageDeps: () => ({ db: {} }) }));
vi.mock("@/server/page-preference", () => ({ readPagePreference: async () => null }));
vi.mock("@/server/config", () => ({ getConfig: () => ({ LOG_LEVEL: "silent" }) }));
vi.mock("@/server/page-viewer", () => ({
  findPageIdBySlug: async () => "p",
  loadViewerPage: async () => ({ kind: "draft", name: "Sales" }),
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));

const { default: ViewerRoute } = await import("./page");

describe("editing from the published page", () => {
  it("is the filled button", async () => {
    const element = await ViewerRoute({
      params: Promise.resolve({ slug: "books", page: "sales" }),
      searchParams: Promise.resolve({}),
    });
    expect(renderToStaticMarkup(element)).toContain(`class="${buttonPrimary}"`);
  });
});
