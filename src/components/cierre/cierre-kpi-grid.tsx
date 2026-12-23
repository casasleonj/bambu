'use client'

// #646 — Tres cifras que importan (ventas, cobrado, fiado) y el detalle de las ventas en desplegables cerrados.
// «Neto de movimientos» y la tarjeta de gastos salen de la pantalla: el efectivo y los gastos ya están en
// «¿Cuánto efectivo debe haber en la caja?» y en su desplegable; el neto sigue guardado y en el reporte impreso.

import Link from 'next/link'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { Desplegable } from '@/components/ui/desplegable'
import { formatCurrency } from '@/lib/utils'
import { cuadrePorOrigen } from '@/lib/cierre-totales'
import { etiquetaEstadoEmbarque, etiquetaOrigen } from '@/lib/etiquetas-cierre'
import type { CierreData } from '@/app/(app)/cierre/cierre-client/types'


const formatMoney = formatCurrency

export function CierreKpiGrid({ data, onReintentarFiado }: { data: CierreData | null; onReintentarFiado?: () => void }) {
  if (!data) return null
  const d = data.desgloseCobros
  const cobrado = data.cobroVentasHoy + data.cobroCartera
  // #1142: lo que se muestra como «cobrado» es SOLO lo verificado. Lo reportado
  // sin verificar se informa al lado y no se suma: un Nequi pendiente no es
  // dinero recibido, y presentarlo junto al efectivo hacía que la pantalla
  // afirmara «llegó a la cuenta» de un cobro que ella misma marca pendiente.
  // En cierres guardados antes de #1142 no existe el desglose: se conserva la
  // cifra vieja para no reescribir el histórico (y se advierte).
  const tieneSeparacion = data.cobroConfirmadoHoy !== undefined
  const cobradoVerificado = tieneSeparacion ? data.cobroConfirmadoHoy! + data.cobroCartera : cobrado
  const cobradoPendiente = tieneSeparacion ? (data.cobroPorConfirmarHoy ?? 0) : 0
  const pctEfectivo = d && d.total > 0 ? Math.round((d.efectivo / d.total) * 100) : null
  const fiados = data.fiadosDelDia
  const totalFiado = fiados ? fiados.reduce((t, f) => t + f.saldo, 0) : data.fiado
  return (
    <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="cierre-kpis">
      <TarjetaEntregado data={data} />
      <div data-testid="cierre-kpi-cobros" className="rounded-xl border border-blue-200 bg-blue-50 p-3 min-w-0">
        <div className="flex items-center text-xs font-semibold text-slate-600">
          Cobrado hoy
          <AyudaTermino texto={tieneSeparacion
            ? 'Solo el dinero ya verificado: efectivo en caja y medios digitales que alguien cruzó contra el extracto. Lo que aún está por confirmar se muestra aparte y no se suma aquí.'
            : 'Todo lo que entró hoy (efectivo y digital), por pedidos de hoy o de días anteriores. Un mismo cobro no se suma dos veces.'} />
        </div>
        <div className="text-2xl font-extrabold tabular-nums text-blue-800">{formatMoney(cobradoVerificado)}</div>
        {cobradoPendiente > 0 ? (
          <p className="mt-0.5 text-[11px] font-semibold text-amber-700" data-testid="cierre-kpi-por-confirmar">
            + {formatMoney(cobradoPendiente)} reportados, sin verificar
          </p>
        ) : null}
        {pctEfectivo !== null ? (
          <>
            <div className="my-1.5 flex h-2 overflow-hidden rounded-full bg-slate-200" role="img" aria-label={`${pctEfectivo}% efectivo y ${100 - pctEfectivo}% digital`}>
              <i className="block bg-green-600" style={{ width: `${pctEfectivo}%` }} />
              <i className="block bg-blue-600" style={{ width: `${100 - pctEfectivo}%` }} />
            </div>
            <p className="text-[11px] text-slate-500">{pctEfectivo}% efectivo · {100 - pctEfectivo}% digital</p>
          </>
        ) : (
          <p className="text-[11px] text-slate-500">Incluye cobros de pedidos de otros días.</p>
        )}
      </div>
      <TarjetaFiado data={data} totalFiado={totalFiado} cantidadHoy={fiados?.length} onReintentar={onReintentarFiado} />
    </div>
  )
}

/** #885: cierres guardados con la regla anterior (por fecha del pedido) no traen la marca. */
const esReglaAnterior = (data: CierreData) => data.reglaVentas !== 'ENTREGA'

const AYUDA_ENTREGADO = 'Valor de lo que salió hoy, aunque el pedido se haya creado otro día, menos las notas de crédito de entregas de días anteriores. No es dinero recibido: lo que entró está en Cobrado hoy.'

/** #885 / #1029 HU-01: primera tarjeta. «Entregado hoy» con la regla nueva; «Ventas del día» (regla anterior) en cierres viejos. */
function TarjetaEntregado({ data }: { data: CierreData }) {
  const anterior = esReglaAnterior(data)
  const faltaValorar = (data.entregadoSinPrecio?.length ?? 0) > 0
  return (
    <div data-testid="cierre-kpi-ventas" className="rounded-xl border border-violet-200 bg-violet-50 p-3 min-w-0">
      <div className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-600">
        {anterior ? 'Ventas del día' : 'Entregado hoy'}
        {!anterior && <AyudaTermino texto={AYUDA_ENTREGADO} />}
        {anterior && <span data-testid="cierre-kpi-regla-anterior" className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">regla anterior</span>}
        {faltaValorar && <span data-testid="cierre-kpi-falta-valorar" className="rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-800">falta valorar</span>}
      </div>
      <div className="text-2xl font-extrabold tabular-nums text-violet-800">{formatMoney(data.totalVentas)}</div>
      {anterior ? (
        <p className="text-[11px] text-slate-500" data-testid="cierre-kpi-ventas-aclaracion">
          <span className="hidden md:inline">Se guardó contando por fecha del pedido. No se recalcula.</span>
          <span className="md:hidden">Contado por fecha del pedido. No se recalcula.</span>
        </p>
      ) : (
        <>
          <p className="text-[11px] font-medium text-violet-700" data-testid="cierre-kpi-ventas-aclaracion">Valor del producto que salió hoy, se haya pagado o no.</p>
          <p className="text-[11px] text-slate-500">Incluye pedidos creados otros días.</p>
        </>
      )}
    </div>
  )
}

/** «15 nov»: el día de corte, en Bogotá. */
const diaCorteLegible = (dia: string): string =>
  new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${dia}T12:00:00Z`)).replace('.', '')

/**
 * #796 fase 2. Día en curso: igual que siempre (saldo actual). Día pasado SIN cierre guardado: «Fiado al corte» (no baja
 * porque hoy se cobre) junto a «Pendiente hoy». Día con cierre guardado: su cifra guardada, sin recalcular, y lo pendiente hoy.
 */
function TarjetaFiado({ data, totalFiado, cantidadHoy, onReintentar }: { data: CierreData; totalFiado: number; cantidadHoy: number | undefined; onReintentar?: () => void }) {
  const fa = data.fiadoAlCorte
  const aCorte = fa?.estado === 'AL_CORTE'
  const guardado = fa?.estado === 'GUARDADO'
  const error = fa?.estado === 'ERROR'
  const importe = aCorte ? (fa.total ?? 0) : totalFiado
  const dudosos = aCorte ? (fa.aproximados ?? []) : []
  const ayuda = aCorte
    ? 'Lo que quedó sin pagar de la mercancía entregada en los pedidos de esta fecha, a las 12 de la noche de ese día. Un pago de hoy no lo baja: hoy cuenta como pago de un fiado.'
    : data.valorComercialPedidosDelDia === undefined
      ? 'Saldo conservado por este cierre histórico; puede incluir mercancía pendiente según su definición original.'
      : 'Saldo actual por cobrar de la mercancía entregada en pedidos de esta fecha. Incluye entregas parciales, sin cobrar lo que falta entregar. Un pago posterior se registra en la caja de su fecha de recepción.'
  return (
    <div data-testid="cierre-kpi-fiado" className="rounded-xl border border-amber-300 bg-amber-50 p-3 min-w-0">
      <div className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-600">
        {aCorte ? 'Fiado al corte' : 'Quedó fiado'}
        <AyudaTermino texto={ayuda} />
        {aCorte && <span data-testid="fiado-chip-corte" className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-800">fin del {diaCorteLegible(fa.diaCorte)}</span>}
        {guardado && <span data-testid="fiado-chip-guardado" className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-800">cierre guardado{data.horaCierre ? ` el ${new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' }).format(new Date(data.horaCierre)).replace('.', '')}` : ''}</span>}
        {dudosos.length > 0 && <span data-testid="fiado-chip-aproximado" className="rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-800">aproximado</span>}
      </div>
      {error ? (
        <>
          <div className="text-2xl font-extrabold tabular-nums text-amber-800">—</div>
          <div role="alert" data-testid="fiado-error" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
            No se pudo calcular el fiado de ese día. No se cambió nada.
            {onReintentar && <button type="button" onClick={onReintentar} className="mt-2 block min-h-11 rounded-lg border border-red-700 bg-white px-3 text-sm font-semibold text-red-800 md:min-h-9">Reintentar</button>}
          </div>
        </>
      ) : (
        <>
          <div className="text-2xl font-extrabold tabular-nums text-amber-800">{formatMoney(importe)}</div>
          {(data.parcialesPorConciliar?.length ?? 0) > 0 && <p role="status" className="mt-1 text-xs font-semibold text-amber-900">Subtotal identificado. Hay {data.parcialesPorConciliar!.length} entregas por conciliar; no se supone deuda cero.</p>}
          {aCorte || guardado ? (
            <>
              <p className="text-[11px] text-slate-500">{aCorte ? 'Lo que quedó sin pagar de lo entregado hasta ese día. No baja aunque hoy se cobre.' : 'Cifra guardada al cerrar. No se recalcula.'}</p>
              {fa?.pendienteHoy !== undefined && (
                <p data-testid="fiado-pendiente-hoy" className="mt-1 text-xs font-semibold text-slate-700">
                  Pendiente hoy: {formatMoney(fa.pendienteHoy)} <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">en vivo</span>
                </p>
              )}
            </>
          ) : (
            <p className="text-[11px] text-slate-500">{cantidadHoy !== undefined ? `${cantidadHoy} pedido${cantidadHoy === 1 ? '' : 's'} de hoy con saldo.` : 'Saldo de los pedidos de esta fecha.'}</p>
          )}
          {dudosos.length > 0 && (
            <p data-testid="fiado-aproximado" role="status" className="mt-2 rounded-lg border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
              {dudosos.length} pedido{dudosos.length === 1 ? '' : 's'} sin dato completo ({dudosos.map(d => `#${d.numero}`).join(', ')}); se dejaron fuera en vez de inventar la cifra.
            </p>
          )}
        </>
      )}
    </div>
  )
}

export function CierreDetalleVentas({ data }: { data: CierreData | null }) {
  if (!data) return null
  const hayExtras = (data.ventasPorOrigen?.length ?? 0) > 0 || data.facturasEmitidas > 0 || (data.embarques?.length ?? 0) > 0
    || !!(data.pedidosCanceladosCount || data.pedidosNoEntregadosCount || data.pedidosAnuladosCount)
    || data.clientesNuevos > 0 || data.descuentosRepartidorCount > 0
  return (
    <div className="mt-2 space-y-2" data-testid="cierre-detalle-ventas">
      {!esReglaAnterior(data) ? (
        <DetalleEntregado data={data} />
      ) : data.notasCreditoVentasAnteriores !== undefined ? (
        <Desplegable testid="cierre-ventas-calculo" tono="violeta" icono="📊" titulo="De dónde salen las ventas del día"
          ayuda={data.valorComercialPedidosDelDia === undefined ? 'Importe guardado por el cierre histórico: pedidos de esta fecha menos devoluciones de ventas anteriores. Se conserva su definición original.' : 'Cierre guardado con la regla anterior: valor de lo entregado de los pedidos de esta fecha menos las notas de crédito de pedidos anteriores. No se recalcula.'}
          resumen={formatMoney(data.totalVentas)}>
          <dl className="divide-y divide-slate-100">
            {data.valorComercialPedidosDelDia !== undefined && <Linea label="Valor comercial de los pedidos" value={data.valorComercialPedidosDelDia} />}
            <Linea label={data.valorComercialPedidosDelDia === undefined ? 'Pedidos de esta fecha (sin anulados)' : 'Ya entregado de esos pedidos'} value={data.ventasDePedidosDelDia ?? 0} />
            {data.valorComercialPedidosDelDia !== undefined && data.valorComercialPedidosDelDia > (data.ventasDePedidosDelDia ?? 0) && <Linea label="Pendiente de entrega (no suma como venta entregada)" value={data.valorComercialPedidosDelDia - (data.ventasDePedidosDelDia ?? 0)} />}
            <Linea label={data.valorComercialPedidosDelDia === undefined ? '− Devoluciones de ventas de días anteriores' : '− Notas de crédito de pedidos anteriores'} value={-data.notasCreditoVentasAnteriores} ayuda="Notas de crédito de pedidos de otros días: ajustan las ventas de esta fecha según la regla comercial vigente. No demuestran por sí solas devolución física ni salida de efectivo." />
            <Linea label="Ventas del día" value={data.totalVentas} total />
            <Linea label="Notas de crédito emitidas hoy" value={data.totalNotasCredito} ayuda="Una nota de crédito corrige o devuelve una venta. No significa, por sí sola, que se haya devuelto dinero en efectivo." />
            {(data.notasCreditoSinAjusteVentas ?? 0) > 0 && <Linea label="De ellas, ya descontadas de las ventas" value={data.notasCreditoSinAjusteVentas ?? 0} />}
          </dl>
        </Desplegable>
      ) : (
        <p className="text-xs text-slate-500">El detalle de notas de crédito no está disponible para este cierre histórico. Se conserva el total registrado.</p>
      )}

      {hayExtras && (
        <Desplegable testid="cierre-mas-detalle" tono="gris" icono="🏷️" titulo="Más detalle del día" resumen={data.facturasEmitidas > 0 ? `${data.facturasEmitidas} facturas` : undefined}>
          <div className="space-y-4">
            <p className="text-sm">Pagado de los pedidos de hoy: <b>{formatMoney(data.cobrado)}</b>. <span className="text-slate-500">Parte pudo cobrarse en otro día.</span></p>

            {(data.ventasPorOrigen?.length ?? 0) > 0 && <PorTipoDeVenta data={data} />}

            {data.facturasEmitidas > 0 && (
              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Facturas del día</h4>
                <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-5">
                  <div><span className="text-slate-500">Creadas </span><b>{data.facturasEmitidas}</b></div>
                  <div><span className="text-slate-500">Pagadas </span><b className="text-green-600">{formatMoney(data.facturasPagadasTotal)}</b><span className="ml-1 text-xs text-slate-500">({data.facturasPagadasCount})</span></div>
                  <div><span className="text-slate-500">Pagadas en parte </span><b className="text-orange-600">{formatMoney(data.facturasParcialTotal || 0)}</b><span className="ml-1 text-xs text-slate-500">({data.facturasParcialCount || 0})</span></div>
                  <div><span className="text-slate-500">Sin pagar </span><b className="text-yellow-600">{formatMoney(data.facturasPorCobrarTotal)}</b><span className="ml-1 text-xs text-slate-500">({data.facturasPorCobrarCount})</span></div>
                  <div><span className="text-slate-500">Anuladas </span><b className="text-red-600">{data.facturasAnuladasCount}</b></div>
                </div>
              </div>
            )}

            {data.embarques && data.embarques.length > 0 && (
              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Embarques ({data.embarques.length})</h4>
                <div className="overflow-x-auto rounded-lg border text-sm">
                  <table className="w-full">
                    <thead><tr className="border-b bg-slate-50"><th className="px-3 py-1.5 text-left">Nº</th><th className="py-1.5 text-left">Repartidor</th><th className="py-1.5 text-left">Ruta</th><th className="py-1.5 text-right">Agua</th><th className="py-1.5 text-right">Hielo</th><th className="py-1.5 pr-3 text-right">Estado</th></tr></thead>
                    <tbody>
                      {data.embarques.map((e, i) => (
                        <tr key={e.numero + '-' + i} className="border-b last:border-0">
                          <td className="px-3 py-1">{e.numero}</td>
                          <td className="py-1">{e.repartidor || '—'}</td>
                          <td className="py-1">{e.ruta || '—'}</td>
                          <td className="py-1 text-right">{e.pacasAgua}</td>
                          <td className="py-1 text-right">{e.pacasHielo}</td>
                          <td className="py-1 pr-3 text-right"><span className={`rounded-full px-1.5 py-0.5 text-xs ${e.estado === 'CERRADO' ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'}`}>{etiquetaEstadoEmbarque(e.estado)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(data.pedidosCanceladosCount || data.pedidosNoEntregadosCount || data.pedidosAnuladosCount) && (
              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Pedidos que no se vendieron</h4>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <div className="rounded-lg border p-2"><div className="text-xs text-slate-500">Cancelados</div><div className="text-sm font-bold text-red-600">{data.pedidosCanceladosCount || 0} ({formatMoney(data.pedidosCanceladosTotal || 0)})</div></div>
                  <div className="rounded-lg border p-2"><div className="text-xs text-slate-500">No se pudo entregar<AyudaTermino texto="El repartidor fue y no pudo entregar el pedido. En el sistema se llama «no entregado»." /></div><div className="text-sm font-bold text-orange-600">{data.pedidosNoEntregadosCount || 0} ({formatMoney(data.pedidosNoEntregadosTotal || 0)})</div></div>
                  <div className="rounded-lg border p-2"><div className="text-xs text-slate-500">Anulados</div><div className="text-sm font-bold text-red-600">{data.pedidosAnuladosCount || 0} ({formatMoney(data.pedidosAnuladosTotal || 0)})</div></div>
                </div>
              </div>
            )}

            {data.clientesNuevos > 0 && (
              <div className="text-sm"><span className="text-slate-500">Clientes nuevos hoy: </span><b className="text-green-600">{data.clientesNuevos}</b></div>
            )}

            {data.descuentosRepartidorCount > 0 && (
              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Descuentos a repartidores — {formatMoney(data.descuentosRepartidorTotal)}</h4>
                <div className="space-y-1 text-sm">
                  {(data.descuentos ?? []).map((d, i) => (
                    <div key={i} className="flex justify-between py-0.5">
                      <span>{d.repartidor || '—'} <span className="text-slate-500">({d.motivo})</span></span>
                      <span className="font-medium text-red-600">-{formatMoney(d.monto)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Desplegable>
      )}
    </div>
  )
}

/**
 * #1029 HU-04 (maquetas aprobadas 15-dic): «Entregado hoy por tipo de venta». Cuenta lo que salió hoy
 * (misma base de «Entregado hoy») y muestra que la suma cuadra. Un cierre guardado antes lo conserva
 * como se guardó (pedidos creados ese día), con su título anterior y sin suma.
 */
function PorTipoDeVenta({ data }: { data: CierreData }) {
  const porEntrega = data.reglaVentasPorOrigen === 'ENTREGA'
  const correcciones = data.notasCreditoEntregasAnteriores ?? 0
  const cuadre = porEntrega ? cuadrePorOrigen(data.ventasPorOrigen, correcciones, data.totalVentas) : null
  return (
    <div data-testid="cierre-por-tipo-venta">
      <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {porEntrega ? 'Entregado hoy por tipo de venta' : 'Ventas por tipo de venta'}
        {porEntrega && <AyudaTermino texto="Lo que salió hoy, separado por cómo se vendió. Antes se llamaba ventas por origen." />}
      </h4>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        {data.ventasPorOrigen.map(v => (
          <div key={v.origen} className="rounded-lg border p-2.5">
            <div className="text-xs text-slate-500">{etiquetaOrigen(v.origen)}</div>
            <div className="text-base font-bold">{formatMoney(v.total)}</div>
            <div className="text-xs text-slate-500">{v.count} pedidos</div>
          </div>
        ))}
      </div>
      {cuadre && (
        <dl className="mt-2 divide-y divide-slate-100 text-sm">
          {correcciones > 0 && <Linea label="− Correcciones de entregas anteriores" corta="− Correcciones anteriores" value={-correcciones} />}
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 font-bold text-blue-900">
            <dt>Suma = Entregado hoy{' '}
              <span data-testid="cierre-por-tipo-cuadre" className={`ml-1 rounded-full px-2 py-0.5 text-xs font-semibold ${cuadre.diferencia === 0 ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'}`}>
                {cuadre.diferencia === 0 ? '✓ cuadra' : `no cuadra por ${formatMoney(Math.abs(cuadre.diferencia))}`}
              </span>
            </dt>
            <dd className="whitespace-nowrap tabular-nums">{formatMoney(cuadre.suma)}</dd>
          </div>
        </dl>
      )}
    </div>
  )
}

/** #885: «De dónde sale lo entregado hoy» (maqueta 2), con el aviso de entregas sin precio claro (maqueta 4). */
function DetalleEntregado({ data }: { data: CierreData }) {
  const sinPrecio = data.entregadoSinPrecio ?? []
  return (
    <Desplegable testid="cierre-ventas-calculo" tono="violeta" icono="📊" titulo="De dónde sale lo entregado hoy" resumen={formatMoney(data.totalVentas)}>
      <dl className="divide-y divide-slate-100">
        <Linea label="Salió hoy de pedidos creados hoy" corta="De pedidos creados hoy" value={data.entregadoPedidosDelDia ?? 0} />
        <Linea label="Salió hoy de pedidos creados otros días" corta="De pedidos de otros días" value={data.entregadoPedidosAnteriores ?? 0} />
        <Linea label="− Notas de crédito de entregas de días anteriores" corta="− Notas de crédito de días anteriores" value={-(data.notasCreditoEntregasAnteriores ?? 0)}
          ayuda="Corrigen una entrega de otro día. Se restan hoy porque ese día ya se cerró. Una nota de crédito de algo que salió hoy no se resta aparte: ya bajó lo entregado." />
        <Linea label="Entregado hoy" value={data.totalVentas} total />
        <Linea label="Pedidos de hoy que aún no salen (no suman)" corta="Aún no sale (no suma)" value={data.pendientePedidosDelDia ?? 0} />
        <Linea label="Notas de crédito emitidas hoy" corta="Notas de crédito de hoy" value={data.totalNotasCredito} />
      </dl>
      {sinPrecio.length > 0 && (
        <ul role="status" data-testid="cierre-entregado-sin-precio" className="mt-2 space-y-1">
          {sinPrecio.map(p => (
            <li key={p.pedidoId} className="rounded-lg border border-orange-200 bg-orange-50 p-2 text-xs text-orange-900">
              ⚠ {p.unidades} {p.unidades === 1 ? 'unidad' : 'unidades'} del pedido #{p.numero} salieron hoy pero no tienen un precio claro (el pedido tiene ese producto a varios precios o le falta el precio). No se sumaron a «Entregado hoy».{' '}
              <Link href={`/pedidos/${p.pedidoId}`} className="font-semibold underline">Ver pedido</Link>
            </li>
          ))}
        </ul>
      )}
    </Desplegable>
  )
}

function Linea({ label, corta, value, total = false, ayuda }: { label: string; corta?: string; value: number; total?: boolean; ayuda?: string }) {
  return (
    <div className={`flex justify-between gap-4 py-2 ${total ? 'font-bold text-blue-900' : ''}`}>
      <dt className={total ? '' : 'text-slate-600'}>
        {corta ? <><span className="hidden md:inline">{label}</span><span className="md:hidden">{corta}</span></> : label}
        {ayuda && <AyudaTermino texto={ayuda} />}
      </dt>
      <dd className="whitespace-nowrap font-semibold tabular-nums">{formatMoney(value)}</dd>
    </div>
  )
}

export default CierreKpiGrid
