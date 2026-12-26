'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { DENOMINACIONES } from '@/components/arqueo-caja'
import type { CierreData } from '../cierre-client/types'
import { FechasPagosComision } from '../cierre-client/fechas-pagos-comision'
import { getTodayString } from '@/lib/dates'
import { cuadrePorOrigen } from '@/lib/cierre-totales'
import { etiquetaEstadoEmbarque, etiquetaOrigen } from '@/lib/etiquetas-cierre'
import { descripcionCobro, estadoEntregaCobro, etiquetaMetodoCobro, horaCobro, idCobroFila, quienRecibio } from '@/components/cierre/cobros-post-cierre'


const formatMoney = (val: number) => formatCurrency(val)

export default function ReportePage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" /></div>}>
      <ReporteContent />
    </Suspense>
  )
}

function ReporteContent() {
  const searchParams = useSearchParams()
  const fecha = searchParams.get('fecha') || getTodayString()
  const [data, setData] = useState<CierreData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch(`/api/cierre?fecha=${fecha}`)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(json => {
        if (json.cierre) setData(json.cierre)
        else setError('No se encontraron datos')
      })
      .catch(() => setError('Error cargando datos'))
      .finally(() => setLoading(false))
  }, [fecha])

  if (loading) return <div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" /></div>
  if (error) return <div className="p-8 text-center text-red-600">{error}</div>
  if (!data) return <div className="p-8 text-center text-muted-foreground">Sin datos</div>
  // #885: cierres con «Entregado hoy» (por fecha de entrega); los guardados antes conservan «Ventas del día».
  const entregaNueva = data.reglaVentas === 'ENTREGA'

  const netoTeorico = data.netoCaja != null
    ? data.netoCaja
    : (data.efectivo || 0) + (data.transferencia || 0) + (data.nequi || 0) + (data.daviplata || 0) + (data.bono || 0) + (data.cobroCartera || 0) - (data.totalGastos || 0)

  const prod = data.produccion
  const porOrigenEntrega = data.reglaVentasPorOrigen === 'ENTREGA'
  const cuadreOrigen = porOrigenEntrega ? cuadrePorOrigen(data.ventasPorOrigen ?? [], data.notasCreditoEntregasAnteriores ?? 0, data.totalVentas) : null

  return (
    <div className="max-w-4xl mx-auto p-8 print:p-4">
      <div className="no-print flex justify-end mb-4">
        <Button onClick={() => window.print()}>
          Imprimir / Guardar como PDF
        </Button>
      </div>

      <div className="text-center border-b pb-4 mb-6">
        <h1 className="text-2xl font-bold">Agua Bambú SAS</h1>
        <h2 className="text-lg font-semibold mt-1">Cierre del Día — {fecha}</h2>
        {data.horaCierre && (
          <p className="text-sm text-muted-foreground">Cierre registrado a las {new Date(data.horaCierre).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}</p>
        )}
        <p className="text-sm text-muted-foreground">Generado el {new Date().toLocaleString('es-CO')}</p>
      </div>

      <section className="mb-6">
        <h3 className="text-lg font-bold border-b pb-1 mb-3">Dinero del día</h3>
        <table className="w-full text-sm">
          <tbody>
            <tr><td className="py-1 font-medium">Pedidos</td><td className="text-right">{data.numPedidos}</td></tr>
            <tr><td className="py-1 font-medium">{entregaNueva ? 'Entregado en el día *' : 'Ventas del día *'}</td><td className="text-right">{formatMoney(data.totalVentas)}</td></tr>
            {!entregaNueva && data.valorComercialPedidosDelDia !== undefined && <tr><td className="py-1 text-muted-foreground">Valor comercial de los pedidos (incluye pendiente de entrega)</td><td className="text-right">{formatMoney(data.valorComercialPedidosDelDia)}</td></tr>}
            <tr><td className="py-1 font-medium">Cobros de pedidos (incluye pedidos de días anteriores)</td><td className="text-right">{formatMoney(data.cobroVentasHoy)}</td></tr>
            <tr><td className="py-1 font-medium">Abonos a facturas menos correcciones de cobros</td><td className="text-right">{formatMoney(data.cobroCartera)}</td></tr>
            <tr><td className="py-1 font-medium">Dinero cobrado hoy **</td><td className="text-right">{formatMoney(data.cobroVentasHoy + data.cobroCartera)}</td></tr>
            <tr><td className="py-1 font-medium">Quedó fiado (por cobrar) ***</td><td className="text-right">{formatMoney(data.fiado)}</td></tr>
            <tr><td className="py-1 font-medium">Notas de crédito emitidas hoy (no se restan otra vez)</td><td className="text-right">{formatMoney(data.totalNotasCredito)}</td></tr>
            {entregaNueva ? (
              <tr><td className="py-1 font-medium">De ellas, de entregas de días anteriores (restadas de lo entregado)</td><td className="text-right">{formatMoney(data.notasCreditoEntregasAnteriores ?? 0)}</td></tr>
            ) : data.notasCreditoVentasAnteriores !== undefined && (
              <tr><td className="py-1 font-medium">De ellas, devoluciones de ventas de días anteriores ya descontadas de las ventas</td><td className="text-right">{formatMoney(data.notasCreditoVentasAnteriores)}</td></tr>
            )}
            {process.env.NEXT_PUBLIC_PAGO_CONFIRMACION === 'true' && (data.porConfirmar?.count ?? 0) > 0 && (
              <tr className="text-amber-700">
                <td className="py-1 font-medium">Pagos por confirmar (informativo)</td>
                <td className="text-right">{formatMoney(data.porConfirmar!.total)} · {data.porConfirmar!.count}</td>
              </tr>
            )}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted-foreground" data-testid="reporte-notas-al-pie">
          * {entregaNueva ? 'Valor del producto que salió ese día, aunque el pedido se haya creado otro día, menos notas de crédito de entregas anteriores. No es dinero recibido.' : data.valorComercialPedidosDelDia === undefined ? 'Cifras conservadas del cierre histórico con su definición original.' : 'Valor entregado de los pedidos de la fecha, menos notas de crédito de pedidos anteriores. Cumplimiento y deuda al consultar/cerrar; no reconstruye un corte histórico anterior.'} ** Efectivo y digital registrado en esta fecha, de pedidos de hoy y anteriores.
          *** {data.valorComercialPedidosDelDia === undefined ? 'Saldo registrado entonces.' : 'Saldo por cobrar de mercancía entregada; no incluye lo pendiente de entrega.'}
        </p>
        {process.env.NEXT_PUBLIC_PAGO_CONFIRMACION === 'true' && (data.porConfirmar?.diasPreviosCount ?? 0) > 0 && (
          <p className="mt-2 text-xs text-amber-700">
            ⚠ {data.porConfirmar!.diasPreviosCount} pago(s) de días anteriores siguen sin confirmar
            ({formatMoney(data.porConfirmar!.diasPreviosTotal)}). No bloquea el cierre.
          </p>
        )}
      </section>

      <FechasPagosComision abierto pagos={data.conciliacionComisiones?.pagosCaja ?? data.comisionesAuto?.pagosCaja ?? []}
        efectivo={data.conciliacionComisiones?.actual ?? data.comisionesAuto?.pagadoRepartidores ?? 0}
        sinFechaVerificada={data.conciliacionComisiones?.sinFechaVerificada ?? data.comisionesAuto?.pagosSinFechaVerificada ?? 0}
        conciliacion={data.conciliacionComisiones} />

      <section className="mb-6">
        <h3 className="text-lg font-bold border-b pb-1 mb-3">Cobrado por medio de pago</h3>
        <table className="w-full text-sm">
          <tbody>
            <tr><td className="py-1">Efectivo</td><td className="text-right">{formatMoney(data.efectivo)}</td></tr>
            <tr><td className="py-1">Transferencia</td><td className="text-right">{formatMoney(data.transferencia)}</td></tr>
            <tr><td className="py-1">Nequi</td><td className="text-right">{formatMoney(data.nequi)}</td></tr>
            <tr><td className="py-1">Daviplata</td><td className="text-right">{formatMoney(data.daviplata)}</td></tr>
            <tr><td className="py-1">Bono</td><td className="text-right">{formatMoney(data.bono)}</td></tr>
          </tbody>
        </table>
      </section>

      {data.ventasPorOrigen && data.ventasPorOrigen.length > 0 && (
        <section className="mb-6">
          {/* #1029 HU-04: cierres nuevos cuentan lo entregado ese día y la suma cuadra con «Entregado hoy». */}
          <h3 className="text-lg font-bold border-b pb-1 mb-3">{porOrigenEntrega ? 'Entregado por tipo de venta' : 'Ventas por tipo de venta'}</h3>
          <table className="w-full text-sm">
            <thead><tr className="border-b"><th className="text-left py-1">Tipo de venta</th><th className="text-right py-1">Total</th><th className="text-right py-1">Pedidos</th></tr></thead>
            <tbody>
              {data.ventasPorOrigen.map(v => (
                <tr key={v.origen}><td className="py-1">{etiquetaOrigen(v.origen)}</td><td className="text-right">{formatMoney(v.total)}</td><td className="text-right">{v.count}</td></tr>
              ))}
              {cuadreOrigen && (data.notasCreditoEntregasAnteriores ?? 0) > 0 && (
                <tr><td className="py-1">− Correcciones de entregas anteriores</td><td className="text-right">{formatMoney(-(data.notasCreditoEntregasAnteriores ?? 0))}</td><td /></tr>
              )}
              {cuadreOrigen && (
                <tr className="border-t font-bold"><td className="py-1">Suma = Entregado hoy {cuadreOrigen.diferencia === 0 ? '✓ cuadra' : `(no cuadra por ${formatMoney(Math.abs(cuadreOrigen.diferencia))})`}</td><td className="text-right">{formatMoney(cuadreOrigen.suma)}</td><td /></tr>
              )}
            </tbody>
          </table>
        </section>
      )}

      {data.facturasEmitidas > 0 && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Facturas del día</h3>
          <p className="text-sm mb-2">Emitidas: {data.facturasEmitidas} | Pagadas: {data.facturasPagadasCount} ({formatMoney(data.facturasPagadasTotal)}) | Parciales: {data.facturasParcialCount || 0} ({formatMoney(data.facturasParcialTotal || 0)}) | Por Cobrar: {data.facturasPorCobrarCount} ({formatMoney(data.facturasPorCobrarTotal)}) | Anuladas: {data.facturasAnuladasCount}</p>
          {data.facturas && data.facturas.length > 0 && (
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Nº</th><th className="text-left py-1">Cliente</th><th className="text-right py-1">Total</th><th className="text-right py-1">Saldo</th><th className="text-right py-1">Estado</th></tr></thead>
              <tbody>
                {data.facturas.map(f => (
                  <tr key={f.numero}><td className="py-1">{f.numero}</td><td className="py-1">{f.cliente || '—'}</td><td className="text-right">{formatMoney(f.total)}</td><td className="text-right">{formatMoney(f.saldo)}</td><td className="text-right">{f.estado}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {data.totalGastos > 0 && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Gastos — Total: {formatMoney(data.totalGastos)}</h3>
          {data.gastosPorCategoria?.map(g => (
            <div key={g.categoria} className="flex justify-between py-1 text-sm"><span>{g.categoria} ({g.cantidad})</span><span>{formatMoney(g.total)}</span></div>
          ))}
        </section>
      )}

      {data.embarques && data.embarques.length > 0 && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Embarques</h3>
          <table className="w-full text-sm">
            <thead><tr className="border-b"><th className="text-left py-1">Nº</th><th className="text-left py-1">Repartidor</th><th className="text-left py-1">Ruta</th><th className="text-right py-1">Agua</th><th className="text-right py-1">Hielo</th><th className="text-right py-1">Devolución de agua</th><th className="text-right py-1">Devolución de hielo</th><th className="text-right py-1">Estado</th></tr></thead>
            <tbody>
              {data.embarques.map((e, i) => (
                <tr key={e.numero + '-' + i}><td className="py-1">{e.numero}</td><td className="py-1">{e.repartidor || '—'}</td><td className="py-1">{e.ruta || '—'}</td><td className="text-right">{e.pacasAgua}</td><td className="text-right">{e.pacasHielo}</td><td className="text-right">{e.devueltasAgua}</td><td className="text-right">{e.devueltasHielo}</td><td className="text-right">{etiquetaEstadoEmbarque(e.estado)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="mb-6">
        <h3 className="text-lg font-bold border-b pb-1 mb-3">Inventario</h3>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div><p className="font-medium">Agua: {prod?.stockIniAgua || 0} + {prod?.prodAgua || 0} - {data.aguaVendida} = {prod ? prod.stockFinAgua ?? 'sin conteo final' : 0}</p></div>
          <div><p className="font-medium">Hielo: {prod?.stockIniHielo || 0} + {prod?.prodHielo || 0} - {data.hieloVendido} = {prod ? prod.stockFinHielo ?? 'sin conteo final' : 0}</p></div>
        </div>
      </section>

      {(data.pedidosCanceladosCount || data.pedidosNoEntregadosCount || data.pedidosAnuladosCount) && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Pedidos que no se vendieron</h3>
          <div className="grid grid-cols-3 gap-4 text-sm">
            <div>Cancelados: {data.pedidosCanceladosCount} ({formatMoney(data.pedidosCanceladosTotal)})</div>
            <div>No se pudo entregar: {data.pedidosNoEntregadosCount} ({formatMoney(data.pedidosNoEntregadosTotal)})</div>
            <div>Anulados: {data.pedidosAnuladosCount} ({formatMoney(data.pedidosAnuladosTotal)})</div>
          </div>
        </section>
      )}

      {data.clientesNuevos > 0 && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Clientes Nuevos: {data.clientesNuevos}</h3>
        </section>
      )}

      {data.descuentosRepartidorCount > 0 && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Descuentos Repartidor — {formatMoney(data.descuentosRepartidorTotal)}</h3>
          {(data.descuentos ?? []).map((d, i) => (
            <div key={i} className="flex justify-between py-1 text-sm"><span>{d.repartidor || '—'} ({d.motivo})</span><span>-{formatMoney(d.monto)}</span></div>
          ))}
        </section>
      )}

      {data.totalContado != null && (
        <section className="mb-6">
          <h3 className="text-lg font-bold border-b pb-1 mb-3">Conteo del efectivo</h3>
          <table className="w-full text-sm mb-3">
            <tbody>
              <tr><td className="py-1 font-medium">{data.efectivoEsperado != null ? 'Efectivo que debía haber' : 'Debía haber (incluye pagos digitales)'}</td><td className="text-right">{formatMoney(data.efectivoEsperado ?? netoTeorico)}</td></tr>
              <tr><td className="py-1 font-medium">Efectivo contado</td><td className="text-right font-bold">{formatMoney(data.totalContado)}</td></tr>
              <tr>
                <td className="py-1 font-medium">Diferencia</td>
                <td className={`text-right font-bold ${(data.diferenciaArqueo || 0) === 0 ? 'text-green-700' : (data.diferenciaArqueo || 0) > 0 ? 'text-blue-700' : 'text-red-700'}`}>
                  {(data.diferenciaArqueo || 0) >= 0 ? '+' : ''}{formatMoney(Math.abs(data.diferenciaArqueo || 0))}
                  {(data.diferenciaArqueo || 0) === 0 ? ' (Cuadra)' : (data.diferenciaArqueo || 0) > 0 ? ' (Sobra)' : ' (Falta)'}
                </td>
              </tr>
            </tbody>
          </table>

          {data.arqueo && Object.keys(data.arqueo).some(k => (data.arqueo![k] || 0) > 0) && (
            <table className="w-full text-sm border-t pt-2">
              <thead>
                <tr className="border-b"><th className="text-left py-1">Denominación</th><th className="text-right py-1">Cantidad</th><th className="text-right py-1">Subtotal</th></tr>
              </thead>
              <tbody>
                {DENOMINACIONES.filter(d => (data.arqueo![String(d.valor)] || 0) > 0).map(d => (
                  <tr key={d.valor}>
                    <td className="py-1">{d.label}</td>
                    <td className="text-right">{data.arqueo![String(d.valor)]}</td>
                    <td className="text-right">{formatMoney((data.arqueo![String(d.valor)] || 0) * d.valor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section className="mb-6">
        <h3 className="text-lg font-bold border-b pb-1 mb-3">Resumen de la caja</h3>
        <table className="w-full text-sm">
          <tbody>
            {data.efectivoEsperado != null && <tr><td className="py-1 font-medium">Efectivo que debía haber en caja</td><td className="text-right font-bold">{formatMoney(data.efectivoEsperado)}</td></tr>}
            <tr><td className="py-1 font-medium">Dinero total del día (con lo digital)</td><td className="text-right">{formatMoney(netoTeorico)}</td></tr>
          </tbody>
        </table>
      </section>

      {data.postCierre && (data.postCierre.pedidos.length > 0 || data.postCierre.gastos.length > 0 || (data.postCierre.cobros?.filas.length ?? 0) > 0) && (
        <section className="mb-6 bg-amber-50 border border-amber-300 rounded-lg p-4">
          <h3 className="text-lg font-bold border-b border-amber-300 pb-1 mb-3 text-amber-800">Después del cierre</h3>
          <p className="text-sm text-amber-700 mb-3">
            Transacciones registradas después del cierre a las {data.horaCierre ? new Date(data.horaCierre).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : '—'}.
            {/* #1222: antes decía «Este dinero se entregó junto con el cierre», sin que nadie lo hubiera confirmado. */}
            {' '}No están incluidas en este cierre ni pasan a la caja de mañana. El efectivo se entrega al encargado del dinero.
          </p>

          {(data.postCierre.cobros?.filas.length ?? 0) > 0 && (
            <div className="mb-3 overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm" data-testid="reporte-cobros-post-cierre">
              <thead>
                <tr className="border-b border-amber-300"><th className="text-left py-1">Hora</th><th className="text-left py-1">Qué fue</th><th className="text-right py-1">Monto</th><th className="text-left py-1 pl-2">Lo tiene</th><th className="text-left py-1 pl-2">Entrega</th></tr>
              </thead>
              <tbody>
                {data.postCierre.cobros!.filas.map(c => (
                  <tr key={idCobroFila(c)}>
                    <td className="py-1">{horaCobro(c.registradoAt)}</td>
                    <td className="py-1">{descripcionCobro(c)}</td>
                    <td className="text-right">{formatMoney(c.monto)} {etiquetaMetodoCobro(c.metodo).toLowerCase()}</td>
                    <td className="py-1 pl-2">{quienRecibio(c)}</td>
                    <td className="py-1 pl-2">{estadoEntregaCobro(c).texto}</td>
                  </tr>
                ))}
                <tr className="border-t border-amber-300 font-bold">
                  <td className="py-1" colSpan={2}>Efectivo después del cierre</td>
                  <td className="text-right">{formatMoney(data.postCierre.cobros!.totales.efectivo)}</td>
                  <td className="py-1 pl-2 font-normal" colSpan={2}>Digital {formatMoney(data.postCierre.cobros!.totales.digital)}</td>
                </tr>
                <tr className="font-bold" data-testid="reporte-entrega-totales">
                  <td className="py-1" colSpan={5}>
                    Entregado {formatMoney(data.postCierre.cobros!.totales.entregado)} · Por entregar {formatMoney(data.postCierre.cobros!.totales.porEntregar)}
                    {data.postCierre.cobros!.totales.porEntregarPorResponsable.length > 0 && (
                      <span className="font-normal"> ({data.postCierre.cobros!.totales.porEntregarPorResponsable.map(r => `${r.responsable} ${formatMoney(r.total)}`).join(', ')})</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
            </div>
          )}

          {data.postCierre.pedidos.length > 0 && (
            <table className="w-full text-sm mb-3">
              <thead>
                <tr className="border-b border-amber-300"><th className="text-left py-1">Pedido</th><th className="text-right py-1">Total</th><th className="text-right py-1">Cobrado</th></tr>
              </thead>
              <tbody>
                {data.postCierre.pedidos.map(p => (
                  <tr key={p.id}>
                    <td className="py-1">#{p.numero} {p.cliente || '—'}</td>
                    <td className="text-right">{formatMoney(p.total)}</td>
                    <td className="text-right">{formatMoney(p.totalPagado)}</td>
                  </tr>
                ))}
                <tr className="border-t border-amber-300 font-bold">
                  <td className="py-1">Total después de cerrar</td>
                  <td className="text-right">{formatMoney(data.postCierre.pedidos.reduce((s, p) => s + p.total, 0))}</td>
                  <td className="text-right">{formatMoney(data.postCierre.pedidos.reduce((s, p) => s + p.totalPagado, 0))}</td>
                </tr>
              </tbody>
            </table>
          )}

          {data.postCierre.gastos.length > 0 && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-amber-300"><th className="text-left py-1">Gasto</th><th className="text-right py-1">Monto</th></tr>
              </thead>
              <tbody>
                {data.postCierre.gastos.map((g, i) => (
                  <tr key={i}>
                    <td className="py-1">{g.categoria}: {g.descripcion}</td>
                    <td className="text-right">{formatMoney(g.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <div className="mt-16 pt-8 border-t">
        <div className="grid grid-cols-2 gap-8">
          <div className="text-center">
            <div className="border-t border-black pt-2 mt-16">Cerrado por</div>
          </div>
          <div className="text-center">
            <div className="border-t border-black pt-2 mt-16">Revisado por</div>
          </div>
        </div>
      </div>

      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>
    </div>
  )
}
