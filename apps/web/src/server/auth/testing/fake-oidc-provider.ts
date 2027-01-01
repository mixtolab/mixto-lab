/**
 * A made-up identity provider, only for tests. It runs on the machine itself and speaks just enough
 * OIDC: description, keys, authorization, code exchange and person data. It signs its tokens with
 * an RSA key it generates on starting. The people are made up.
 *
 * Each test can twist it (`tamper`) to check the app rejects what it must.
 *
 * Like a real provider, the token carries `auth_time`: when the person identified. If the app asks
 * for a new identification (`prompt=login` or `max_age=0`), it is the authorization time; if not,
 * that of the session the person already had open at the provider (`authenticatedAt`), or that of
 * the authorization if no other was said.
 *
 * With `brand` it is Google or Apple as their documentation describes them (ADR 0383): it signs with
 * their issuer, neither says when the person identified, and Apple takes no PKCE, wants its answer in
 * a form and a secret the app signs. It still runs on this machine: it is reached with `reach`.
 */
import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderFetch } from "../oidc";
import { APPLE_ISSUER, GOOGLE_ISSUER } from "../provider-kinds";

export interface FakePerson {
  sub: string;
  email?: string;
  /** What the provider declares. Anything is let through to test odd values. */
  emailVerified?: unknown;
  name?: string;
  /**
   * Since when they have had their session open at the provider, in seconds, with the provider
   * clock. It is the `auth_time` of an authorization that does not ask to identify again.
   */
  authenticatedAt?: number;
}

export interface FakeProviderOptions {
  clientId?: string;
  clientSecret?: string;
  /** Methods the provider announces to present itself. Without this, it announces none. */
  authMethods?: string[];
  /** Whether the email is not in the token and has to be asked apart. */
  emailOnlyInUserInfo?: boolean;
  /** Fixed port, for a hand walkthrough. Without this it takes a free one. */
  port?: number;
  /**
   * Name with which the sign-in screen (`authorization_endpoint`) is announced, when it is not that
   * of the issuer. It has to reach this same machine (`localhost`): that way the screen is on
   * another origin than the issuer, as the standard allows.
   */
  authorizationHost?: string;
  /** To answer as one of these two. Without this, as any provider of the standard. */
  brand?: "google" | "apple";
  /** Whether a secret is good, when it is not always the same one (Apple). */
  secretOk?: (secret: string) => boolean;
  /** The return addresses it has registered. Without this, it takes any. */
  returnAddresses?: string[];
}

export interface FakeTamper {
  /** Changes the token data before signing it. */
  claims?: (claims: Record<string, unknown>) => Record<string, unknown>;
  /** Signs with a key the provider does not publish. */
  rogueKey?: boolean;
  /** Changes the person data it delivers apart. */
  userInfo?: (claims: Record<string, unknown>) => Record<string, unknown>;
  /**
   * It does not respect the request for a new identification (`prompt=login`, `max_age`): it
   * delivers the session the person already had, with its old `auth_time`.
   */
  ignoreReauth?: boolean;
  /** Shifts the provider clock by these seconds: it moves `iat`, `exp` and `auth_time` alike. */
  clockSkewSeconds?: number;
}

/** What the app asked in an authorization, to check what it sends. */
export interface AuthorizationRequest {
  prompt: string | null;
  maxAge: string | null;
}

export interface TokenRequest {
  authMethod: "basic" | "post" | "none";
  clientIdOk: boolean;
  secretOk: boolean;
  params: Record<string, string>;
}

export interface FakeProvider {
  issuer: string;
  /** Reaches it also when its issuer is the address of another one. */
  reach: ProviderFetch;
  clientId: string;
  clientSecret: string;
  /** What can be twisted. Each test leaves it as found with `reset`. */
  tamper: FakeTamper;
  /** The code exchanges it received, to check what the app sends. */
  tokenRequests: TokenRequest[];
  /** The authorizations it served, in order. */
  authorizations: AuthorizationRequest[];
  /** How many times the provider description was read. */
  discoveryReads: () => number;
  /**
   * Does what the browser would do at the provider: receives the address the app sent the person
   * to, lets them sign in as `person` and returns the return address to the app.
   */
  authorize(authorizationUrl: string, person: FakePerson): URL;
  /** For a walkthrough with a browser: who signs in when someone visits the authorization. */
  signInAs(person: FakePerson | null): void;
  reset(): void;
  close(): Promise<void>;
}

interface Grant {
  person: FakePerson;
  nonce: string | null;
  challenge: string | null;
  redirectUri: string;
  used: boolean;
  /** The `auth_time` the token will carry, with the provider clock. */
  authTime: number;
}

const b64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

function signJwt(payload: Record<string, unknown>, key: KeyObject, kid: string): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = b64url(JSON.stringify(payload));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
  return `${head}.${body}.${b64url(signature)}`;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/** How Apple brings the person back: with a form that sends itself, and the name the first time. */
function returnForm(back: URL, person: FakePerson): string {
  const [firstName = "", ...rest] = (person.name ?? "").split(" ");
  const user = JSON.stringify({ name: { firstName, lastName: rest.join(" ") } });
  const fields = Object.entries({ ...Object.fromEntries(back.searchParams), user });
  const inputs = fields.map(
    ([name, value]) =>
      `<input type="hidden" name="${name}" value="${value.replaceAll('"', "&quot;")}">`,
  );
  return `<!doctype html><form method="post" action="${back.origin}${back.pathname}">${inputs.join("")}</form><script>document.forms[0].submit()</script>`;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

export async function startFakeOidcProvider(
  options: FakeProviderOptions = {},
): Promise<FakeProvider> {
  const clientId = options.clientId ?? "mixto-pruebas";
  const clientSecret = options.clientSecret ?? `secreto-${randomBytes(12).toString("hex")}`;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rogue = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "llave-1";
  const grants = new Map<string, Grant>();
  const accessTokens = new Map<string, FakePerson>();
  const tokenRequests: TokenRequest[] = [];
  const authorizations: AuthorizationRequest[] = [];
  let discoveryCount = 0;
  let browserPerson: FakePerson | null = null;
  let issuer = "";
  let authorizationEndpoint = "";
  const tamper: FakeTamper = {};
  /** The provider time, in seconds, with the shift the test asks. */
  const providerNow = () => Math.floor(Date.now() / 1000) + (tamper.clockSkewSeconds ?? 0);

  function grantFor(authorizationUrl: URL, person: FakePerson): URL {
    const q = authorizationUrl.searchParams;
    const redirectUri = q.get("redirect_uri");
    const state = q.get("state");
    const challenge = q.get("code_challenge");
    if (q.get("response_type") !== "code") throw new Error("fake provider: response_type");
    if (q.get("client_id") !== clientId) throw new Error("fake provider: client_id");
    const apple = options.brand === "apple";
    const scopes = (q.get("scope") ?? "").split(" ");
    if (!scopes.includes(apple ? "email" : "openid")) throw new Error("fake provider: scope");
    // Apple does not give the name or the email to whoever does not ask for the form.
    if (apple && q.get("response_mode") !== "form_post") {
      throw new Error("fake provider: response_mode");
    }
    if (!redirectUri || !state) throw new Error("fake provider: redirect_uri or state missing");
    if (!apple && (!challenge || q.get("code_challenge_method") !== "S256")) {
      throw new Error("fake provider: PKCE S256 required");
    }
    const prompt = q.get("prompt");
    const maxAge = q.get("max_age");
    authorizations.push({ prompt, maxAge });
    // Asking for a new identification: the person writes their data again right now.
    const reauthRequested = prompt === "login" || maxAge === "0";
    const now = providerNow();
    const authTime =
      reauthRequested && !tamper.ignoreReauth ? now : (person.authenticatedAt ?? now);
    const code = randomBytes(16).toString("hex");
    grants.set(code, {
      person,
      nonce: q.get("nonce"),
      challenge,
      redirectUri,
      used: false,
      authTime,
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", state);
    if (!apple) back.searchParams.set("iss", issuer);
    return back;
  }

  function personClaims(person: FakePerson): Record<string, unknown> {
    return {
      sub: person.sub,
      ...(person.email === undefined ? {} : { email: person.email }),
      ...(person.emailVerified === undefined ? {} : { email_verified: person.emailVerified }),
      ...(person.name === undefined ? {} : { name: person.name }),
    };
  }

  async function token(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const params = Object.fromEntries(new URLSearchParams(await readBody(request)));
    const header = request.headers.authorization ?? "";
    let authMethod: TokenRequest["authMethod"] = "none";
    let sentId: string | undefined;
    let sentSecret: string | undefined;
    if (header.startsWith("Basic ")) {
      authMethod = "basic";
      const [id, secret] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
      sentId = decodeURIComponent(id ?? "");
      sentSecret = decodeURIComponent(secret ?? "");
    } else if (params.client_secret !== undefined) {
      authMethod = "post";
      sentId = params.client_id;
      sentSecret = params.client_secret;
    }
    const record: TokenRequest = {
      authMethod,
      clientIdOk: sentId === clientId,
      secretOk: options.secretOk ? options.secretOk(sentSecret ?? "") : sentSecret === clientSecret,
      params,
    };
    tokenRequests.push(record);
    if (!record.clientIdOk || !record.secretOk) {
      return json(response, 401, { error: "invalid_client" });
    }
    if (options.returnAddresses && !options.returnAddresses.includes(params.redirect_uri ?? "")) {
      return json(response, 400, { error: "redirect_uri_mismatch" });
    }
    const grant = grants.get(params.code ?? "");
    const verifier = params.code_verifier ?? "";
    const challengeOk =
      grant !== undefined &&
      (grant.challenge === null ||
        createHash("sha256").update(verifier).digest("base64url") === grant.challenge);
    if (
      params.grant_type !== "authorization_code" ||
      !grant ||
      grant.used ||
      grant.redirectUri !== params.redirect_uri ||
      !challengeOk
    ) {
      return json(response, 400, { error: "invalid_grant" });
    }
    grant.used = true;
    const now = providerNow();
    const all = personClaims(grant.person);
    const { email: _email, email_verified: _verified, ...withoutEmail } = all;
    const base: Record<string, unknown> = {
      iss: issuer,
      aud: clientId,
      iat: now,
      exp: now + 300,
      ...(options.brand ? {} : { auth_time: grant.authTime }),
      ...(grant.nonce === null ? {} : { nonce: grant.nonce }),
      ...(options.emailOnlyInUserInfo ? withoutEmail : all),
    };
    const claims = tamper.claims ? tamper.claims(base) : base;
    const accessToken = randomBytes(16).toString("hex");
    accessTokens.set(accessToken, grant.person);
    json(response, 200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 300,
      id_token: signJwt(claims, tamper.rogueKey ? rogue.privateKey : keys.privateKey, kid),
    });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const handle = async () => {
      if (url.pathname === "/.well-known/openid-configuration") {
        discoveryCount += 1;
        return json(response, 200, {
          issuer,
          authorization_endpoint: authorizationEndpoint,
          token_endpoint: `${issuer}/token`,
          ...(options.brand === "apple" ? {} : { userinfo_endpoint: `${issuer}/userinfo` }),
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          ...(options.brand === "apple"
            ? {}
            : {
                code_challenge_methods_supported: ["S256"],
                authorization_response_iss_parameter_supported: true,
              }),
          ...(options.authMethods
            ? { token_endpoint_auth_methods_supported: options.authMethods }
            : {}),
        });
      }
      if (url.pathname === "/jwks") {
        const jwk = keys.publicKey.export({ format: "jwk" });
        return json(response, 200, { keys: [{ ...jwk, kid, use: "sig", alg: "RS256" }] });
      }
      if (url.pathname === "/authorize") {
        if (!browserPerson) {
          response.writeHead(403, { "content-type": "text/plain" });
          return response.end("fake provider: nobody is signed in");
        }
        const back = grantFor(url, browserPerson);
        if (url.searchParams.get("response_mode") === "form_post") {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          return response.end(returnForm(back, browserPerson));
        }
        response.writeHead(302, { location: back.toString() });
        return response.end();
      }
      if (url.pathname === "/token" && request.method === "POST") return token(request, response);
      if (url.pathname === "/userinfo") {
        const bearer = (request.headers.authorization ?? "").replace(/^Bearer /, "");
        const person = accessTokens.get(bearer);
        if (!person) return json(response, 401, { error: "invalid_token" });
        const claims = personClaims(person);
        return json(response, 200, tamper.userInfo ? tamper.userInfo(claims) : claims);
      }
      json(response, 404, { error: "not_found" });
    };
    handle().catch((error: unknown) => {
      if (!response.headersSent) json(response, 400, { error: "invalid_request" });
      else response.end();
      if (!(error instanceof Error) || !error.message.startsWith("fake provider:")) throw error;
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const here = `http://127.0.0.1:${port}`;
  issuer =
    options.brand === undefined ? here : options.brand === "google" ? GOOGLE_ISSUER : APPLE_ISSUER;
  authorizationEndpoint = options.brand
    ? `${issuer}/authorize`
    : `http://${options.authorizationHost ?? "127.0.0.1"}:${port}/authorize`;

  return {
    issuer,
    reach: (url, init) => fetch(url.replace(issuer, here), init),
    clientId,
    clientSecret,
    tamper,
    tokenRequests,
    authorizations,
    discoveryReads: () => discoveryCount,
    authorize: (authorizationUrl, person) => grantFor(new URL(authorizationUrl), person),
    signInAs(person) {
      browserPerson = person;
    },
    reset() {
      delete tamper.claims;
      delete tamper.rogueKey;
      delete tamper.userInfo;
      delete tamper.ignoreReauth;
      delete tamper.clockSkewSeconds;
      tokenRequests.length = 0;
      authorizations.length = 0;
      browserPerson = null;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
