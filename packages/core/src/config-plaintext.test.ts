/**
 * `S3_ENDPOINT` with `http://` and `PLAINTEXT_NETWORKS` (ADR 0120): the object store only talks
 * unencrypted with the machine itself or with what the installation declares. It is decided by the
 * text of the address, without resolving names.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { AppError } from "./errors";

const valid = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DRIVER: "s3",
  S3_ENDPOINT: "https://archivos.ejemplo.test",
  S3_REGION: "region-1",
  S3_BUCKET: "mixto",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "clave-s3-inventada-7731",
};

/** The problems `loadConfig` gives, and the whole error (to look at what it writes). */
function problemsOf(env: Record<string, string>) {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const failure = error as AppError;
    expect(failure.code).toBe("config_invalid");
    return {
      problems: failure.details.problems as { variable: string; problem: string }[],
      error: failure,
    };
  }
  return { problems: [], error: undefined };
}

describe("S3_ENDPOINT con http://", () => {
  it("hacia la propia máquina arranca, sin declarar nada", () => {
    for (const S3_ENDPOINT of [
      "http://localhost:9000",
      "http://127.0.0.1:9000",
      "http://[::1]:9000",
      "http://LOCALHOST:9000",
    ]) {
      expect(loadConfig({ ...valid, S3_ENDPOINT }).S3_ENDPOINT).toBe(S3_ENDPOINT);
    }
  });

  it("hacia otra máquina no arranca, y el mensaje dice qué hacer", () => {
    for (const S3_ENDPOINT of [
      "http://archivos.ejemplo.test",
      "http://archivos.ejemplo.test:9000/",
      "http://10.0.0.5:9000",
      "http://minio:9000",
      "http://[fd00::5]:9000",
      "http://127.0.0.2:9000",
    ]) {
      const { problems } = problemsOf({ ...valid, S3_ENDPOINT });
      expect(
        problems.map((p) => p.variable),
        S3_ENDPOINT,
      ).toEqual(["S3_ENDPOINT"]);
      expect(problems[0]?.problem).toContain("PLAINTEXT_NETWORKS");
      expect(problems[0]?.problem).toContain("https://");
    }
  });

  it("con https:// arranca hacia cualquier servidor", () => {
    expect(loadConfig({ ...valid, S3_ENDPOINT: "https://archivos.ejemplo.test" }).S3_ENDPOINT).toBe(
      "https://archivos.ejemplo.test",
    );
  });

  it("hacia un nombre declarado arranca, con sus subdominios y solo en el borde de una etiqueta", () => {
    const declared = { ...valid, PLAINTEXT_NETWORKS: "minio.interno" };
    for (const S3_ENDPOINT of ["http://minio.interno:9000", "http://bucket.minio.interno:9000"]) {
      expect(loadConfig({ ...declared, S3_ENDPOINT }).S3_ENDPOINT, S3_ENDPOINT).toBe(S3_ENDPOINT);
    }
    for (const S3_ENDPOINT of [
      "http://malminio.interno:9000",
      "http://minio.interno.example.test",
    ]) {
      expect(problemsOf({ ...declared, S3_ENDPOINT }).problems.map((p) => p.variable)).toEqual([
        "S3_ENDPOINT",
      ]);
    }
  });

  it("hacia una IP declarada, o dentro de un rango declarado, arranca", () => {
    const declared = { ...valid, PLAINTEXT_NETWORKS: "10.0.0.0/8, fd00::/8, 192.168.1.20" };
    for (const S3_ENDPOINT of [
      "http://10.4.5.6:9000",
      "http://192.168.1.20:9000",
      "http://[fd00::5]:9000",
    ]) {
      expect(loadConfig({ ...declared, S3_ENDPOINT }).S3_ENDPOINT, S3_ENDPOINT).toBe(S3_ENDPOINT);
    }
    for (const S3_ENDPOINT of ["http://11.0.0.1:9000", "http://192.168.1.21:9000"]) {
      expect(problemsOf({ ...declared, S3_ENDPOINT }).problems.map((p) => p.variable)).toEqual([
        "S3_ENDPOINT",
      ]);
    }
  });

  it("un nombre no se resuelve: un rango declarado no cubre un nombre, ni un nombre declarado una IP", () => {
    expect(
      problemsOf({ ...valid, PLAINTEXT_NETWORKS: "10.0.0.0/8", S3_ENDPOINT: "http://minio:9000" })
        .problems,
    ).toHaveLength(1);
    expect(
      problemsOf({ ...valid, PLAINTEXT_NETWORKS: "minio", S3_ENDPOINT: "http://10.0.0.5:9000" })
        .problems,
    ).toHaveLength(1);
  });

  it("el mensaje no lleva el usuario ni la clave de la dirección", () => {
    const { problems, error } = problemsOf({
      ...valid,
      S3_ENDPOINT: "http://usuario:clave-inventada-8842@archivos.ejemplo.test:9000",
    });
    expect(problems.map((p) => p.variable)).toEqual(["S3_ENDPOINT"]);
    expect(problems[0]?.problem).toContain("archivos.ejemplo.test");
    expect(`${error?.message}${JSON.stringify(error?.details)}`).not.toContain(
      "clave-inventada-8842",
    );
    expect(`${error?.message}${JSON.stringify(error?.details)}`).not.toContain("usuario");
  });

  it("vale también si el adaptador de archivos es otro: la dirección escrita no se deja a medias", () => {
    const { problems } = problemsOf({
      ...valid,
      FILES_DRIVER: "disk",
      FILES_DIR: "/tmp/files",
      S3_ENDPOINT: "http://archivos.ejemplo.test",
    });
    expect(problems.map((p) => p.variable)).toEqual(["S3_ENDPOINT"]);
  });
});

describe("PLAINTEXT_NETWORKS", () => {
  it("vacía de fábrica", () => {
    expect(loadConfig(valid).PLAINTEXT_NETWORKS).toEqual([]);
  });

  it("es una lista de nombres, IP y rangos, en minúsculas", () => {
    const config = loadConfig({
      ...valid,
      PLAINTEXT_NETWORKS: " Minio.Interno , 10.0.0.0/8,fd00::/8 ",
    });
    expect(config.PLAINTEXT_NETWORKS).toEqual(["minio.interno", "10.0.0.0/8", "fd00::/8"]);
  });

  it("rechaza lo que no es nombre, IP ni rango, y nombra la variable", () => {
    for (const PLAINTEXT_NETWORKS of [
      "http://minio.interno",
      "minio:9000",
      "10.0.0.0/40",
      "*.interno",
    ]) {
      const { problems } = problemsOf({
        ...valid,
        S3_ENDPOINT: "https://a.example.test",
        PLAINTEXT_NETWORKS,
      });
      expect(
        problems.map((p) => p.variable),
        PLAINTEXT_NETWORKS,
      ).toEqual(["PLAINTEXT_NETWORKS"]);
    }
  });
});

describe("OIDC_ISSUER sigue como estaba", () => {
  const oidc = {
    ...valid,
    S3_ENDPOINT: "https://archivos.ejemplo.test",
    OIDC_CLIENT_ID: "mixto",
    OIDC_CLIENT_SECRET: "secreto-inventado",
  };

  it("http:// solo hacia la propia máquina, aunque haya servidores declarados", () => {
    const declared = { ...oidc, PLAINTEXT_NETWORKS: "id.example.test" };
    expect(
      problemsOf({ ...declared, OIDC_ISSUER: "http://id.example.test" }).problems.map(
        (p) => p.variable,
      ),
    ).toEqual(["OIDC_ISSUER"]);
    for (const OIDC_ISSUER of [
      "http://localhost:8080",
      "http://127.0.0.1:9000",
      "http://[::1]:9000",
    ]) {
      expect(loadConfig({ ...oidc, OIDC_ISSUER }).OIDC_ISSUER).toBe(OIDC_ISSUER);
    }
    expect(problemsOf({ ...oidc, OIDC_ISSUER: "http://127.0.0.2:9000" }).problems).toHaveLength(1);
  });
});
