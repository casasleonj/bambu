import { describe, expect, it } from "vitest";
import { motivoResumenCero } from "../resumen-cero";

const cero = { importe: 0, pagado: 0, fiado: 0 };
const conDinero = { importe: 45000, pagado: 20000, fiado: 5000 };
const filtros = (estadoEntrega: string[], registro = "activos" as "activos" | "anulados" | "todos") => ({
  estadoEntrega,
  registro,
});

describe("#1034 · por qué el resumen muestra $ 0", () => {
  it("con filtro Anulado o Cancelado explica que no se cobraron", () => {
    const m = motivoResumenCero(cero, filtros(["ANULADO", "CANCELADO"]));
    expect(m).toContain("no se cobraron");
    expect(m).toContain("El $ 0 es correcto");
  });

  it("con registro «anulados» también explica, aunque no haya estado marcado", () => {
    const m = motivoResumenCero(cero, filtros([], "anulados"));
    expect(m).toContain("anulados o cancelados");
  });

  it("un cero sin filtro de anulados no inventa la causa: dice que no hay dinero en el rango", () => {
    const m = motivoResumenCero(cero, filtros([]));
    expect(m).toContain("No hay pedidos con dinero");
    expect(m).not.toContain("anulados o cancelados");
  });

  it("si hay dinero no aparece explicación: no molesta con un cartel inútil", () => {
    expect(motivoResumenCero(conDinero, filtros(["ANULADO"]))).toBeNull();
  });

  it("un filtro mixto (anulado + entregado) no se declara todo cero por anulación", () => {
    const m = motivoResumenCero(cero, filtros(["ANULADO", "ENTREGADO"]));
    expect(m).toContain("No hay pedidos con dinero");
  });

  it("sin resumen no hay nada que explicar", () => {
    expect(motivoResumenCero(null, filtros(["ANULADO"]))).toBeNull();
    expect(motivoResumenCero(undefined, filtros(["ANULADO"]))).toBeNull();
  });
});
