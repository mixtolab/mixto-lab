import { expect, it } from "vitest";
import { sizeFor } from "./sizes";

it("is the largest size of the theme that fits, in the space unit of the theme", () => {
  expect(sizeFor(184, 4)).toEqual({ side: 184, unit: 4, box: "w-46" });
  expect(sizeFor(191.9, 4)).toMatchObject({ side: 184 });
  expect(sizeFor(184, 3)).toMatchObject({ side: 180, box: "w-60" });
  expect(sizeFor(9999, 4)).toMatchObject({ side: 576, box: "w-144" });
});

it("is the smallest there is when none fits", () => {
  expect(sizeFor(3, 4)).toEqual({ side: 32, unit: 4, box: "w-8" });
});
