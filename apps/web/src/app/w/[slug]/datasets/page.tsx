import { redirect } from "next/navigation";
import { workspaceHref } from "@/lib/nav";

/** What this list was asked for, that the place for data also knows. */
const KEPT = ["search", "folder"] as const;

/** The tables are in the one place for data (ADR 0389); each one keeps its address. */
export default async function DatasetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, asked] = await Promise.all([params, searchParams]);
  const kept = new URLSearchParams(
    KEPT.flatMap((key) => {
      const value = asked[key];
      return typeof value === "string" && value !== "" ? [[key, value]] : [];
    }),
  ).toString();
  redirect(workspaceHref(slug, `/data${kept === "" ? "" : `?${kept}`}`));
}
