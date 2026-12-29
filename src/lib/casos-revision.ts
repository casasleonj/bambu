import { PRODUCT_LABELS } from '@/shared/domain/value-objects'

/**
 * #444 (épica #447): casos que el cierre deja para revisar. Decisión del dueño (21 dic):
 * el cierre no se frena, pero lo que no cuadra queda en una lista por repartidor hasta que
 * alguien lo marca revisado o lo descuenta. Lógica pura: sin base de datos ni reloj.
 */

/** Tipos de caso que aparecen en la lista. FIADO_NO_COBRADO tiene su propio flujo (#865). */
export const TIPOS_CASO_REVISION = ['DISCREPANCIA_INVENTARIO', 'FALTANTE_CAJA'] as const
export type TipoCasoRevision = (typeof TIPOS_CASO_REVISION)[number]

export type EtiquetaCaso = 'SOBRANTE' | 'FALTANTE_INVENTARIO' | 'FALTANTE_CAJA' | 'INVENTARIO_POR_VERIFICAR'

export const ETIQUETA_CASO_LABEL: Record<EtiquetaCaso, string> = {
  SOBRANTE: 'Sobrante',
  FALTANTE_INVENTARIO: 'Faltante de inventario',
  FALTANTE_CAJA: 'Faltante de caja',
  INVENTARIO_POR_VERIFICAR: 'Inventario por verificar',
}

/** Texto que escribe el cierre para un sobrante (crear-descuento-discrepancia.service, #444). */
const MARCA_SOBRANTE = 'Sobrante sin explicar'

export function clasificarCaso(c: { tipo: string; descripcion: string; montoEstimado: number | null; diferenciaNoVerificada?: boolean }): {
  etiqueta: EtiquetaCaso
  puedeDescontar: boolean
} {
  const monto = c.montoEstimado ?? 0
  if (c.tipo === 'FALTANTE_CAJA') return { etiqueta: 'FALTANTE_CAJA', puedeDescontar: monto > 0 }
  if (c.tipo==='DISCREPANCIA_INVENTARIO' && c.diferenciaNoVerificada && monto<=0) return { etiqueta:'INVENTARIO_POR_VERIFICAR', puedeDescontar:false }
  // #1029 HU-03-B: el inventario de un cierre que dio de más («Inventario de agua del …: sobran 3») también es sobrante.
  const soloSobrante = monto <= 0 && (c.descripcion.includes(MARCA_SOBRANTE) || /^Inventario de [^:]+: sobran \d+/.test(c.descripcion))
  return { etiqueta: soloSobrante ? 'SOBRANTE' : 'FALTANTE_INVENTARIO', puedeDescontar: monto > 0 }
}

/** Cuántos casos tuvo cada repartidor en la ventana dada, ordenado de más a menos. */
export function resumenPorRepartidor(
  casos: Array<{ trabajadorId: string | null; trabajadorNombre: string | null; etiqueta: EtiquetaCaso }>,
): Array<{ trabajadorId: string; nombre: string; total: number; sobrantes: number; faltantes: number; porVerificar?:number }> {
  const porId = new Map<string, { trabajadorId: string; nombre: string; total: number; sobrantes: number; faltantes: number; porVerificar?:number }>()
  for (const c of casos) {
    if (!c.trabajadorId) continue
    const r: NonNullable<ReturnType<typeof porId.get>> = porId.get(c.trabajadorId) ?? { trabajadorId: c.trabajadorId, nombre: c.trabajadorNombre ?? 'Sin nombre', total: 0, sobrantes: 0, faltantes: 0 }
    r.total += 1
    if (c.etiqueta === 'SOBRANTE') r.sobrantes += 1
    else if(c.etiqueta==='INVENTARIO_POR_VERIFICAR')r.porVerificar=(r.porVerificar??0)+1
    else r.faltantes += 1
    porId.set(c.trabajadorId, r)
  }
  return [...porId.values()].sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'))
}

/** Nota que deja quien marca revisado un caso, añadida a su descripción. */
export function descripcionConRevision(descripcion: string, nota: string | undefined, revisadoPor: string): string {
  const limpia = nota?.trim()
  return `${descripcion}. Revisado por ${revisadoPor}${limpia ? `: «${limpia}»` : ''}`
}

/** Texto legible del caso: los códigos de producto pasan a su nombre («PACA_AGUA» → «Paca Agua»). */
export function textoCaso(descripcion: string): string {
  let t = descripcion.replace(/^Discrepancia conciliacion: /, 'Faltante: ')
  for (const [codigo, label] of Object.entries(PRODUCT_LABELS)) t = t.replaceAll(codigo, label)
  return t
}
