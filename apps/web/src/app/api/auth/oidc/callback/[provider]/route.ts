/**
 * Return from a provider set up in the app (ADR 0383). Each one has its address registered: APP_URL +
 * /api/auth/oidc/callback/google, /apple or /other. One that is not on answers 404.
 *
 * Apple does not come back with an address but with a form, because its name and email were asked
 * for. `proxy.ts` lets that submission in, the only one from another site, and here it is turned
 * into the same address as any other: what the browser brings in it is checked there, with the flow
 * cookie, which does not travel with a form from another site. The name does not go in the address:
 * it is a person's.
 */
import { cookies } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { readBytes } from "@/server/api";
import { getPasses, getSignInProvider } from "@/server/auth/instance";
import { callbackPathOf, isProviderKind } from "@/server/auth/provider-kinds";
import { goTo, serveReturn } from "../serve";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ provider: string }>;
}

const notFound = () => new NextResponse(null, { status: 404 });

export async function GET(request: NextRequest, { params }: Params): Promise<Response> {
  const { provider } = await params;
  return isProviderKind(provider) ? serveReturn(request, provider) : notFound();
}

/** What Apple sends: a code of some hundred characters, the state and the name. */
const FORM_MAX_BYTES = 16 * 1024;
const NAME_MAX = 120;
/** What the address takes from the form. Anything else it brings is left here. */
const CARRIED = ["code", "state", "error"];

function nameFrom(user: string | null): string | null {
  try {
    const { firstName, lastName } = JSON.parse(user ?? "").name;
    const parts = [firstName, lastName].filter((part) => typeof part === "string");
    return parts.join(" ").trim().slice(0, NAME_MAX) || null;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest, { params }: Params): Promise<Response> {
  const { provider } = await params;
  if (provider !== "apple" || !(await getSignInProvider("apple"))) return notFound();
  let form: URLSearchParams;
  try {
    const bytes = await readBytes(request, FORM_MAX_BYTES);
    form = new URLSearchParams(new TextDecoder().decode(bytes));
  } catch {
    form = new URLSearchParams();
  }
  const query = new URLSearchParams();
  for (const field of CARRIED) {
    const value = form.get(field);
    if (value !== null) query.set(field, value);
  }
  const state = form.get("state");
  const name = nameFrom(form.get("user"));
  if (state !== null && name !== null) {
    const pass = await getPasses().leave("name", { state, name });
    (await cookies()).set(pass.name, pass.value, pass.attributes);
  }
  return goTo(`${callbackPathOf("apple")}?${query}`);
}
