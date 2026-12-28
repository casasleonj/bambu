'use client'

import { useEffect, useState } from 'react'
import { offlineDb, type FailedItem } from '@/lib/db/offline'
import { SYNC_ITEM_DONE_EVENT } from '@/lib/db/sync'
import type { CuadrePedido, GastoItem, ProductoRetorno, VentaLibre, Pedido } from './types'

export interface BorradorCierre {
  version: 1
  numero: number
  pedidoNumeros: Record<string, number>
  evidenciaPedidos: Record<string, string>
  cuadres: Record<string, CuadrePedido>
  ventasLibres: VentaLibre[]
  retornos: Record<string, ProductoRetorno>
  gastos: GastoItem[]
  dineroEntregado: number
  efectivoAnotado: boolean
  justificacion: string
  justificacionFaltante: string
  obsGeneral: string
}

export function cierresRevisables(items: FailedItem[], actorId?: string, embarqueId?: string) {
  if (!actorId) return []
  return items.filter(item => item.ownerId === actorId && item.localEndpoint === 'cerrar-embarque'
    && !!item.errorCode
    && /^\/api\/embarques\/[^/]+\/cerrar$/.test(item.url)
    && (!embarqueId || item.url === `/api/embarques/${embarqueId}/cerrar`))
    .sort((a,b) => new Date(b.failedAt).getTime() - new Date(a.failedAt).getTime())
}

export function leerBorradorCierre(item: FailedItem): BorradorCierre | null {
  const d = item.localDraft as Partial<BorradorCierre> | undefined
  if (!d || d.version !== 1 || !d.cuadres || !d.pedidoNumeros || !d.retornos || !Array.isArray(d.ventasLibres) || !Array.isArray(d.gastos)
    || typeof d.dineroEntregado !== 'number' || typeof d.efectivoAnotado !== 'boolean') return null
  return d as BorradorCierre
}

/** No restaurar una segunda entrega/cobro si la evidencia original cambió,
 * incluso si el total pagado no cambia (p. ej. método o confirmación). */
export function evidenciaPedidoCierre(p: Pedido): string | null {
  if (!Array.isArray(p.pagos)) return null
  return JSON.stringify([
    p.clienteId,p.negocioId,p.estado,p.estadoEntrega,p.estadoPago,p.total,p.totalPagado,p.saldo,
    [p.cPacaAguaPed,p.cPacaHieloPed,p.cBotellonFabPed,p.cBotellonDomPed,p.cBolsaAguaPed,p.cBolsaHieloPed],
    [p.cPacaAguaEnt,p.cPacaHieloEnt,p.cBotellonFabEnt,p.cBotellonDomEnt,p.cBolsaAguaEnt,p.cBolsaHieloEnt],
    [p.precioPacaAgua,p.precioPacaHielo,p.precioBotellonFab,p.precioBotellonDom,p.precioBolsaAgua,p.precioBolsaHielo],
    (p.items??[]).map(i=>JSON.stringify([i.producto,i.cantPedido,i.cantEntrega,i.cantRegaloPedido,i.cantRegaloEntrega,Number(i.precio),Number(i.subtotal)])).sort(),
    p.pagos.map(pg=>JSON.stringify([pg.id,pg.metodo,Number(pg.monto),pg.confirmacion])).sort(),
  ])
}

export function cuadresRestaurables(original: BorradorCierre, actuales: Record<string, CuadrePedido>, pedidos: Pedido[], errorCode: string | undefined) {
  return (errorCode === 'PREVIEW_CIERRE_OBSOLETO' || errorCode === 'BONO_NO_ADMITIDO_CIERRE') && !!original.evidenciaPedidos && Object.keys(original.cuadres).length === Object.keys(actuales).length
    && Object.keys(original.cuadres).every(id => {
      const pedido=pedidos.find(p=>p.id===id)
      return id in actuales && !!original.evidenciaPedidos[id] && !!pedido && evidenciaPedidoCierre(pedido)===original.evidenciaPedidos[id]
    })
}

export async function guardarCierreObsoleto(item: Omit<FailedItem,'id'>, reemplazarId?:number) {
  await offlineDb.transaction('rw',offlineDb.failedItems,async()=>{
    const existentes=await offlineDb.failedItems.where('offlineId').equals(item.offlineId).toArray()
    if (!existentes.some(x=>x.ownerId===item.ownerId && x.url===item.url && x.body===item.body && x.errorCode===item.errorCode)) {
      await offlineDb.failedItems.add(item)
    }
    if (reemplazarId!==undefined) {
      const anterior=await offlineDb.failedItems.get(reemplazarId)
      if (anterior?.ownerId===item.ownerId && anterior?.url===item.url && !!anterior?.errorCode && anterior.localEndpoint==='cerrar-embarque' && anterior?.offlineId!==item.offlineId) await offlineDb.failedItems.delete(reemplazarId)
    }
  })
}

/** Los datos sólo se leen para el actor actual; los históricos sin autor no se atribuyen. */
export function useCierresPorRevisar(actorId?: string, embarqueId?: string) {
  const [items, setItems] = useState<FailedItem[]>([])
  useEffect(() => {
    if (!actorId) return
    let cancelado = false
    const refrescar = () => offlineDb.failedItems.where('localEndpoint').equals('cerrar-embarque').toArray()
      .then(rows => { if (!cancelado) setItems(cierresRevisables(rows, actorId, embarqueId)) })
      .catch(() => {})
    void refrescar()
    window.addEventListener(SYNC_ITEM_DONE_EVENT, refrescar)
    return () => { cancelado = true; window.removeEventListener(SYNC_ITEM_DONE_EVENT, refrescar) }
  }, [actorId, embarqueId])
  return cierresRevisables(items, actorId, embarqueId)
}
