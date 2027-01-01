import { redirect } from "next/navigation";
import { workspaceHref } from "@/lib/nav";

/** The sources are in the one place for data (ADR 0389); each one keeps its address. */
export default async function ConnectionsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  redirect(workspaceHref(slug, "/data"));
}
