import { describe, expect, it } from "vitest";
import { regionalFormat } from "./browser-region";

describe("the regional format of the browser", () => {
  it("is that of its country when it says one", () => {
    expect(regionalFormat("es-CL", "Europe/Madrid")).toBe("es-CL");
    expect(regionalFormat("en-US", "America/Santiago")).toBe("en-US");
  });

  it("is that of the country of the time zone when it says only a part of the world", () => {
    const zones = {
      "America/Santiago": "es-CL",
      "Pacific/Easter": "es-CL",
      "America/Mexico_City": "es-MX",
      "America/Bogota": "es-CO",
      "America/Lima": "es-PE",
      // The same zone, with its two names.
      "America/Buenos_Aires": "es-AR",
      "America/Argentina/Buenos_Aires": "es-AR",
      "America/New_York": "es-US",
    };
    for (const [zone, tag] of Object.entries(zones)) {
      expect(regionalFormat("es-419", zone), zone).toBe(tag);
    }
  });

  it("is none when no country can be known", () => {
    expect(regionalFormat("es", "America/Santiago")).toBeNull();
    expect(regionalFormat("es-419", "UTC")).toBeNull();
    expect(regionalFormat("es-419", "not a zone")).toBeNull();
    expect(regionalFormat("", "America/Santiago")).toBeNull();
  });
});
