/**
 * De número de serie a texto, y el rectángulo A1 de una lectura (ADR 0128). Los números de serie
 * de los ejemplos salen de la documentación pública del proveedor: el 1 de enero de 1900 a
 * mediodía es 2,5 y el 1 de febrero de 1900 a las 15:00 es 33,625.
 */
import { describe, expect, it } from "vitest";
import { canonicalRange, columnLetters, cornerOf, rectangleOf, textOfSerial } from "./serial-dates";

describe("textOfSerial", () => {
  it("la época es el 30 de diciembre de 1899, y el año 1900 es común", () => {
    expect(textOfSerial(0, "DATE")).toBe("1899-12-30");
    expect(textOfSerial(2, "DATE")).toBe("1900-01-01");
    expect(textOfSerial(60, "DATE")).toBe("1900-02-28");
    expect(textOfSerial(61, "DATE")).toBe("1900-03-01");
    expect(textOfSerial(2.5, "DATE_TIME")).toBe("1900-01-01T12:00:00");
    expect(textOfSerial(33.625, "DATE_TIME")).toBe("1900-02-01T15:00:00");
  });

  it("una fecha de hoy", () => {
    // 2031-03-04 son 47.911 días después de la época.
    expect(textOfSerial(47_911, "DATE")).toBe("2031-03-04");
    expect(textOfSerial(47_911 + 8 / 24 + 15 / 1440 + 30 / 86_400, "DATE_TIME")).toBe(
      "2031-03-04T08:15:30",
    );
  });

  it("DATE_TIME es siempre con hora, también a medianoche", () => {
    expect(textOfSerial(47_911, "DATE_TIME")).toBe("2031-03-04T00:00:00");
  });

  it("DATE con hora no pierde la hora: sale con ella", () => {
    expect(textOfSerial(47_911.5, "DATE")).toBe("2031-03-04T12:00:00");
  });

  it("una hora es HH:mm:ss, sin pasar del día", () => {
    expect(textOfSerial(0.5, "TIME")).toBe("12:00:00");
    expect(textOfSerial(0, "TIME")).toBe("00:00:00");
    expect(textOfSerial(0.75, "TIME")).toBe("18:00:00");
  });

  it("la fracción se redondea al milisegundo y no lleva ceros al final", () => {
    expect(textOfSerial(0.5 + 0.5 / 86_400, "TIME")).toBe("12:00:00.5");
    expect(textOfSerial(0.5 + 0.123 / 86_400, "TIME")).toBe("12:00:00.123");
    // 08:15:30 no es exacto en un número de punto flotante, y sale exacto.
    const eight = 8 / 24 + 15 / 1440 + 30 / 86_400;
    expect(textOfSerial(eight, "TIME")).toBe("08:15:30");
  });

  it("a menos de medio milisegundo de la medianoche pasa, a propósito, al día siguiente", () => {
    expect(textOfSerial(47_911 + 1 - 1e-9, "DATE_TIME")).toBe("2031-03-05T00:00:00");
    expect(textOfSerial(47_911 + 1 - 1e-9, "DATE")).toBe("2031-03-05");
    // Pero un milisegundo entero antes, no.
    expect(textOfSerial(47_911 + 1 - 1 / 86_400_000, "DATE_TIME")).toBe("2031-03-04T23:59:59.999");
    expect(textOfSerial(0.99999, "TIME")).toBe("23:59:59.136");
  });

  it("una duración sale en horas transcurridas, como texto", () => {
    expect(textOfSerial(1.5, "TIME")).toBe("36:00:00");
    expect(textOfSerial(1, "TIME")).toBe("24:00:00");
    expect(textOfSerial(4.25, "TIME")).toBe("102:00:00");
    expect(textOfSerial(-0.5, "TIME")).toBe("-12:00:00");
    expect(textOfSerial(1 + 90.5 / 86_400, "TIME")).toBe("24:01:30.5");
  });

  it("los años 1 y 9999 caben; fuera de ellos no cabe", () => {
    expect(textOfSerial(-693_593, "DATE")).toBe("0001-01-01");
    expect(textOfSerial(2_958_465, "DATE")).toBe("9999-12-31");
    expect(textOfSerial(-693_594, "DATE")).toBeNull();
    expect(textOfSerial(2_958_466, "DATE")).toBeNull();
    expect(textOfSerial(5_000_000, "DATE_TIME")).toBeNull();
  });

  it("lo que no es un número finito no cabe", () => {
    expect(textOfSerial(Number.NaN, "DATE")).toBeNull();
    expect(textOfSerial(Number.POSITIVE_INFINITY, "TIME")).toBeNull();
    expect(textOfSerial(1e300, "DATE")).toBeNull();
  });
});

describe("el rectángulo de una lectura", () => {
  it("las letras de una columna", () => {
    expect(columnLetters(0)).toBe("A");
    expect(columnLetters(25)).toBe("Z");
    expect(columnLetters(26)).toBe("AA");
    expect(columnLetters(701)).toBe("ZZ");
    expect(columnLetters(702)).toBe("AAA");
  });

  it("la esquina del rango: sin rango, la primera celda", () => {
    expect(cornerOf(null)).toEqual({ row: 0, column: 0 });
    expect(cornerOf("A1:D500")).toEqual({ row: 0, column: 0 });
    expect(cornerOf("B2")).toEqual({ row: 1, column: 1 });
    expect(cornerOf("C3:D5")).toEqual({ row: 2, column: 2 });
    expect(cornerOf("A:D")).toEqual({ row: 0, column: 0 });
    expect(cornerOf("C:F")).toEqual({ row: 0, column: 2 });
    expect(cornerOf("3:20")).toEqual({ row: 2, column: 0 });
    expect(cornerOf("AA10:AB11")).toEqual({ row: 9, column: 26 });
  });

  it("un rango escrito al revés se ordena: su esquina es la de las celdas que llegan", () => {
    expect(canonicalRange("D10:A1")).toBe("A1:D10");
    expect(canonicalRange("A10:D1")).toBe("A1:D10");
    expect(canonicalRange("d1:a10")).toBe("A1:D10");
    expect(canonicalRange("20:3")).toBe("3:20");
    expect(canonicalRange("F:C")).toBe("C:F");
    expect(canonicalRange("D5:B")).toBe("B5:D");
    expect(canonicalRange("b2")).toBe("B2");
    expect(canonicalRange("A01:B02")).toBe("A1:B2");
    // El que ya está ordenado no cambia.
    for (const same of ["A1:D500", "A:D", "3:20", "B2", "C5:F", "AA10:AB11"]) {
      expect(canonicalRange(same), same).toBe(same);
    }
    // La esquina de un rango al revés es la de arriba a la izquierda, no su primer lado.
    expect(cornerOf(canonicalRange("D10:B3"))).toEqual({ row: 2, column: 1 });
    expect(cornerOf(canonicalRange("20:3"))).toEqual({ row: 2, column: 0 });
    expect(cornerOf(canonicalRange("F:C"))).toEqual({ row: 0, column: 2 });
  });

  it("un rango que no se puede ubicar no vale: fila cero, o un lado sin fila antes de uno con fila", () => {
    for (const bad of ["A:D5", "D:A5", "A0:B2", "A1:B0", "0:5", "5:0", "A0", "A1:B2:C3", "1:A"]) {
      expect(canonicalRange(bad), bad).toBeNull();
    }
  });

  it("el rectángulo de las filas que llegaron, con la hoja entre comillas", () => {
    expect(rectangleOf("Datos", { row: 0, column: 0 }, 3, 4)).toBe("'Datos'!A1:D3");
    expect(rectangleOf("Hoja de O'Brien", { row: 1, column: 1 }, 3, 2)).toBe(
      "'Hoja de O''Brien'!B2:C4",
    );
    expect(rectangleOf("x", { row: 2, column: 26 }, 1, 1)).toBe("'x'!AA3:AA3");
  });
});
