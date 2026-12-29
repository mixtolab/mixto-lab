import { describe, expect, it } from "vitest";
import { copyAddress } from "./share";

const address = "https://example.test/w/acme/p/sales?v.store=North&vd=week";

describe("sharing a page", () => {
  it("copies the address as it is, filters included", async () => {
    const copied: string[] = [];
    const clipboard = { writeText: async (text: string) => void copied.push(text) };
    expect(await copyAddress(clipboard, address)).toBe("copied");
    expect(copied).toEqual([address]);
  });

  it("asks to copy by hand where the browser has no clipboard or refuses", async () => {
    expect(await copyAddress(undefined, address)).toBe("manual");
    const denied = { writeText: async () => Promise.reject(new Error("denied")) };
    expect(await copyAddress(denied, address)).toBe("manual");
  });
});
