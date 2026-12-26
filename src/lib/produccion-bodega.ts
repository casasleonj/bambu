import { seleccionarFuenteCarga, leerConciliacionesCarga, proyectarCarga } from './conciliacion-carga'
// #630: bodega y ventas son magnitudes distintas. El conteo físico solo
// compara existencias en fábrica; lo cargado ya salió aunque no esté vendido.
import type { Prisma } from '@prisma/client'
import { movimientoFabrica, PRODUCTOS_INVENTARIO, type ProductoInventario } from './salidas-fabrica'
import { ajustesInventarioEntre } from './ajustes-inventario'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { horaDelConteo } from './inventario-calculado'

import type { FotoBodega, ClaveBodega, VistaBodega } from './foto-bodega'
export * from './foto-bodega'

type Db = Parameters<typeof movimientoFabrica>[0] & Parameters<typeof ajustesInventarioEntre>[0]

export async function leerFotoBodega(db: Db, inicio: Date, ahora = new Date(), inicialIncierto: readonly ProductoInventario[] = [], incertidumbreProduccion:Partial<Record<ProductoInventario,string>> = {}) {
  const corte = horaDelConteo(ahora, inicio)
  const rango = { desde: inicio, hasta: new Date(+corte + 1) }
  const [mov, ajustes] = await Promise.all([movimientoFabrica(db, rango), ajustesInventarioEntre(db, rango)])
  const porProducto = (producto: ProductoInventario): FotoBodega => ({
    version: 1, corte: corte.toISOString(), capturadaEn:ahora.toISOString(), salidas: mov.salidas[producto], entradas: mov.entradas[producto], ajustes: ajustes[producto], correccionesCarga:(mov.correccionesCarga ?? []).filter(c=>c.producto===producto).map(c=>c.id).sort(), ...(mov.inciertos?.includes(producto) || inicialIncierto.includes(producto) ? { incierta: true as const,cargaIncierta:true as const } : {}),
    ...(incertidumbreProduccion[producto] ? {incierta:true as const,produccionInciertaDesde:incertidumbreProduccion[producto]} : {}),
  })
  return { corte, porProducto }
}

/** Custodia de HOY, no reconstrucción histórica. Una misión sin evidencia
 * suficiente hace desconocido el total del producto, jamás cero o estimado. */
export async function leerCustodiaBodega(db: Prisma.TransactionClient): Promise<NonNullable<VistaBodega['custodia']>> {
  type C = NonNullable<VistaBodega['custodia']>[ClaveBodega]
  const res: Record<ProductoInventario, C> = { PACA_AGUA: { enRuta: 0, cargadasSinSalir: 0 }, PACA_HIELO: { enRuta: 0, cargadasSinSalir: 0 }, BOTELLON: { enRuta: 0, cargadasSinSalir: 0 } }
  const misiones = await db.embarque.findMany({ where: { estado: { in: ['ABIERTO','EN_RUTA'] } }, select: seleccionarFuenteCarga })
  const conciliaciones = await leerConciliacionesCarga(db, misiones.map(e=>e.id))
  for (const e of misiones) {
    const d = await calcularDisponibilidadFisicaPrisma(db, e.id).catch(() => null)
    const campo = e.estado === 'EN_RUTA' ? 'enRuta' : 'cargadasSinSalir'
    for (const p of PRODUCTOS_INVENTARIO) {
      const carga = proyectarCarga(e, p, conciliaciones)
      // Si no hay coincidencia entre carga y espejo no afirmamos custodia.
      const n = d?.custodia[p]
      const previo = res[p][campo]
      res[p][campo] = previo === null || n === undefined || n < 0 || carga.invalida || carga.discrepancia || (!e.cargas.length && carga.historial !== carga.espejo) ? null : previo + n
    }
  }
  return { agua: res.PACA_AGUA, hielo: res.PACA_HIELO, botellon: res.BOTELLON }
}

/** El mismo rechazo para alta y recuento. Nunca enviar «carga» si solo
 * falta verificar producción registrada tarde. */
export function exigirFotoBodegaCierta(fotos:readonly FotoBodega[]):void {
  const fecha=fotos.flatMap(f=>f.produccionInciertaDesde?[f.produccionInciertaDesde]:[]).sort()[0]
  if(fecha)throw new Error('BODEGA_PRODUCCION_INCIERTA:'+fecha)
  if(fotos.some(f=>f.incierta))throw new Error('BODEGA_SIN_EVIDENCIA')
}
