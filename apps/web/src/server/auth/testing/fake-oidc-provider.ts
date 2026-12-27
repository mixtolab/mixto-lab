/**
 * Proveedor de identidad inventado, solo para pruebas. Corre en la propia máquina y habla
 * OIDC lo justo: descripción, llaves, autorización, canje del código y datos de la persona.
 * Firma sus tokens con una llave RSA que genera al partir. Las personas son inventadas.
 *
 * Cada prueba puede torcerlo (`tamper`) para comprobar que la app rechaza lo que debe.
 *
 * Como un proveedor de verdad, el token lleva `auth_time`: cuándo se identificó la persona. Si la
 * app pide una identificación nueva (`prompt=login` o `max_age=0`), es la hora de la autorización;
 * si no, la de la sesión que la persona ya tenía abierta en el proveedor (`authenticatedAt`), o la
 * de la autorización si no se dijo otra.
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

export interface FakePerson {
  sub: string;
  email?: string;
  /** Lo que el proveedor declara. Se deja pasar cualquier cosa para probar valores raros. */
  emailVerified?: unknown;
  name?: string;
  /**
   * Desde cuándo tiene abierta su sesión en el proveedor, en segundos, con el reloj del proveedor.
   * Es el `auth_time` de una autorización que no pide identificarse de nuevo.
   */
  authenticatedAt?: number;
}

export interface FakeProviderOptions {
  clientId?: string;
  clientSecret?: string;
  /** Métodos que el proveedor anuncia para presentarse. Sin esto, no anuncia ninguno. */
  authMethods?: string[];
  /** Si el correo no va en el token y hay que pedirlo aparte. */
  emailOnlyInUserInfo?: boolean;
  /** Puerto fijo, para un recorrido a mano. Sin esto toma uno libre. */
  port?: number;
  /**
   * Nombre con que se anuncia la pantalla de entrada (`authorization_endpoint`), cuando no es el
   * del emisor. Tiene que llegar a esta misma máquina (`localhost`): así la pantalla queda en otro
   * origen que el emisor, como permite el estándar.
   */
  authorizationHost?: string;
}

export interface FakeTamper {
  /** Cambia los datos del token antes de firmarlo. */
  claims?: (claims: Record<string, unknown>) => Record<string, unknown>;
  /** Firma con una llave que el proveedor no publica. */
  rogueKey?: boolean;
  /** Cambia los datos de la persona que entrega aparte. */
  userInfo?: (claims: Record<string, unknown>) => Record<string, unknown>;
  /**
   * No respeta el pedido de una identificación nueva (`prompt=login`, `max_age`): entrega la
   * sesión que la persona ya tenía, con su `auth_time` viejo.
   */
  ignoreReauth?: boolean;
  /** Corre el reloj del proveedor estos segundos: mueve `iat`, `exp` y `auth_time` por igual. */
  clockSkewSeconds?: number;
}

/** Lo que la app pidió en una autorización, para comprobar qué manda. */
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
  clientId: string;
  clientSecret: string;
  /** Lo que se puede torcer. Cada prueba lo deja como lo encontró con `reset`. */
  tamper: FakeTamper;
  /** Los canjes de código que recibió, para comprobar qué manda la app. */
  tokenRequests: TokenRequest[];
  /** Las autorizaciones que atendió, en orden. */
  authorizations: AuthorizationRequest[];
  /** Cuántas veces se leyó la descripción del proveedor. */
  discoveryReads: () => number;
  /**
   * Hace lo que haría el navegador en el proveedor: recibe la dirección a la que la app mandó
   * a la persona, la deja entrar como `person` y devuelve la dirección de vuelta a la app.
   */
  authorize(authorizationUrl: string, person: FakePerson): URL;
  /** Para un recorrido con navegador: quién entra cuando alguien visita la autorización. */
  signInAs(person: FakePerson | null): void;
  reset(): void;
  close(): Promise<void>;
}

interface Grant {
  person: FakePerson;
  nonce: string | null;
  challenge: string;
  redirectUri: string;
  used: boolean;
  /** El `auth_time` que llevará el token, con el reloj del proveedor. */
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
  /** La hora del proveedor, en segundos, con el corrimiento que pida la prueba. */
  const providerNow = () => Math.floor(Date.now() / 1000) + (tamper.clockSkewSeconds ?? 0);

  function grantFor(authorizationUrl: URL, person: FakePerson): URL {
    const q = authorizationUrl.searchParams;
    const redirectUri = q.get("redirect_uri");
    const state = q.get("state");
    const challenge = q.get("code_challenge");
    if (q.get("response_type") !== "code") throw new Error("fake provider: response_type");
    if (q.get("client_id") !== clientId) throw new Error("fake provider: client_id");
    if (!(q.get("scope") ?? "").split(" ").includes("openid")) {
      throw new Error("fake provider: scope");
    }
    if (!redirectUri || !state) throw new Error("fake provider: redirect_uri or state missing");
    if (!challenge || q.get("code_challenge_method") !== "S256") {
      throw new Error("fake provider: PKCE S256 required");
    }
    const prompt = q.get("prompt");
    const maxAge = q.get("max_age");
    authorizations.push({ prompt, maxAge });
    // Pedir una identificación nueva: la persona vuelve a escribir sus datos ahora mismo.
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
    back.searchParams.set("iss", issuer);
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
      secretOk: sentSecret === clientSecret,
      params,
    };
    tokenRequests.push(record);
    if (!record.clientIdOk || !record.secretOk) {
      return json(response, 401, { error: "invalid_client" });
    }
    const grant = grants.get(params.code ?? "");
    const verifier = params.code_verifier ?? "";
    const challengeOk =
      grant !== undefined &&
      createHash("sha256").update(verifier).digest("base64url") === grant.challenge;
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
      auth_time: grant.authTime,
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
    const url = new URL(request.url ?? "/", issuer);
    const handle = async () => {
      if (url.pathname === "/.well-known/openid-configuration") {
        discoveryCount += 1;
        return json(response, 200, {
          issuer,
          authorization_endpoint: authorizationEndpoint,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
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
        response.writeHead(302, { location: grantFor(url, browserPerson).toString() });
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
  issuer = `http://127.0.0.1:${port}`;
  authorizationEndpoint = `http://${options.authorizationHost ?? "127.0.0.1"}:${port}/authorize`;

  return {
    issuer,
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
