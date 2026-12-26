import type { Prisma } from '@prisma/client'

export interface FotoBodega {
  version: 1
  corte: string
  salidas: number
  entradas: number
  ajustes: number
  /** Evidencia documental aplicada al tomar la foto (no se deduce por reloj). */
  correccionesCarga?: string[]
  incierta?: true
  cargaIncierta?: true
  /** Jornada anterior cuya producción no se puede ordenar con el conteo. */
  produccionInciertaDesde?: string
  /** Registro real de la foto; corte puede ser el fin convencional de un día pasado. */
  capturadaEn?: string
}

export function esperadoEnBodega(inicial: number, producido: number, foto: FotoBodega): number {
  return inicial + producido + foto.ajustes - foto.salidas + foto.entradas
}

export function interpretarFotoBodega(valor: Prisma.JsonValue | null): FotoBodega | null {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null
  const f = valor as Record<string, unknown>
  if (f.version !== 1 || typeof f.corte !== 'string' || !Number.isFinite(Date.parse(f.corte))) return null
  if (typeof f.salidas !== 'number' || !Number.isSafeInteger(f.salidas) || f.salidas < 0 ||
      typeof f.entradas !== 'number' || !Number.isSafeInteger(f.entradas) || f.entradas < 0 ||
      typeof f.ajustes !== 'number' || !Number.isSafeInteger(f.ajustes)) return null
  if(f.capturadaEn!==undefined&&(typeof f.capturadaEn!=='string'||!Number.isFinite(Date.parse(f.capturadaEn))))return null
  if(f.produccionInciertaDesde!==undefined&&(typeof f.produccionInciertaDesde!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(f.produccionInciertaDesde)))return null
  const ids = f.correccionesCarga
  if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id=>typeof id==='string' && id.length>0))) return null
  return { version: 1, corte: f.corte, salidas: f.salidas, entradas: f.entradas, ajustes: f.ajustes,
    ...(ids !== undefined ? { correccionesCarga:[...new Set(ids as string[])].sort() } : {}),
    ...(typeof f.capturadaEn==='string'?{capturadaEn:f.capturadaEn}:{}),
    ...(typeof f.produccionInciertaDesde==='string'?{produccionInciertaDesde:f.produccionInciertaDesde}:{}),
    ...(f.cargaIncierta===true?{cargaIncierta:true as const}:{}),
    ...(f.incierta === true || f.cargaIncierta===true || typeof f.produccionInciertaDesde==='string' ? { incierta: true as const } : {}) }
}

/** Comprueba que el stock físico que la persona vio sigue vigente. El reloj
 * no forma parte de la huella: abrir la pantalla un minuto antes no es conflicto. */
export function huellaBodega(inicial: number, foto: FotoBodega): string {
  return JSON.stringify([foto.version, inicial, foto.salidas, foto.entradas, foto.ajustes, foto.incierta ?? false, ...(foto.correccionesCarga?.length ? [foto.correccionesCarga] : []), ...(foto.produccionInciertaDesde ? [foto.produccionInciertaDesde,!!foto.cargaIncierta] : [])])
}

/** Cambios de evidencia desde una foto, incluso los confirmados con hora anterior.
 * Normaliza una corrección negativa como movimiento neto en el sentido opuesto. */
export function deltaDesdeFoto(foto: FotoBodega, actual: { salidas: number; entradas: number }, correccionesPreexistentes = 0): { salidas: number; entradas: number } {
  // Una corrección documental hecha después de contar no mueve mercancía.
  // Si corrige una carga anterior al conteo, la cantidad física ya estaba contada.
  const salidas = actual.salidas - foto.salidas - correccionesPreexistentes
  const entradas = actual.entradas - foto.entradas
  return { salidas: Math.max(0, salidas) + Math.max(0, -entradas), entradas: Math.max(0, entradas) + Math.max(0, -salidas) }
}

export type ClaveBodega = 'agua' | 'hielo' | 'botellon'
export type HuellaBodega = Record<ClaveBodega, string>
export interface VistaBodega {
  esperadoPrevio: Record<ClaveBodega, number>
  huella: HuellaBodega
  movimientos: Record<ClaveBodega, FotoBodega>
  custodia?: Record<ClaveBodega, { enRuta: number | null; cargadasSinSalir: number | null }>
}


/** Un cliente anterior solo conocía la advertencia de carga. */
export function hayCargaSinVerificar(foto:FotoBodega|undefined):boolean {
  return !!foto?.incierta && (!!foto.cargaIncierta || !foto.produccionInciertaDesde)
}
export function fechaProduccionSinVerificar(fotos:readonly (FotoBodega|undefined)[]):string|undefined {
  return fotos.flatMap(f=>f?.produccionInciertaDesde?[f.produccionInciertaDesde]:[]).sort()[0]
}
export function mensajeProduccionSinVerificar(fecha:string):string {
  return `Hay producción del ${fecha} registrada tarde. Revisa el último registro de ese día y confirma el conteo del día con administración.`
}
export function esConflictoBodega(code:string|undefined):boolean {
  return code==='BODEGA_CAMBIO_CONCURRENTE'||code==='BODEGA_SIN_EVIDENCIA'||code==='BODEGA_PRODUCCION_INCIERTA'
}
