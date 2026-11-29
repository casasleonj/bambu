export function destinoArrastre(orden: readonly string[], inicio: string | null, contexto: string, origen: string, destino: string | null): number | null {
  if (inicio === null || inicio !== contexto || destino === null || origen === destino || !orden.includes(origen)) return null
  const indice = orden.indexOf(destino)
  return indice < 0 ? null : indice + 1
}
