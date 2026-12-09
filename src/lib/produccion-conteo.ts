// #630 F4A · reglas puras del conteo de producción compartidas por el alta (POST) y la corrección (PUT).

/**
 * Diferencia del cuadre físico de un producto: esperado − físico − pérdidas.
 * Sin conteo físico («sin dato», null/undefined) NO hay diferencia calculable: devuelve 0 y quien lea el registro
 * distingue «sin dato» por `stockFinFisico === null`, nunca por un 0.
 */
export function diferenciaFisica(
  stockFinEsperado: number,
  stockFinFisico: number | null | undefined,
  perdidas: number,
): number {
  if (stockFinFisico === null || stockFinFisico === undefined) return 0
  return stockFinEsperado - stockFinFisico - perdidas
}
