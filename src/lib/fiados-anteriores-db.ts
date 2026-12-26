import { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { isConsumidorFinalCanonical } from './cliente-canonical'
import { leerFiadosVigentes } from './fiados-vigentes-db'
import { leerExigibles } from './entregas-exigibles-db'
import { resumirFiadosAnteriores, type PedidoVisibleFiados } from './fiados-anteriores-pedido'

/** #932/#1037 canonical batch snapshot for Pedidos and Embarques. */
export async function leerAvisosCobroPendiente(visibles: readonly PedidoVisibleFiados[], client = prisma, incluirCortePropio = false) {
  const clientes = [...new Set(visibles.map(p => p.clienteId))].filter(id => !isConsumidorFinalCanonical(id))
  if (!visibles.length || !clientes.length) return {avisos:resumirFiadosAnteriores([], []), fiadosPropios:new Map<string, number>()}
  return await client.$transaction(async (tx) => {
    // Primero leer solamente IDs; los productos/negocios se consultan
    // después de establecer la deuda exigible positiva, sin límite temporal.
    const candidatos = await tx.pedido.findMany({
      where: {
        clienteId: { in: clientes },
        estadoEntrega: { notIn: ["ANULADO", "CANCELADO"] },
        saldo: { gt: 0 },
      },
      select: { id: true, clienteId: true },
    })
    const montos = new Map<string, number>()
    const lote = 500
    for (let i = 0; i < candidatos.length; i += lote) {
      const ids = candidatos.slice(i, i + lote).map(p => p.id)
      const exigibles = await leerExigibles(tx, { id: { in: ids } })
      for (const [id, monto] of exigibles) montos.set(id, monto)
    }
    const conDeuda = candidatos.filter(p => (montos.get(p.id) ?? 0) > 0)
    const deudas = []
    for (let i = 0; i < conDeuda.length; i += lote) {
      const detalles = await tx.pedido.findMany({
        where: { id: { in: conDeuda.slice(i, i + lote).map(p => p.id) } },
        select: {
          id: true, numero: true, clienteId: true, negocioId: true,
          negocio: { select: { nombre: true } },
          items: { select: { producto: true, cantEntrega: true, cantRegaloEntrega: true } },
          cPacaAguaEnt: true, cPacaHieloEnt: true,
          cBotellonFabEnt: true, cBotellonDomEnt: true,
          cBolsaAguaEnt: true, cBolsaHieloEnt: true,
          pagos: { where: { confirmacion: "REPORTADO" }, select: { id: true }, take: 1 },
        },
      })
      for (const p of detalles) {
        deudas.push({
          id: p.id, numero: p.numero, clienteId: p.clienteId, negocioId: p.negocioId,
          exigible: montos.get(p.id) ?? 0,
          negocioNombre: p.negocio?.nombre ?? null,
          pagoPorConfirmar: p.pagos.length > 0,
          productos: p.items.length
            ? p.items.map(item => ({
                producto: item.producto,
                cantidadEntregada: item.cantEntrega + (item.cantRegaloEntrega ?? 0),
              }))
            : [
                { producto: "PACA_AGUA", cantidadEntregada: p.cPacaAguaEnt },
                { producto: "PACA_HIELO", cantidadEntregada: p.cPacaHieloEnt },
                { producto: "BOTELLON", cantidadEntregada: p.cBotellonFabEnt + p.cBotellonDomEnt },
                { producto: "BOLSA_AGUA", cantidadEntregada: p.cBolsaAguaEnt },
                { producto: "BOLSA_HIELO", cantidadEntregada: p.cBolsaHieloEnt },
              ],
        })
      }
    }
    const avisos = resumirFiadosAnteriores(
      visibles.map(p => ({ id: p.id, clienteId: p.clienteId, negocioId: p.negocioId ?? null })),
      deudas,
    )
    const propios = incluirCortePropio ? visibles.filter(p => (montos.get(p.id) ?? 0) > 0).map(p=>p.id) : []
    // #796: exigible no implica fiado. Clasificar solo los pedidos visibles,
    // en el mismo corte y con la proyección ya leída; sin repetirla ni inventar fecha.
    const fiadosPropios = new Map<string,number>()
    if (propios.length) {
      const clasificados = await leerFiadosVigentes(tx, {id:{in:propios}}, new Date(), montos)
      for (const [id, desglose] of clasificados.porPedido) {
        if (desglose.fiado > 0) fiadosPropios.set(id, desglose.fiado)
      }
    }
    return {avisos,fiadosPropios}
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  })
}
