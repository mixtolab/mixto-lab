/** Which computers get the light and what happens to the ones that cannot keep up (ADR 0355). */
import { describe, expect, it } from "vitest";
import { FRESH, isImitated, type Pace, paceAfter } from "./pace";

/** What the light looks like after drawing for that long at that pace. */
function after(seconds: number, waited: number, from: Pace = FRESH): Pace {
  let pace = from;
  for (let spent = 0; spent < seconds * 1000 && !pace.tired; spent += waited) {
    pace = paceAfter(pace, waited);
  }
  return pace;
}

describe("a graphics card imitated by the processor", () => {
  it.each([
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)",
    "Google SwiftShader",
    "llvmpipe (LLVM 15.0.7, 256 bits)",
    "llvmpipe, or similar",
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Apple Software Renderer",
    "GDI Generic",
  ])("is known by its name: %s", (card) => {
    expect(isImitated(card)).toBe(true);
  });

  it.each([
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
    "Apple GPU",
    "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Mesa Intel(R) Iris(R) Xe Graphics (TGL GT2)",
    "Adreno (TM) 640",
    "Mali-G78",
    "",
  ])("a real one is not taken for it: %s", (card) => {
    expect(isImitated(card)).toBe(false);
  });
});

describe("the pace of the light", () => {
  it.each([8, 16.7])(
    "with a frame every %d ms nothing is taken away, for as long as it lasts",
    (ms) => {
      expect(after(60, ms)).toEqual(FRESH);
    },
  );

  it("a stumble, however long, changes nothing", () => {
    const stumbled = paceAfter(paceAfter(FRESH, 4_000), 300);
    expect(stumbled).toMatchObject({ detail: 1, tired: false });
    expect(after(5, 16.7, stumbled)).toEqual(FRESH);
  });

  it("a slow computer gets fewer points and does not stop if that is enough", () => {
    const softened = after(2, 40);
    expect(softened.detail).toBe(0.75);
    expect(after(60, 16.7, softened)).toMatchObject({ detail: 0.75, tired: false });
  });

  it("a browser that saves battery, at half the frames, keeps the light moving", () => {
    expect(after(60, 33.3).tired).toBe(false);
  });

  it.each([60, 200, 700, 3_000])("one that takes %d ms for each frame ends up still", (ms) => {
    expect(after(60, ms).tired).toBe(true);
  });

  it("the slower it is, the sooner it stops: with half a second for each frame, in under ten", () => {
    expect(after(10, 500).tired).toBe(true);
  });
});
