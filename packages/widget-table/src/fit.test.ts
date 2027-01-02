import { describe, expect, it } from "vitest";
import { ARROW_BEFORE, type FitColumn, fitColumns, inTwo, type Side } from "./fit";

/** Every letter is as wide as the next: what is tried is how the room is split. */
const widthOf = (text: string) => text.length * 7;

const name = (given: Partial<FitColumn> = {}): FitColumn => ({
  id: "name",
  figure: false,
  label: "Name",
  group: "",
  widest: 160,
  beside: 0,
  most: 120,
  before: 26,
  asked: null,
  ...given,
});
const figure = (id: string, given: Partial<FitColumn> = {}): FitColumn => ({
  id,
  figure: true,
  label: id,
  group: "",
  widest: 60,
  beside: 0,
  most: 0,
  before: 0,
  asked: null,
  ...given,
});
const laid = (width: number, columns: readonly FitColumn[]) =>
  fitColumns({ width, columns, card: 14, widthOf });
const taken = ({ tracks }: ReturnType<typeof fitColumns>) =>
  tracks.reduce((all, { width, beside }) => all + width + beside, 0);
const px = (side: Side) => (side === "card" ? 14 : side);
const SIX = ["a", "b", "c", "d", "e", "f"];

describe("how the room of a table is split", () => {
  it("takes the whole box, and what is left goes to the figures evenly", () => {
    const found = laid(1000, [name(), figure("a"), figure("b"), figure("c")]);
    expect(taken(found)).toBe(1000);
    expect(found.total).toBe(1000);
    const rooms = found.tracks.slice(1).map(({ room }) => room);
    expect(Math.max(...rooms) - Math.min(...rooms)).toBeLessThanOrEqual(1);
    expect(found).toMatchObject({ narrow: false, tight: false, split: false });
    // The name is as wide as its longest one asks for, and no more.
    expect(found.tracks[0]?.room).toBe(160 + 2 + 26);
  });

  it.each([1400, 1000, 700, 560, 480, 390, 320, 240])(
    "never makes a figure narrower than what it says, with %i pixels",
    (width) => {
      const found = laid(width, [
        name({ widest: 840, most: 300 }),
        ...SIX.map((id) => figure(id, { widest: 74, beside: 44 })),
      ]);
      for (const track of found.tracks.slice(1)) {
        // Of its own air it may give two pixels, and then it is over the air and not over a figure.
        expect(track.width - px(track.left)).toBeGreaterThanOrEqual(74 - 2);
        if (track.beside > 0) expect(track.beside - px(track.right)).toBeGreaterThanOrEqual(44);
      }
      expect(found.total).toBe(Math.max(width, taken(found)));
    },
  );

  it.each([1400, 1000, 700, 560, 480, 390, 320, 240])(
    "keeps room for the arrow of the order beside any name, with %i pixels",
    (width) => {
      // Names wider than their figures: the room of the column is that of its name.
      const columns = SIX.map((id) => figure(id, { label: "Borrowed", widest: 30, beside: 30 }));
      const { tracks } = laid(width, [name(), ...columns]);
      for (const [at, track] of tracks.entries()) {
        if (at === 0) continue;
        const before = tracks[at - 1];
        // The names of the rows stay over what goes under them, with their air.
        const air = px(track.left) + (at > 1 && before ? px(before.right) : 0);
        const own = track.width - px(track.left);
        expect(own + air - widthOf("Borrowed"), `column ${at}`).toBeGreaterThanOrEqual(
          ARROW_BEFORE,
        );
      }
    },
  );

  it("breaks the names of the columns in two before closing the air between them", () => {
    const long = (id: string) => figure(id, { label: "Visits per day", widest: 40 });
    const columns = [name(), ...SIX.map(long)];
    const roomy = laid(1200, columns);
    expect(roomy.tracks[1]?.head).toEqual(["Visits per day"]);
    const closer = laid(700, columns);
    expect(closer).toMatchObject({ split: true, tight: false, total: 700 });
    expect(closer.tracks[1]?.head).toEqual(["Visits", "per day"]);
  });

  it("cuts the names of the rows only while nine in ten stay whole", () => {
    const columns = [
      name({ widest: 260, most: 120 }),
      ...SIX.slice(0, 5).map((id) => figure(id, { widest: 48 })),
    ];
    const found = laid(480, columns);
    expect(found.total).toBe(480);
    expect(found.tracks[0]?.room).toBeGreaterThanOrEqual(120 + 26);
    // When not even that is enough, they are not cut for nothing: the table scrolls.
    const many = [name({ widest: 260, most: 120 }), ...SIX.map((id) => figure(id, { widest: 70 }))];
    const wide = laid(480, many);
    expect(wide.total).toBeGreaterThan(480);
    expect(wide.tracks[0]?.room).toBeGreaterThanOrEqual(120 + 26);
  });

  it("tells a group apart with air, and only where it starts", () => {
    const found = laid(900, [
      name(),
      figure("a", { group: "Sales" }),
      figure("b", { group: "Sales" }),
      figure("c", { group: "Visits" }),
    ]);
    expect(found.tracks.map(({ left }) => left)).toEqual(["card", 20, 7, 20]);
  });

  it("on a narrow box leaves the changes out before the first figure", () => {
    const columns = [name(), figure("a", { beside: 44 }), figure("b", { beside: 44 })];
    expect(laid(390, columns)).toMatchObject({ narrow: true, tiny: false });
    const found = laid(240, columns);
    expect(found.tiny).toBe(true);
    expect(found.tracks.every(({ beside }) => beside === 0)).toBe(true);
    const [first, second] = found.tracks;
    expect((first?.width ?? 0) + (second?.width ?? 0)).toBeLessThanOrEqual(240);
  });

  it("keeps the width somebody chose, which for a figure is only the least", () => {
    const found = laid(1000, [name({ asked: 320 }), figure("a", { asked: 200 }), figure("b")]);
    expect(found.tracks[0]?.room).toBe(320 + 26);
    const small = laid(300, [name({ asked: 96 }), figure("a", { asked: 10 })]);
    expect(small.tracks[0]?.room).toBe(96 + 26);
    expect(small.tracks[1]?.room).toBeGreaterThanOrEqual(60);
  });

  it("fits a table that has only texts, or only a figure", () => {
    expect(taken(laid(600, [name()]))).toBe(600);
    expect(taken(laid(600, [figure("a")]))).toBe(600);
    expect(laid(600, []).tracks).toEqual([]);
  });
});

it("keeps the columns in the order they are given, however narrow the table is", () => {
  const city = name({ id: "city" });
  const kind = name({ id: "kind", group: "About" });
  for (const width of [900, 584, 390, 240]) {
    const found = laid(width, [name(), city, kind, figure("a")]);
    expect(found.tracks.map(({ id }) => id)).toEqual(["name", "city", "kind", "a"]);
  }
});

it("breaks a name where its longest line is shortest, and never inside a word", () => {
  expect(inTwo("Visits per day", widthOf)).toEqual(["Visits", "per day"]);
  expect(inTwo("Visits", widthOf)).toEqual(["Visits"]);
  expect(inTwo("", widthOf)).toEqual([""]);
});

it("says how much fits beside a figure without touching it", () => {
  const [, track] = laid(600, [name(), figure("a", { beside: 40 })]).tracks;
  expect(track?.beside).toBeGreaterThan(40);
  expect(track?.besideRoom).toBe((track?.beside ?? 0) - px(track?.right ?? 4) - 6);
  expect(laid(600, [name(), figure("a")]).tracks[1]?.besideRoom).toBe(0);
});
