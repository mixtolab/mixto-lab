/**
 * Clases de direcciones y la regla de la instalación. Las direcciones son de los rangos
 * reservados para ejemplos o de los rangos que se quiere probar.
 */
import { describe, expect, it } from "vitest";
import {
  type AddressKind,
  classifyIp,
  embeddedIpv4,
  formatIp,
  parseIp,
  parseIpRange,
} from "./addresses";
import { checkAddress, DEFAULT_NETWORK_POLICY, networkPolicyFrom } from "./policy";

const kindOf = (text: string): AddressKind | null => {
  const ip = parseIp(text);
  return ip ? classifyIp(ip) : null;
};

/** Todas las formas de llegar a una dirección de metadatos que una regla tiene que atajar. */
const METADATA_FORMS = [
  "169.254.169.254",
  "169.254.170.2",
  "169.254.170.23",
  "100.100.100.200",
  "168.63.129.16",
  "192.0.0.192",
  "fd00:ec2::254",
  "fd20:ce::254",
  "[fd00:ec2::254]",
  // El bloque entero: ahí está también la dirección que entrega credenciales a un contenedor.
  "fd00:ec2::23",
  "fd00:ec2::253",
  "fd00:ec2:0:1::7",
  "fd00:42::42",
  "fd00:a9fe:a9fe::1",
  "fd00:c1::a9fe:a9fe",
  "::ffff:169.254.169.254",
  "::ffff:a9fe:a9fe",
  "0:0:0:0:0:ffff:a9fe:a9fe",
  "::ffff:0:169.254.169.254",
  "64:ff9b::169.254.169.254",
  "64:ff9b::a9fe:a9fe",
  "2002:a9fe:a9fe::1",
  "::169.254.169.254",
  "::ffff:100.100.100.200",
  "64:ff9b::6464:64c8",
  // ISATAP: la IPv4 va al final de una dirección de cualquier red.
  "2a0f:6::5efe:169.254.169.254",
  "2a0f:6::200:5efe:a9fe:a9fe",
];

describe("leer direcciones", () => {
  it("lee IPv4 e IPv6 en sus formas de siempre", () => {
    expect(parseIp("10.0.0.1")?.version).toBe(4);
    expect(parseIp("::1")?.version).toBe(6);
    expect(parseIp("[2001:db8::1]")?.version).toBe(6);
    expect(parseIp("fe80::1%eth0")).toMatchObject({ version: 6, zone: "eth0" });
    expect(Array.from(parseIp("::ffff:10.1.2.3")?.bytes ?? [])).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 10, 1, 2, 3,
    ]);
  });

  it("rechaza lo que no es una dirección o se presta a dos lecturas", () => {
    for (const text of [
      "",
      "256.1.1.1",
      "010.0.0.1",
      "1.2.3",
      "2130706433",
      "0x7f.0.0.1",
      "1:2:3:4:5:6:7:8:9",
      "1::2::3",
      "::g",
      "fe80::1%",
      "datos.ejemplo.test",
      // Una IPv4 con puntos solo vale al final de una IPv6.
      "1.2.3.4::",
      "1.2.3.4::1",
      "1.2.3.4:1:2:3:4:5:6",
    ]) {
      expect(parseIp(text), text).toBeNull();
    }
  });

  it("escribe de nuevo una dirección leída, siempre de la misma forma", () => {
    const cases: [string, string][] = [
      ["10.1.2.3", "10.1.2.3"],
      ["[::1]", "::1"],
      ["0:0:0:0:0:0:0:1", "::1"],
      ["::", "::"],
      ["::FFFF:127.0.0.1", "::ffff:7f00:1"],
      ["FD00:0EC2:0:0:0:0:0:254", "fd00:ec2::254"],
      ["2a0f:6:0:0:1:0:0:1", "2a0f:6::1:0:0:1"],
      ["2a0f:0:1:2:3:4:5:6", "2a0f:0:1:2:3:4:5:6"],
      ["2a0f:6::", "2a0f:6::"],
      ["fe80::1%eth0", "fe80::1%eth0"],
    ];
    for (const [text, written] of cases) {
      const ip = parseIp(text);
      if (!ip) throw new Error(`${text} should parse`);
      expect(formatIp(ip), text).toBe(written);
      // Lo escrito se lee igual: es la misma dirección.
      expect(Array.from(parseIp(written)?.bytes ?? []), text).toEqual(Array.from(ip.bytes));
    }
  });

  it("lee rangos y una dirección sola como un rango de uno", () => {
    expect(parseIpRange("10.0.0.0/8")).toMatchObject({ version: 4, prefix: 8 });
    expect(parseIpRange("fd00::/8")).toMatchObject({ version: 6, prefix: 8 });
    expect(parseIpRange("10.1.2.3")).toMatchObject({ prefix: 32 });
    for (const text of ["10.0.0.0/33", "10.0.0.0/x", "10.0.0.0/8/1", "fe80::1%eth0/64"]) {
      expect(parseIpRange(text), text).toBeNull();
    }
  });
});

describe("clases de direcciones", () => {
  it("reconoce cada clase", () => {
    const cases: [string, AddressKind][] = [
      ["5.6.7.8", "public"],
      ["2a0f:6::1", "public"],
      ["10.20.30.40", "private"],
      ["172.31.255.255", "private"],
      ["172.32.0.1", "public"],
      ["192.168.1.10", "private"],
      ["fd12:3456::1", "private"],
      ["100.64.0.1", "shared"],
      ["127.0.0.1", "loopback"],
      ["127.200.0.1", "loopback"],
      ["::1", "loopback"],
      ["169.254.1.1", "link_local"],
      ["fe80::1", "link_local"],
      ["fe80::1%eth0", "link_local"],
      ["0.0.0.0", "unspecified"],
      ["::", "unspecified"],
      ["224.0.0.1", "multicast"],
      ["ff02::1", "multicast"],
      ["255.255.255.255", "reserved"],
      ["240.0.0.1", "reserved"],
      ["192.0.2.10", "reserved"],
      ["198.18.0.1", "reserved"],
      ["2001:db8::1", "reserved"],
      ["2001::1", "reserved"],
      ["2001:2::1", "reserved"],
      ["4000::1", "reserved"],
    ];
    for (const [text, kind] of cases) expect(kindOf(text), text).toBe(kind);
  });

  it("las direcciones de metadatos lo son en cualquiera de sus formas", () => {
    for (const text of METADATA_FORMS) expect(kindOf(text), text).toBe("metadata");
  });

  it("una IPv6 con una IPv4 adentro vale lo que la IPv4", () => {
    expect(kindOf("::ffff:127.0.0.1")).toBe("loopback");
    expect(kindOf("::ffff:10.0.0.1")).toBe("private");
    expect(kindOf("2002:0a00:0001::")).toBe("private");
    expect(kindOf("64:ff9b::5.6.7.8")).toBe("public");
    expect(kindOf("::ffff:169.254.1.1")).toBe("link_local");
    expect(kindOf("2a0f:6::5efe:10.0.0.1")).toBe("private");
    expect(kindOf("2a0f:6::5efe:5.6.7.8")).toBe("public");
    expect(kindOf("fe80::5efe:5.6.7.8")).toBe("link_local");
    expect(embeddedIpv4(parseIp("::1") ?? { version: 6, bytes: new Uint8Array(16) })).toBeNull();
  });

  it("las formas retiradas de llevar una IPv4 no son públicas aunque la IPv4 lo sea", () => {
    expect(kindOf("::5.6.7.8")).toBe("reserved");
    expect(kindOf("::ffff:0:5.6.7.8")).toBe("reserved");
    expect(kindOf("::ffff:5.6.7.8")).toBe("public");
    expect(kindOf("::10.0.0.1")).toBe("reserved");
    expect(kindOf("::0.0.0.2")).toBe("unspecified");
  });
});

describe("la regla de la instalación", () => {
  const strict = networkPolicyFrom({ privateNetworks: "deny" });
  const listed = networkPolicyFrom({ privateNetworks: "10.20.0.0/16, fd12::/16" });
  if (!strict.ok || !listed.ok) throw new Error("policies should parse");

  it("los metadatos se bloquean siempre, con cualquier ajuste", () => {
    const open = networkPolicyFrom({ privateNetworks: "0.0.0.0/0, ::/0" });
    if (!open.ok) throw new Error("policy should parse");
    for (const policy of [DEFAULT_NETWORK_POLICY, strict.policy, listed.policy, open.policy]) {
      for (const text of METADATA_FORMS) {
        expect(checkAddress(text, policy), text).toMatchObject({
          allowed: false,
          reason: "always_blocked",
        });
      }
    }
  });

  it("por defecto permite las redes privadas y la propia máquina", () => {
    for (const text of ["10.20.30.40", "192.168.1.1", "127.0.0.1", "::1", "100.64.1.1"]) {
      expect(checkAddress(text, DEFAULT_NETWORK_POLICY).allowed, text).toBe(true);
    }
  });

  it("con deny las bloquea, y con una lista permite solo esos rangos", () => {
    expect(checkAddress("10.20.30.40", strict.policy)).toMatchObject({
      allowed: false,
      reason: "private_network",
    });
    expect(checkAddress("::ffff:10.20.30.40", strict.policy).allowed).toBe(false);
    expect(checkAddress("5.6.7.8", strict.policy).allowed).toBe(true);
    expect(checkAddress("10.20.30.40", listed.policy).allowed).toBe(true);
    expect(checkAddress("::ffff:10.20.30.40", listed.policy).allowed).toBe(true);
    expect(checkAddress("fd12:1::1", listed.policy).allowed).toBe(true);
    expect(checkAddress("10.21.0.1", listed.policy).allowed).toBe(false);
    expect(checkAddress("127.0.0.1", listed.policy).allowed).toBe(false);
  });

  it("los rangos bloqueados por la instalación se bloquean aunque sean públicos", () => {
    const blocking = networkPolicyFrom({ blocked: ["5.6.7.0/24", "2a0f:6::/32"] });
    if (!blocking.ok) throw new Error("policy should parse");
    expect(checkAddress("5.6.7.8", blocking.policy)).toMatchObject({
      allowed: false,
      reason: "blocked_by_installation",
    });
    expect(checkAddress("64:ff9b::5.6.7.8", blocking.policy).allowed).toBe(false);
    expect(checkAddress("2a0f:6::1", blocking.policy).allowed).toBe(false);
    expect(checkAddress("5.6.8.1", blocking.policy).allowed).toBe(true);
  });

  it("lo que no es una dirección no pasa", () => {
    expect(checkAddress("datos.ejemplo.test", DEFAULT_NETWORK_POLICY)).toMatchObject({
      allowed: false,
      reason: "invalid",
    });
  });

  it("un ajuste mal escrito nombra la variable y el valor", () => {
    expect(networkPolicyFrom({ privateNetworks: "10.0.0.0/8, nada" })).toEqual({
      ok: false,
      problems: [
        {
          variable: "CONNECTOR_PRIVATE_NETWORKS",
          problem: '"nada" is not an IP address or range like 10.0.0.0/8',
        },
      ],
    });
    expect(networkPolicyFrom({ blocked: "10.0.0.0/40" }).ok).toBe(false);
    expect(networkPolicyFrom({ privateNetworks: " DENY " })).toMatchObject({
      ok: true,
      policy: { privateNetworks: "deny" },
    });
    expect(networkPolicyFrom({})).toMatchObject({ ok: true, policy: { privateNetworks: "allow" } });
  });
});
