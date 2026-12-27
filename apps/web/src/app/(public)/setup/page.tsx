import { notFound } from "next/navigation";
import { PASSWORD_MIN_LENGTH } from "@/server/auth";
import { getDb } from "@/server/db";
import { hasAnyUser } from "@/server/setup";
import { setupAction } from "./actions";
import { SetupForm } from "./setup-form";

/** Primer arranque: solo existe mientras la base no tenga usuarios. Después, 404. */
export default async function SetupPage() {
  if (await hasAnyUser(getDb())) notFound();
  return <SetupForm action={setupAction} passwordMin={PASSWORD_MIN_LENGTH} />;
}
