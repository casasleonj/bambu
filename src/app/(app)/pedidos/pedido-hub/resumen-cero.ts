import type { FiltrosConsultaPedidos, ResumenConsultaPedidos } from "@/lib/pedidos-consulta";

/** Estados que, por definición, no generan dinero: nunca se cobraron. */
const SIN_DINERO = ["ANULADO", "CANCELADO"] as const;

/**
 * #1034: el resumen mostraba `$ 0` sin decir por qué.
 *
 * Con el filtro «Entrega: Anulado o Cancelado» el importe es cero y es CORRECTO:
 * `validoFinanciero` excluye esos pedidos a propósito porque no se cobraron. Pero
 * la pantalla no lo decía, así que un `$ 0` parecía un fallo del sistema o un
 * filtro que no encontró nada.
 *
 * Devuelve la frase que explica el cero, o `null` si el cero no necesita
 * explicación (por ejemplo, si hay importe).
 */
export function motivoResumenCero(
  r: Pick<ResumenConsultaPedidos, "importe" | "pagado" | "fiado"> | null | undefined,
  f: Pick<FiltrosConsultaPedidos, "estadoEntrega" | "registro">,
): string | null {
  if (!r) return null;
  const todoCero = r.importe === 0 && r.pagado === 0 && r.fiado === 0;
  if (!todoCero) return null;

  const pideSoloNoCobrados =
    f.registro === "anulados" ||
    (f.estadoEntrega.length > 0 &&
      f.estadoEntrega.every((e) => (SIN_DINERO as readonly string[]).includes(e)));

  if (pideSoloNoCobrados) {
    return "Estos pedidos no suman dinero porque no se cobraron: están anulados o cancelados. El $ 0 es correcto, no es un error.";
  }
  return "No hay pedidos con dinero en este rango de fechas. El $ 0 es correcto, no es un error.";
}
