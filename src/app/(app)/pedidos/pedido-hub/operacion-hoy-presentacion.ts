// #853 Fase 2: texto y filas de «Operación de hoy». Solo presentación: no recalcula nada.
// La regla del PO es que NUNCA se muestre un origen en cero («0 de pedidos anteriores»).
import type {
  BalanceOperativoHoy,
  CantidadesBalance,
  GrupoBalance,
  ProductoBalance,
} from "@/lib/pedidos-balance-operativo-hoy";
import { GRUPOS_BALANCE } from "@/lib/pedidos-balance-operativo-hoy";

/** Une solo las partes con cantidad mayor que cero: «568 de pedidos de hoy · 10 de pedidos anteriores». */
export function lineaOrigen(partes: ReadonlyArray<readonly [number, string]>): string {
  return partes
    .filter(([n]) => n > 0)
    .map(([n, texto]) => `${n} ${texto}`)
    .join(" · ");
}

export const ETIQUETA_GRUPO: Record<GrupoBalance, { corta: string; larga: string; entregadas: string }> = {
  pedidosHoy: { corta: "Hoy", larga: "Pedidos de hoy", entregadas: "de pedidos de hoy" },
  pendientesAnteriores: {
    corta: "Pendientes ant.",
    larga: "Pendientes de días anteriores",
    entregadas: "de pendientes anteriores",
  },
  parcialesAnteriores: {
    corta: "Parciales ant.",
    larga: "Parciales de días anteriores",
    entregadas: "de parciales anteriores",
  },
};

const plural = (n: number, uno: string, varios: string) => (n === 1 ? uno : varios);

export const textoEntregadas = (n: number) => `${n} ${plural(n, "entregada", "entregadas")}`;
export const textoPedidos = (n: number) => `${n} ${plural(n, "pedido", "pedidos")}`;

export interface FilaProductoHoy {
  producto: string;
  /** Lo pedido para hoy, ANTES de cancelaciones o reducciones. Es la base de la resta. */
  demanda: number;
  /** Variación neta de la demanda del día: negativo = se canceló o redujo, positivo = se añadió. */
  ajustes: number;
  /** Solo las unidades ya entregadas (de hoy y de días anteriores). */
  entregadas: number;
  /** Demanda − ajustes negativos + ajustes positivos − entregadas. Se comprueba a mano. */
  faltan: number;
  /** «Cancelado o reducido» o «Añadido»; vacío si no hubo ajustes. */
  ajusteEtiqueta: string;
  /** Solo orígenes con entregas; «Aún sin entregas hoy» si no hay ninguna. */
  origen: string;
  hayAjustes: boolean;
  /** Grupos con algo que mostrar en el detalle (nunca una fila toda en ceros). */
  grupos: Array<{ grupo: GrupoBalance; cantidades: CantidadesBalance }>;
  total: CantidadesBalance;
}

const sinActividad = (c: CantidadesBalance) =>
  c.porGestionar === 0 && c.ajustes === 0 && c.entregadasHoy === 0 && c.faltan === 0;

/**
 * #1034: la fila se presenta como una resta vertical legible.
 *
 * Antes se pintaba «de N por gestionar · M cancelados o reducidos», donde N ya tenía
 * descontado M: el usuario restaba dos veces y el resultado no cuadraba con «faltan».
 * Ahora se exponen los tres sumandos por separado, cada uno con su signo, de modo que
 * `demanda − ajustes negativos + ajustes positivos − entregadas = faltan` se sigue a mano.
 */
export function filaProductoHoy(p: ProductoBalance): FilaProductoHoy {
  const t = p.total;
  const origen = lineaOrigen(GRUPOS_BALANCE.map((g) => [p.grupos[g].entregadasHoy, ETIQUETA_GRUPO[g].entregadas] as const));
  return {
    producto: p.producto,
    demanda: t.porGestionar,
    ajustes: t.ajustes,
    entregadas: t.entregadasHoy,
    faltan: t.faltan,
    ajusteEtiqueta: t.ajustes < 0 ? "Cancelado o reducido" : t.ajustes > 0 ? "Añadido" : "",
    origen: origen || "Aún sin entregas hoy",
    hayAjustes: GRUPOS_BALANCE.some((g) => p.grupos[g].ajustes !== 0),
    grupos: GRUPOS_BALANCE.filter((g) => !sinActividad(p.grupos[g])).map((g) => ({
      grupo: g,
      cantidades: p.grupos[g],
    })),
    total: t,
  };
}

/** Pedidos que el balance no pudo ubicar con evidencia suficiente. */
export const pedidosPorConciliar = (b: BalanceOperativoHoy): number =>
  b.porConciliar.pedidosSinDesglose + b.porConciliar.pedidosInconsistentes + b.porConciliar.edicionesSinCantidades;

// ───────── #853 Fase 3: dinero de lo entregado hoy ─────────
import type { EconomiaHoyResultado } from "@/lib/pedidos-economia-operativa-hoy.repository";

export type MoneyFmt = (n: number) => string;

export interface VistaEconomiaHoy {
  entregadoHoy: number;
  pagadoDeEso: number;
  /** null → se muestra «Por conciliar» (hay entregas sin reparto verificable). */
  porCobrarDeEso: number | null;
  /** Texto del aviso de conciliación, o null si no hay nada por conciliar. */
  aviso: string | null;
  sinEntregas: boolean;
  cobros: { neto: number; porConciliar: boolean };
}

/** Qué se muestra, sin tocar cifras: lo no afirmable se declara, no se inventa. */
export function vistaEconomiaHoy(e: EconomiaHoyResultado, money: MoneyFmt): VistaEconomiaHoy {
  const hayConciliar = e.porConciliar.pedidos > 0;
  const partes: string[] = [];
  if (hayConciliar) {
    partes.push(
      `Subtotales identificados: pagado ${money(e.pagadoDeEso)} y por cobrar ${money(e.porCobrarDeEso)}.`,
      `${textoPedidos(e.porConciliar.pedidos)} (${money(e.porConciliar.valor)} entregados) no se pueden repartir entre pagado y por cobrar por falta de registro de cobro, de desglose por día o de precio verificable.`,
    );
  }
  if (e.unidadesSinPrecio > 0) {
    partes.push(`${e.unidadesSinPrecio} ${e.unidadesSinPrecio === 1 ? "unidad" : "unidades"} sin precio verificable no están en «Entregado hoy».`);
  }
  if (partes.length) partes.push("No se inventa un total.");
  return {
    entregadoHoy: e.entregadoHoy,
    pagadoDeEso: e.pagadoDeEso,
    porCobrarDeEso: hayConciliar ? null : e.porCobrarDeEso,
    aviso: partes.length ? `⚠ ${partes.join(" ")}` : null,
    sinEntregas: e.entregadoHoy === 0 && !hayConciliar && e.unidadesSinPrecio === 0,
    cobros: e.cobrosHoy,
  };
}
