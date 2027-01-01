/**
 * The ways of signing in with an account from elsewhere (ADR 0383): Google, Apple and one more
 * provider that speaks OpenID Connect. What is particular to Google and Apple goes by their issuer
 * and not by where they were set up, so an installation that has Google in its `OIDC_*` variables gets
 * it too.
 */

/** The three places there are. The first two bring their issuer; the third one says it. */
export const PROVIDER_KINDS = ["google", "apple", "other"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export function isProviderKind(value: unknown): value is ProviderKind {
  return PROVIDER_KINDS.some((kind) => kind === value);
}

export const GOOGLE_ISSUER = "https://accounts.google.com";
export const APPLE_ISSUER = "https://appleid.apple.com";

/** The issuer as it is compared: the one that is set up may end in a slash the provider does not write. */
export const plainIssuer = (issuer: string): string => issuer.replace(/\/$/, "");

/** Whose mark and name a provider carries: also one that came through the variables of the server. */
export function brandOf(issuer: string): ProviderKind {
  const plain = plainIssuer(issuer);
  if (plain === GOOGLE_ISSUER) return "google";
  if (plain === APPLE_ISSUER) return "apple";
  return "other";
}

/** What an issuer does its own way, out of the standard or within what it leaves open. */
export interface ProviderWays {
  /**
   * How the person proves again who they are (ADR 0117). `auth_time`: the token says when they
   * identified themselves, and that is what is believed. `round_trip`: the provider neither asks again
   * nor says when, so what counts is having gone there and come back now with the same account.
   */
  readonly reauth: "auth_time" | "round_trip";
  /** Whether the code travels tied to this browser with PKCE. Apple does not have it. */
  readonly pkce: boolean;
  /** Apple returns the person with a form when their name or email is asked for. */
  readonly responseMode: "form_post" | null;
  /** To be able to choose another account when one is already open there. */
  readonly prompt: "select_account" | null;
  /** They may sign the verified email as the text "true". */
  readonly verifiedAsText: boolean;
}

const STANDARD: ProviderWays = {
  reauth: "auth_time",
  pkce: true,
  responseMode: null,
  prompt: null,
  verifiedAsText: false,
};

const WAYS: Record<ProviderKind, ProviderWays> = {
  google: { ...STANDARD, reauth: "round_trip", prompt: "select_account", verifiedAsText: true },
  apple: {
    reauth: "round_trip",
    pkce: false,
    responseMode: "form_post",
    prompt: null,
    verifiedAsText: true,
  },
  other: STANDARD,
};

export const waysOf = (issuer: string): ProviderWays => WAYS[brandOf(issuer)];

/** Where the provider of the server's variables returns the person: what is registered stays valid. */
export const OIDC_CALLBACK_PATH = "/api/auth/oidc/callback";
/** Each provider set up in the app returns to its own: one cannot answer for another. */
export const callbackPathOf = (kind: ProviderKind): string => `${OIDC_CALLBACK_PATH}/${kind}`;
