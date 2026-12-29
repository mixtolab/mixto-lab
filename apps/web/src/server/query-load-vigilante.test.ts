/**
 * The P4 watcher of the load test (`e2e/carga/vigilante.ts`) is not blind: with hand-built histories it
 * marks the skip it must mark, and does not mark what the text allows (the active one of the signal,
 * whoever arrived earlier, something that changed at the same time). The transactions, snapshots and
 * times are made up.
 */
import { describe, expect, it } from "vitest";
import {
  explainTurnSkip,
  type JobVersion,
  judgeSeats,
  judgeTurns,
  parseSnap,
  type SignalVersion,
  type SlotVersion,
  type Snap,
  sees,
  type WatchHistory,
} from "../../e2e/carga/vigilante";

const snap = (xmin: number, xmax: number, xip: number[] = []): Snap => ({
  xmin: BigInt(xmin),
  xmax: BigInt(xmax),
  xip: new Set(xip.map(BigInt)),
});

function builder() {
  let seq = 0;
  const stamp = (xid: number, at: number, photo: Snap) => ({
    seq: ++seq,
    xid: BigInt(xid),
    snap: photo,
    txNow: BigInt(at),
    clock: BigInt(at + 1),
  });
  const job = (
    xid: number,
    at: number,
    photo: Snap,
    fields: {
      jobId: string;
      userId: string;
      status: string;
      runAfter?: number;
      claimedAt?: number | null;
      refresh?: boolean;
    },
  ): JobVersion => ({
    ...stamp(xid, at, photo),
    jobId: fields.jobId,
    userId: fields.userId,
    connectionId: "c",
    refresh: fields.refresh ?? false,
    status: fields.status,
    runAfter: BigInt(fields.runAfter ?? 0),
    leaseUntil: fields.status === "running" ? BigInt(at + 60_000) : null,
    claimedAt:
      fields.claimedAt === undefined || fields.claimedAt === null ? null : BigInt(fields.claimedAt),
  });
  const signal = (xid: number, at: number, photo: Snap, members: string[]): SignalVersion => ({
    ...stamp(xid, at, photo),
    family: "whole",
    members,
    lastGranted: members.length > 0,
  });
  const slot = (
    xid: number,
    at: number,
    photo: Snap,
    fields: {
      op: "I" | "U" | "D";
      slotId: string;
      userId: string;
      state: "running" | "waiting";
      createdAt: number;
      cap: number;
      seen?: string | null;
    },
  ): SlotVersion => ({
    ...stamp(xid, at, photo),
    op: fields.op,
    slotId: fields.slotId,
    connectionId: "c",
    userId: fields.userId,
    background: false,
    state: fields.state,
    createdAt: BigInt(fields.createdAt),
    expiresAt: BigInt(1_000_000),
    maxConcurrent: fields.cap,
    maxPerPerson: 6,
    seen: fields.seen === undefined ? "async:3,whole:7" : fields.seen,
  });
  return { job, signal, slot };
}

describe("las fotos", () => {
  it("lee un pg_snapshot y dice qué ve", () => {
    const photo = parseSnap("100:105:101,103");
    expect(sees(photo, 99n)).toBe(true);
    expect(sees(photo, 101n)).toBe(false);
    expect(sees(photo, 102n)).toBe(true);
    expect(sees(photo, 105n)).toBe(false);
    expect(parseSnap("7:7:").xip.size).toBe(0);
  });
});

describe("el vigilante de los turnos", () => {
  /**
   * R asked for one and waits without ever having had one taken. P already had theirs taken once (it
   * went back to the queue without a slot) and has one taken again: by turns, R went first.
   */
  function history(extra: (b: ReturnType<typeof builder>) => Partial<WatchHistory> = () => ({})) {
    const b = builder();
    const jobs: JobVersion[] = [
      b.job(10, 100, snap(10, 11), { jobId: "r1", userId: "R", status: "queued", runAfter: 100 }),
      b.job(11, 110, snap(11, 12), { jobId: "p1", userId: "P", status: "queued", runAfter: 110 }),
      // First take of P: nobody had had it, and R was not waiting before P either.
      b.job(12, 200, snap(12, 13), {
        jobId: "p1",
        userId: "P",
        status: "running",
        claimedAt: 200,
      }),
      b.job(13, 300, snap(13, 14), {
        jobId: "p1",
        userId: "P",
        status: "queued",
        runAfter: 300,
        claimedAt: 200,
      }),
    ];
    const signals: SignalVersion[] = [b.signal(14, 398, snap(14, 15), [])];
    // The second take of P, with all the earlier in view.
    jobs.push(
      b.job(20, 400, snap(20, 21), {
        jobId: "p1",
        userId: "P",
        status: "running",
        claimedAt: 400,
      }),
    );
    const more = extra(b);
    return {
      jobs: [...jobs, ...(more.jobs ?? [])],
      slots: more.slots ?? [],
      signals: [...signals, ...(more.signals ?? [])],
    };
  }

  it("marca la toma que pasa delante de quien llevaba más sin que se le tomara una", () => {
    const h = history();
    const verdict = judgeTurns(h);
    expect(verdict.claims).toBe(2);
    expect(verdict.withWaiting).toBe(2);
    const claim = h.jobs.at(-1) as JobVersion;
    expect(verdict.skips).toEqual([{ seq: claim.seq, jobId: "p1", userId: "P", ahead: ["R"] }]);
  });

  it("el salto trae lo que vio el vigilante: la toma, su foto G, las versiones de las dos personas y las tomas a la vez", () => {
    // Another transaction, at the same time, took a query of S: G does not see it, and the snapshot
    // of the take does.
    const h = history((b) => ({
      jobs: [
        b.job(9, 90, snap(9, 10), { jobId: "s1", userId: "S", status: "queued" }),
        b.job(18, 395, snap(18, 19), {
          jobId: "s1",
          userId: "S",
          status: "running",
          claimedAt: 395,
        }),
      ],
    }));
    const [skip] = judgeTurns(h).skips;
    if (skip === undefined) throw new Error("sin salto");
    const text = explainTurnSkip(h, skip).split("\n");
    expect(text[0]).toBe("salto: toma 6 de p1 (persona P), xid 20, foto 20:21:, reloj 0.001");
    // G is the signal noted before the take; of P it is seen from its last version that G sees.
    expect(text[1]).toBe("  G: 5, xid 14, foto 14:15:, reloj -0.001");
    expect(text).toContain("  tomó P:");
    expect(text).toContain(
      "    p1 4 queued xid 13 GT inicio -0.100 reloj -0.099 run_after -0.100 vence - toma -0.200",
    );
    expect(text).toContain(
      "    p1 6 running xid 20 -T inicio 0.000 reloj 0.001 run_after -0.400 vence 60.000 toma 0.000",
    );
    expect(text).toContain("  esperaba R:");
    expect(text).toContain(
      "    r1 1 queued xid 10 GT inicio -0.300 reloj -0.299 run_after -0.300 vence - toma -",
    );
    expect(text.filter((line) => line.startsWith("    p1"))).toHaveLength(2);
    expect(text).toContain(
      "  toma a la vez: s1 (persona S) 8 xid 18 -T inicio -0.005 reloj -0.004",
    );
    expect(text.filter((line) => line.startsWith("  toma a la vez"))).toHaveLength(1);
  });

  it("no cuenta una toma de quien toma que G no ve: la toma pudo no verla, y lo suyo solo queda más viejo", () => {
    // R had its take at 250 and waits; P, at 200. By turns P goes. A refresh of P was taken at the
    // same time as the judged take (the take's snapshot sees it, G does not): with it, P would seem
    // to go after R.
    const b = builder();
    const verdict = judgeTurns({
      jobs: [
        b.job(9, 90, snap(9, 10), { jobId: "pr", userId: "P", status: "queued", refresh: true }),
        b.job(10, 100, snap(10, 11), { jobId: "r1", userId: "R", status: "queued", runAfter: 100 }),
        b.job(11, 110, snap(11, 12), { jobId: "p1", userId: "P", status: "queued", runAfter: 110 }),
        b.job(12, 200, snap(12, 13), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 200,
        }),
        b.job(13, 300, snap(13, 14), {
          jobId: "p1",
          userId: "P",
          status: "queued",
          runAfter: 300,
          claimedAt: 200,
        }),
        b.job(14, 250, snap(14, 15), {
          jobId: "r1",
          userId: "R",
          status: "running",
          claimedAt: 250,
        }),
        b.job(15, 260, snap(15, 16), {
          jobId: "r1",
          userId: "R",
          status: "queued",
          runAfter: 260,
          claimedAt: 250,
        }),
        b.job(19, 399, snap(19, 20), {
          jobId: "pr",
          userId: "P",
          status: "running",
          refresh: true,
          claimedAt: 399,
        }),
        b.job(20, 400, snap(20, 21), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 400,
        }),
      ],
      slots: [],
      signals: [b.signal(16, 398, snap(16, 17), [])],
    });
    expect(verdict.claims).toBe(3);
    expect(verdict.withWaiting).toBe(2);
    expect(verdict.skips).toEqual([]);
  });

  it("no marca la activa de la señal: es la excepción del ADR 0118, y se cuenta aparte", () => {
    const verdict = judgeTurns(
      history((b) => ({ signals: [b.signal(15, 350, snap(15, 16), ["p1"])] })),
    );
    expect(verdict.skips).toEqual([]);
    expect(verdict.active).toBe(1);
  });

  it("no juzga a quien tuvo algo escrito a la vez: pudo verse o no", () => {
    const verdict = judgeTurns(
      history((b) => ({
        // Another transaction, which started before the take wrote and was not seen in G, touched R's.
        jobs: [
          b.job(18, 399, snap(18, 19), {
            jobId: "r1",
            userId: "R",
            status: "queued",
            runAfter: 399,
          }),
        ],
      })),
    );
    expect(verdict.skips).toEqual([]);
    expect(verdict.ambiguous).toBeGreaterThan(0);
  });

  it("no juzga a quien otra toma a la vez le tomó la suya, aunque el número de esa transacción pase el xmax de la foto de la toma", () => {
    // The load history (run 17 of 100, with heavy load): the judged take (xid 20) has a snapshot with
    // `xmax` 17, lower than its own number, because `xmax` is the last finished one plus one. The other
    // (xid 18) started earlier, received its number before the judged one on taking R's, and had it
    // locked when the judged one passed by it (`skip locked`). It wrote its take after the judged one
    // started.
    const h = history((b) => ({
      jobs: [
        {
          ...b.job(18, 395, snap(18, 19), {
            jobId: "r1",
            userId: "R",
            status: "running",
            claimedAt: 395,
          }),
          clock: 400n,
        },
      ],
    }));
    const jobs = h.jobs.map((version) =>
      version.xid === 20n ? { ...version, snap: snap(17, 17) } : version,
    );
    const verdict = judgeTurns({ ...h, jobs });
    expect(verdict.skips).toEqual([]);
    expect(verdict.ambiguous).toBeGreaterThan(0);
  });

  it("juzga a quien otra toma le tomó la suya después de que la toma juzgada pasara por ella, aunque haya empezado antes", () => {
    // The other started before the judged one (its `now()` is 395 and the judged one's 400), but
    // received its number (22) after the judged one (20): its first lock, that of R's, is later than
    // the judged one's, which had already passed by R's. R's was free: the judged one had to take it.
    const h = history((b) => ({
      jobs: [
        {
          ...b.job(22, 395, snap(21, 21), {
            jobId: "r1",
            userId: "R",
            status: "running",
            claimedAt: 395,
          }),
          clock: 402n,
        },
      ],
    }));
    const verdict = judgeTurns(h);
    // The take of R's is also judged, and for it that of P was indeed at the same time (lower number):
    // P is left unjudged there. It is the only one.
    expect(verdict.ambiguous).toBe(1);
    expect(verdict.skips).toEqual([
      {
        seq: (h.jobs.find((v) => v.xid === 20n) as JobVersion).seq,
        jobId: "p1",
        userId: "P",
        ahead: ["R"],
      },
    ]);
  });

  it("con un reloj que retrocede, la toma no se juzga y queda anotada: ni verde ni un salto", () => {
    // A transaction later than the take (number 25, and its snapshot sees 24 finished) was left with a
    // clock earlier than the take's `now()` (400): the clock went back. By the clock it would be the G
    // snapshot of the take, and would see what the take could not see.
    const verdict = judgeTurns(
      history((b) => ({ signals: [{ ...b.signal(25, 398, snap(24, 26), []), clock: 399n }] })),
    );
    expect(verdict.clockBack).toHaveLength(1);
    expect(verdict.clockBack[0]?.judged).toMatch(/^seq \d+, xid 20, /);
    expect(verdict.clockBack[0]?.g).toMatch(/^seq \d+, xid 25, foto 24:26:, /);
    expect(verdict.skips).toEqual([]);
  });

  it("con el reloj bien, ninguna toma se anota como reloj que retrocede", () => {
    const verdict = judgeTurns(history());
    expect(verdict.clockBack).toEqual([]);
    expect(verdict.skips).toHaveLength(1);
  });

  it("no marca cuando la que espera todavía no es tomable a la hora de la toma", () => {
    const b = builder();
    const verdict = judgeTurns({
      jobs: [
        b.job(10, 100, snap(10, 11), { jobId: "r1", userId: "R", status: "queued", runAfter: 900 }),
        b.job(11, 110, snap(11, 12), { jobId: "p1", userId: "P", status: "queued" }),
        b.job(12, 200, snap(12, 13), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 200,
        }),
        b.job(13, 300, snap(13, 14), {
          jobId: "p1",
          userId: "P",
          status: "queued",
          claimedAt: 200,
        }),
        b.job(20, 400, snap(20, 21), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 400,
        }),
      ],
      slots: [],
      signals: [b.signal(14, 398, snap(14, 15), [])],
    });
    expect(verdict.skips).toEqual([]);
    expect(verdict.withWaiting).toBe(0);
  });

  it("cuenta como toma la que no dejó el now() de su transacción, y no la renovación de una toma", () => {
    const b = builder();
    const verdict = judgeTurns({
      jobs: [
        b.job(11, 110, snap(11, 12), { jobId: "p1", userId: "P", status: "queued" }),
        b.job(12, 200, snap(12, 13), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 200,
        }),
        // The renewal of the take: it is still in progress with the same take time. It is not a
        // take.
        b.job(13, 250, snap(13, 14), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 200,
        }),
        b.job(14, 300, snap(14, 15), {
          jobId: "p1",
          userId: "P",
          status: "queued",
          claimedAt: 200,
        }),
        // A take whose transaction started in the same microsecond as the first: `claim` leaves the
        // take time 1 µs after the previous one, not that of its `now()`.
        b.job(20, 200, snap(20, 21), {
          jobId: "p1",
          userId: "P",
          status: "running",
          claimedAt: 201,
        }),
      ],
      slots: [],
      signals: [],
    });
    expect(verdict.claims).toBe(2);
  });
});

describe("el vigilante de la cola de una conexión", () => {
  /**
   * W waits on a connection of cap 1 from millisecond 5; H's slot is released and someone receives
   * it.
   */
  function history(receiver: SlotVersion[], cap = 1): WatchHistory {
    const b = builder();
    return {
      jobs: [],
      signals: [],
      slots: [
        b.slot(30, 500, snap(30, 31), {
          op: "I",
          slotId: "w",
          userId: "W",
          state: "waiting",
          createdAt: 5000,
          cap,
        }),
        b.slot(31, 501, snap(31, 32), {
          op: "I",
          slotId: "h",
          userId: "H",
          state: "running",
          createdAt: 501,
          cap,
        }),
        b.slot(32, 600, snap(32, 33), {
          op: "D",
          slotId: "h",
          userId: "H",
          state: "running",
          createdAt: 501,
          cap,
        }),
        ...receiver,
      ],
    };
  }

  it("marca el lugar que recibe quien llega sin esperar, delante de quien esperaba con los mismos lugares", () => {
    const b = builder();
    const verdict = judgeSeats(
      history([
        b.slot(40, 700, snap(40, 41), {
          op: "I",
          slotId: "r",
          userId: "R",
          state: "running",
          createdAt: 700,
          cap: 1,
        }),
      ]),
    );
    expect(verdict.withWaiting).toBe(1);
    expect(verdict.skips).toEqual([
      { slotId: "r", connectionId: "c", userId: "R", ahead: 1, free: 1 },
    ]);
  });

  it("con un reloj que retrocede, la entrega no se juzga y queda anotada: ni verde ni un salto", () => {
    // The delivery to R (number 40) and, with a clock earlier than its `now()`, a row of a later
    // transaction (number 45): it would be its G snapshot.
    const b = builder();
    const verdict = judgeSeats(
      history([
        b.slot(45, 698, snap(44, 46), {
          op: "I",
          slotId: "x",
          userId: "X",
          state: "waiting",
          createdAt: 698,
          cap: 1,
        }),
        b.slot(40, 700, snap(40, 41), {
          op: "I",
          slotId: "r",
          userId: "R",
          state: "running",
          createdAt: 700,
          cap: 1,
        }),
      ]),
    );
    expect(verdict.clockBack).toHaveLength(1);
    expect(verdict.clockBack[0]?.judged).toMatch(/^seq \d+, xid 40, /);
    expect(verdict.skips).toEqual([]);
  });

  it("cuenta el lugar entregado por quien no leyó la señal, y no cuenta los que sí la leyeron", () => {
    const b = builder();
    const verdict = judgeSeats(
      history([
        b.slot(40, 700, snap(40, 41), {
          op: "I",
          slotId: "r",
          userId: "R",
          state: "running",
          createdAt: 700,
          cap: 1,
          seen: null,
        }),
      ]),
    );
    expect(verdict.given).toBe(2);
    expect(verdict.unversioned).toBe(1);
  });

  it("no compara dos llegadas del mismo milisegundo: el reparto lee la llegada en milisegundos", () => {
    const b = builder();
    // W arrived at microsecond 500 and R at 900 of the same millisecond; both were waiting.
    const at = (micros: number) => 100_000 + micros;
    const waiting = (xid: number, slotId: string, userId: string, created: number) =>
      b.slot(xid, created, snap(xid, xid + 1), {
        op: "I",
        slotId,
        userId,
        state: "waiting",
        createdAt: created,
        cap: 1,
      });
    const verdict = (rCreated: number) =>
      judgeSeats({
        jobs: [],
        signals: [],
        slots: [
          waiting(30, "w", "W", at(500)),
          waiting(31, "r", "R", rCreated),
          b.slot(40, at(5000), snap(40, 41), {
            op: "U",
            slotId: "r",
            userId: "R",
            state: "running",
            createdAt: rCreated,
            cap: 1,
          }),
        ],
      });
    expect(verdict(at(900)).withWaiting).toBe(1);
    expect(verdict(at(900)).skips).toEqual([]);
    // One millisecond later, W went ahead: it is a skip.
    expect(verdict(at(1500)).skips).toEqual([
      { slotId: "r", connectionId: "c", userId: "R", ahead: 1, free: 1 },
    ]);
  });

  it("no marca si había lugar para los dos", () => {
    const b = builder();
    const verdict = judgeSeats(
      history(
        [
          b.slot(40, 700, snap(40, 41), {
            op: "I",
            slotId: "r",
            userId: "R",
            state: "running",
            createdAt: 700,
            cap: 2,
          }),
        ],
        2,
      ),
    );
    expect(verdict.withWaiting).toBe(1);
    expect(verdict.skips).toEqual([]);
  });

  it("no marca a quien esperaba desde antes", () => {
    const b = builder();
    const verdict = judgeSeats(
      history([
        b.slot(29, 400, snap(29, 30), {
          op: "I",
          slotId: "r",
          userId: "R",
          state: "waiting",
          createdAt: 400,
          cap: 1,
        }),
        b.slot(40, 700, snap(40, 41), {
          op: "U",
          slotId: "r",
          userId: "R",
          state: "running",
          createdAt: 400,
          cap: 1,
        }),
      ]),
    );
    expect(verdict.withWaiting).toBe(1);
    expect(verdict.skips).toEqual([]);
  });

  it("cuenta la entrega por menos lugares a quien llegó después, y no la cuenta si los dos tenían los mismos", () => {
    const b = builder();
    // Cap 2: W (or X) runs one; W waits for another from millisecond 4 and R, without any, from 5; H's
    // is released and R receives it.
    const verdict = (runner: string) =>
      judgeSeats({
        jobs: [],
        signals: [],
        slots: [
          b.slot(28, 3000, snap(28, 29), {
            op: "I",
            slotId: "w1",
            userId: runner,
            state: "running",
            createdAt: 3000,
            cap: 2,
          }),
          b.slot(29, 3500, snap(29, 30), {
            op: "I",
            slotId: "h",
            userId: "H",
            state: "running",
            createdAt: 3500,
            cap: 2,
          }),
          b.slot(30, 4000, snap(30, 31), {
            op: "I",
            slotId: "w2",
            userId: "W",
            state: "waiting",
            createdAt: 4000,
            cap: 2,
          }),
          b.slot(31, 5000, snap(31, 32), {
            op: "I",
            slotId: "r",
            userId: "R",
            state: "waiting",
            createdAt: 5000,
            cap: 2,
          }),
          b.slot(32, 6000, snap(32, 33), {
            op: "D",
            slotId: "h",
            userId: "H",
            state: "running",
            createdAt: 3500,
            cap: 2,
          }),
          b.slot(40, 7000, snap(40, 41), {
            op: "U",
            slotId: "r",
            userId: "R",
            state: "running",
            createdAt: 5000,
            cap: 2,
          }),
        ],
      });
    expect(verdict("W").withWaiting).toBe(1);
    expect(verdict("W").byFewer).toBe(1);
    expect(verdict("W").skips).toEqual([]);
    // If the one running is X's, W and R had zero: R passed ahead of whoever waited from before.
    expect(verdict("X").byFewer).toBe(0);
    expect(verdict("X").skips).toEqual([
      { slotId: "r", connectionId: "c", userId: "R", ahead: 1, free: 1 },
    ]);
  });

  it("no cuenta a quien llegó a la cola a la vez: quien repartió pudo no verlo todavía", () => {
    const b = builder();
    const verdict = judgeSeats({
      jobs: [],
      signals: [],
      slots: [
        b.slot(31, 501, snap(31, 32), {
          op: "I",
          slotId: "h",
          userId: "H",
          state: "running",
          createdAt: 501,
          cap: 1,
        }),
        b.slot(32, 600, snap(32, 33), {
          op: "D",
          slotId: "h",
          userId: "H",
          state: "running",
          createdAt: 501,
          cap: 1,
        }),
        // W arrives at the queue just before: the last snapshot before the delivery is theirs, and
        // their own was not yet committed in it.
        b.slot(39, 698, snap(39, 40), {
          op: "I",
          slotId: "w",
          userId: "W",
          state: "waiting",
          createdAt: 698,
          cap: 1,
        }),
        b.slot(40, 700, snap(41, 41), {
          op: "I",
          slotId: "r",
          userId: "R",
          state: "running",
          createdAt: 700,
          cap: 1,
        }),
      ],
    });
    expect(verdict.withWaiting).toBe(0);
    expect(verdict.skips).toEqual([]);
  });
});
