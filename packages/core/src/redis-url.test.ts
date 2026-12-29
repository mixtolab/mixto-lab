import { describe, expect, it } from "vitest";
import { readRedisUrl } from "./redis-url";

describe("la dirección de Redis", () => {
  it("lee servidor, puerto, base, usuario, clave y cifrado", () => {
    expect(readRedisUrl("redis://cache.example.test")).toEqual({
      host: "cache.example.test",
      port: 6379,
      username: undefined,
      password: undefined,
      db: 0,
      tls: false,
    });
    expect(readRedisUrl("rediss://usuario:cl%40ve%2F1@cache.example.test:6380/3")).toEqual({
      host: "cache.example.test",
      port: 6380,
      username: "usuario",
      password: "cl@ve/1",
      db: 3,
      tls: true,
    });
    // Password only, without a user: it is the common form.
    expect(readRedisUrl("redis://:solo-clave@cache.example.test/")?.username).toBeUndefined();
    expect(readRedisUrl("redis://:solo-clave@cache.example.test/")?.password).toBe("solo-clave");
    // An IPv6 connects without the brackets of the address.
    expect(readRedisUrl("redis://[::1]:6379")?.host).toBe("::1");
  });

  it("no lee lo que no tiene la forma, sin decir qué parte", () => {
    for (const text of [
      "",
      "cache.example.test:6379",
      "https://cache.example.test",
      "redis://",
      "redis://cache.example.test:0",
      "redis://cache.example.test:70000",
      "redis://cache.example.test/uno",
      "redis://cache.example.test/1/2",
      "redis://cache.example.test?db=1",
      "redis://cache.example.test#x",
      "redis://:%zz@cache.example.test",
    ]) {
      expect(readRedisUrl(text), text).toBeUndefined();
    }
  });
});
