/**
 * El vigilante de P4 de la prueba de carga (`e2e/carga/vigilante.ts`) no está ciego: con historiales
 * armados a mano marca el salto que debe marcar, y no marca lo que el texto permite (la activa de la
 * señal, quien llegó antes, algo que cambió a la vez). Las transacciones, fotos y horas son inventadas.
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
   * R pidió una y espera sin que nunca se le tomara una. A P ya se le tomó la suya una vez (volvió a la
   * cola sin lugar) y se le vuelve a tomar: por turnos, R iba antes.
   */
  function history(extra: (b: ReturnType<typeof builder>) => Partial<WatchHistory> = () => ({})) {
    const b = builder();
    const jobs: JobVersion[] = [
      b.job(10, 100, snap(10, 11), { jobId: "r1", userId: "R", status: "queued", runAfter: 100 }),
      b.job(11, 110, snap(11, 12), { jobId: "p1", userId: "P", status: "queued", runAfter: 110 }),
      // Primera toma de P: nadie la había tenido, y R tampoco esperaba antes que P.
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
    // La segunda toma de P, con todo lo anterior a la vista.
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
    // Otra transacción, a la vez, tomó una consulta de S: G no la ve, y la foto de la toma sí.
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
    // G es la señal anotada antes de la toma; de P se ve desde su última versión que ve G.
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
    // R tuvo su toma a los 250 y espera; P, a los 200. Por turnos va P. Un refresco de P se tomó a la
    // vez que la toma juzgada (la foto de la toma lo ve, G no): con él, P parecería ir después que R.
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
        // Otra transacción, que empezó antes de que la toma escribiera y no se veía en G, tocó la de R.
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
    // El historial de la carga (corrida 17 de 100, con carga pesada): la toma juzgada (xid 20) tiene una
    // foto con `xmax` 17, menor que su propio número, porque el `xmax` es la última terminada más uno. La
    // otra (xid 18) empezó antes, recibió su número antes que la juzgada al tomar la de R, y la tenía con
    // candado cuando la juzgada pasó por ella (`skip locked`). Escribió su toma después de que la juzgada
    // empezara.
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
    // La otra empezó antes que la juzgada (su `now()` es 395 y el de la juzgada 400), pero recibió su
    // número (22) después que la juzgada (20): su primer candado, el de la de R, es posterior al de la
    // juzgada, que ya había pasado por la de R. La de R estaba libre: la juzgada tenía que tomarla.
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
    // La toma de la de R también se juzga, y para ella la de P sí fue a la vez (número menor): P queda
    // sin juzgar ahí. Es la única.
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
    // Una transacción posterior a la toma (número 25, y su foto ve terminada la 24) quedó con un reloj
    // anterior al `now()` de la toma (400): el reloj retrocedió. Por el reloj sería la foto G de la toma,
    // y vería lo que la toma no pudo ver.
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
        // La renovación de la toma: sigue en curso con la misma hora de la toma. No es una toma.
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
        // Una toma cuya transacción empezó en el mismo microsegundo que la primera: `claim` deja la
        // hora de la toma 1 µs después de la anterior, no la de su `now()`.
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
   * W espera en una conexión de tope 1 desde el milisegundo 5; se suelta el lugar de H y alguien lo
   * recibe.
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
    // La entrega a R (número 40) y, con reloj anterior a su `now()`, una fila de una transacción posterior
    // (número 45): sería su foto G.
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
    // W llegó en el microsegundo 500 y R en el 900 del mismo milisegundo; las dos esperaban.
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
    // Un milisegundo después, W iba delante: es un salto.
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
    // Tope 2: W (o X) corre una; W espera otra desde el milisegundo 4 y R, sin ninguna, desde el 5; se
    // suelta la de H y la recibe R.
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
    // Si la que corre es de X, W y R tenían cero: R pasó delante de quien esperaba desde antes.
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
        // W llega a la cola justo antes: la última foto anterior a la entrega es la suya, y lo suyo
        // todavía no estaba confirmado en ella.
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
