import { describe, expect, it } from "vitest";
import { ADDRESS_FORMATS, fitsAddressFormat } from "./address-format";
import { pastedAddresses } from "./testing";

describe("the form of an address", () => {
  it.each([
    "db.example.test",
    "db.example.test.",
    "localhost",
    "db-1",
    "my_server",
    "ñandú.example.test",
    "xn--and-6ma2c.example.test",
    "10.0.0.5",
    "::1",
    "[2001:db8::1]",
    "fe80::1%eth0",
    "  db.example.test  ",
  ])("%j is a server", (text) => {
    expect(fitsAddressFormat("server", text)).toBe(true);
    expect(fitsAddressFormat("servers", text)).toBe(true);
  });

  it.each([
    "",
    " ",
    ".",
    "a..b",
    "db.example.test:5432",
    "[::1]:5432",
    "db.example.test/sales",
    "one.example.test,two.example.test",
    "[db.example.test]",
    "fe80::1%eth0:x@y",
    "a b",
    "a=b",
    "a;b",
  ])("%j is not a server", (text) => {
    expect(fitsAddressFormat("server", text)).toBe(false);
  });

  it.each([
    "one.example.test:27017, two.example.test:27018",
    "one.example.test,two.example.test,",
    "[::1]:27017",
    "10.0.0.5:27017,db",
  ])("%j is a list of servers", (text) => {
    expect(fitsAddressFormat("servers", text)).toBe(true);
  });

  it.each(["", ",", "db:0", "db:65536", "db:", "db:abc", ":27017", "db:27017/sales", "a=b,c"])(
    "%j is not a list of servers",
    (text) => {
      expect(fitsAddressFormat("servers", text)).toBe(false);
    },
  );

  it.each([
    "https://api.example.test",
    "https://api.example.test/v2/",
    "HTTP://localhost:8080",
    "https://[::1]:9000/a",
    "https://api.example.test/items:search",
    "https://api.example.test/%40team/data",
    "https://ñandú.example.test/a",
  ])("%j is a web address", (text) => {
    expect(fitsAddressFormat("web_address", text)).toBe(true);
  });

  it.each([
    "",
    "api.example.test",
    "https:/api.example.test",
    "https://",
    "ftp://api.example.test",
    "https://ana@api.example.test",
    "https://api.example.test/@team",
    "https://reader:12/x@api.example.test",
    "https://api.example.test?key=1",
    "https://api.example.test?",
    "https://api.example.test#a",
    "https:\\\\api.example.test",
    "https://a=b;c=d",
    "https://api.example.test:70000",
  ])("%j is not a web address", (text) => {
    expect(fitsAddressFormat("web_address", text)).toBe(false);
  });

  it("no form takes a complete address with the password inside", () => {
    const addresses = pastedAddresses("invented-secret-77");
    expect(addresses).toHaveLength(52);
    for (const format of ADDRESS_FORMATS) {
      expect(addresses.filter((address) => fitsAddressFormat(format, address))).toEqual([]);
    }
  });
});
