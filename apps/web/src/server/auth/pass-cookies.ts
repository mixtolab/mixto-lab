/**
 * What a sign-in with a provider leaves on its way to the next screen, besides its flow (ADR 0383).
 * Each thing travels sealed in its own short-lived cookie: none of it goes in an address, which the
 * browser keeps in its history.
 */
import type { SecretBox } from "@mixto/core";
import { erasedCookieAttributes, oidcCookieAttributes, type PassCookie } from "./oidc-http";

export const PASS_TTL_MS = 10 * 60_000;

/** An identity already confirmed, for the screen where the first account is finished. */
export interface SetupPass {
  provider: string;
  providerId: string;
  sub: string;
  email: string;
  name: string | null;
}
/** With which account somebody without one here arrived, to be able to tell them. */
export interface StrangerPass {
  provider: string;
  email: string;
}
/** The name Apple sends apart, the first time only. It is for the flow with this `state`. */
export interface NamePass {
  state: string;
  name: string;
}

interface Passes {
  setup: SetupPass;
  stranger: StrangerPass;
  name: NamePass;
}
export type PassKind = keyof Passes;

const FIELDS: { [K in PassKind]: readonly (keyof Passes[K])[] } = {
  setup: ["provider", "providerId", "sub", "email"],
  stranger: ["provider", "email"],
  name: ["state", "name"],
};

export const passCookieName = (kind: PassKind, secure: boolean) =>
  `${secure ? "__Host-" : ""}mixto.sign_in_${kind}`;

export function createPasses(box: SecretBox, options: { secure: boolean; now?: () => Date }) {
  const clock = options.now ?? (() => new Date());
  const context = (kind: PassKind) => `sign-in-pass/${kind}`;
  return {
    async leave<K extends PassKind>(kind: K, value: Passes[K]): Promise<PassCookie> {
      const sealed = { value, exp: clock().getTime() + PASS_TTL_MS };
      return {
        name: passCookieName(kind, options.secure),
        value: await box.seal(JSON.stringify(sealed), context(kind)),
        attributes: oidcCookieAttributes(options.secure, PASS_TTL_MS / 1000),
      };
    },
    /** What the browser brings, or null if it is missing, expired or is not ours. */
    async read<K extends PassKind>(kind: K, cookie: string | undefined): Promise<Passes[K] | null> {
      if (!cookie) return null;
      try {
        const { value, exp } = JSON.parse(await box.open(cookie, context(kind)));
        if (typeof exp !== "number" || exp <= clock().getTime()) return null;
        return FIELDS[kind].every((field) => typeof value?.[field] === "string") ? value : null;
      } catch {
        return null;
      }
    },
    erase: (kind: PassKind): PassCookie => ({
      name: passCookieName(kind, options.secure),
      value: "",
      attributes: erasedCookieAttributes(options.secure),
    }),
  };
}
export type PassesOf = ReturnType<typeof createPasses>;

/**
 * The way this browser signed in with the last time, so that the screen can point at it. It says
 * nothing of who: only «password» or which provider.
 */
export const LAST_WAY_COOKIE = "mixto.sign_in_last";
export const LAST_WAY_PASSWORD = "password";
export const LAST_WAY_ATTRIBUTES = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  maxAge: 365 * 24 * 60 * 60,
} as const;
