import { CantidadEditable } from '../../../cantidad-editable'
import type { ReactNode } from 'react'
import type { CeldasPrecioInline } from '@/components/correccion-precio/correccion-precio-panel'
import Link from 'next/link'
import { estadosTarjeta, saldoCubiertoVisual } from './tarjeta-pedido'
import { FiadosAnterioresBadge } from '@/app/(app)/pedidos/pedido-hub/fiados-anteriores-badge'
import { HoraAcordadaChip } from '@/app/(app)/pedidos/pedido-hub/compromiso-chip'
import type { Pedido, PagoItem, CuadrePedido, EmbarqueAbierto, DecisionPendiente } from './types'
import { importeLinea } from '@/shared/domain/unit-price'
import { CobroPedidoEditor } from './cobro-pedido-editor'
import { comandoEntregaCierre, lineasEntrega, resumenDineroPedido, regalosRegistrados, compararPrecioEntregado, type LineaEntrega } from './cierre-logic'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import { formatMontoConciliacion } from '@/lib/embarque-caja-diferencia'
import { formatCurrency } from '@/lib/utils'
import { PedidoClienteDisplay } from '@/components/pedido-cliente-display'
import type { DeudasRuta } from '@/lib/cobro-entrega'
import type { RecibidoEnRuta } from '@/lib/cierre-recibido-ruta'
import type { AplicacionFiado } from '@/lib/fiados-cobro'

interface PedidoCuadreV2Props {
  pedido: Pedido
  cuadre: CuadrePedido
  embarquesAbiertos: EmbarqueAbierto[]
  onUpdateCuadre: (pedidoId: string, updates: Partial<CuadrePedido>) => void
  onUpdateProductoEntregado: (pedidoId: string, field: keyof CuadrePedido['productosEntregados'], value: number) => void
  onAgregarPago: (pedidoId: string) => void
  onEliminarPago: (pedidoId: string, index: number) => void
  onUpdatePago: (pedidoId: string, index: number, field: keyof PagoItem, value: string | number) => void
  /** #1224: lo que el cliente debía de antes (el cobro del cierre va primero al fiado más antiguo). */
  deudas?: DeudasRuta | null
  /** #1224: lo que el repartidor ya recibió en la calle por esta entrega (hoja «Entregar»). */
  recibidoEnRuta?: RecibidoEnRuta | null
  repartidor?: string
  embarqueNumero?: number
  legacy?: boolean
  isAdmin?: boolean
  onEditarPrecio?: (producto: string) => void
  editorPrecio?: { producto: string; render: (celdas: CeldasPrecioInline) => ReactNode }
  editorAdicional?: ReactNode
  onPedirMas?: (producto: string) => void
  productosAdicionales?: readonly string[]
  enlacesPermitidos?: boolean
  repartoVerificado?: boolean
}

function FilaReparto({ a, etiqueta }: { a: AplicacionFiado; etiqueta?: string }) {
  return (
    <li className="flex justify-between gap-2" data-testid={`cuadre-reparto-${a.numero}`}>
      <span>#{a.numero}{etiqueta ? ` · ${etiqueta}` : ''}</span>
      <span>{`Abono previsto ${formatCurrency(a.montoAplicado)} · saldo previsto ${formatCurrency(a.saldoRestante)}`}</span>
    </li>
  )
}

const ESTADO_UI = {
  COMPLETO: { texto: 'Entrega completa', clase: 'bg-green-100 text-green-800' },
  PARCIAL: { texto: 'Entrega parcial', clase: 'bg-amber-100 text-amber-800' },
  NO_ENTREGADO: { texto: 'Por entregar', clase: 'bg-amber-100 text-amber-800' },
} as const

const CODIGO_ICONO: Record<string, string> = {
  PACA_AGUA: 'PACA_AGUA',
  PACA_HIELO: 'PACA_HIELO',
  BOTELLON: 'BOTELLON',
  BOLSA_AGUA: 'BOLSA_AGUA',
  BOLSA_HIELO: 'BOLSA_HIELO',
}

const PRECIO_KEY = {
  cPacaAguaEnt:'pacaAgua', cPacaHieloEnt:'pacaHielo', cBotellonFabEnt:'botellonFab',
  cBotellonDomEnt:'botellonDom', cBolsaAguaEnt:'bolsaAgua', cBolsaHieloEnt:'bolsaHielo',
} as const
const plural: Record<string, string> = { PACA_AGUA:'pacas de agua', PACA_HIELO:'pacas de hielo', BOTELLON:'botellones', BOLSA_AGUA:'bolsas de agua', BOLSA_HIELO:'bolsas de hielo' }
function cantidadTexto(codigo: string, cantidad: number) {
  const singular = codigo === 'BOTELLON' ? 'botellón' : (plural[codigo] ?? codigo).replace(/^pacas/, 'paca').replace(/^bolsas/, 'bolsa')
  return `${cantidad} ${cantidad === 1 ? singular : plural[codigo] ?? codigo}`
}
function LineaFila({ linea, onCambiar, precio, regalo, onEditarPrecio, onPedirMas, renderEditor }: {
  linea: LineaEntrega
  onCambiar: (valor: number) => void
  precio: number
  regalo: boolean
  onEditarPrecio?: () => void
  onPedirMas?: () => void
  renderEditor?: (celdas: CeldasPrecioInline) => ReactNode
}) {
  const Icon = getProductoIconConfig(CODIGO_ICONO[linea.codigo]).Icon
  const maximo = linea.asignada ?? linea.pendiente
  const set = (v: number) => onCambiar(Math.min(maximo, Math.max(0, Number.isFinite(v) ? Math.trunc(v) : 0)))
  const celdas = {
    producto: (<div className="min-w-0"><span className="flex flex-wrap items-center gap-1"><Icon size={14} />{linea.label}</span>
      {onPedirMas && <button type="button" className="min-h-11 text-left text-[11px] font-medium text-blue-700 underline underline-offset-2"
        aria-label={`El cliente pidió más · ${linea.label}`} data-testid={`cuadre-pedir-mas-${linea.codigo}`} onClick={onPedirMas}>El cliente pidió más</button>}
    </div>),
    cantidad: (linea.pidio > 0 && linea.yaEntregado === linea.pidio && linea.pendiente === 0 && linea.ahora === 0 ? (
      <div className="text-center" data-testid={`linea-entregada-${linea.codigo}`}>
        <span className="block font-medium">Entregado {linea.yaEntregado} de {linea.pidio}</span>
        <span className="block text-xs text-gray-600">Sin unidades por registrar</span>
      </div>
    ) : <div className="text-center">
        <span className="block font-medium">{linea.yaEntregado + linea.ahora}/{linea.pidio}</span>
        {linea.yaEntregado > 0 && <span className="text-gray-500 text-xs">Ya {linea.yaEntregado}</span>}
        {linea.asignada!==undefined&&<span className="block text-xs text-blue-700">{maximo} asignadas a este embarque</span>}
        {maximo===0&&linea.asignada!==undefined?<span className="block text-xs text-gray-600">No se cargó este producto</span>:<label className="block">Por registrar
          <CantidadEditable min={0} max={maximo}
            aria-label={`Entrega ahora ${linea.label}`} value={linea.ahora} disabled={regalo || maximo === 0}
            onCantidad={set}
            className="block w-full min-w-0 max-w-24 mx-auto h-10 rounded-lg border bg-white text-center font-bold disabled:bg-gray-100" />
        </label>}
        {onPedirMas && linea.ahora === linea.pendiente && <span className="block text-[10px] text-gray-500">Límite del pedido</span>}
        {linea.falta > 0 && <span className="text-amber-700" data-testid="linea-falta">{linea.asignada!==undefined?'Pendientes del pedido:':'Faltan'} {linea.falta}</span>}
      </div>),
    subtotal: (<strong className="text-right"><span className="block text-xs font-normal text-gray-500 sm:hidden">Subtotal</span>{formatCurrency(importeLinea(precio,linea.yaEntregado + linea.ahora))}</strong>),
  }
  if (renderEditor) return <div className="min-w-0" data-testid={`linea-${linea.codigo}`}>{renderEditor(celdas)}</div>
  return (
    <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,.85fr)] items-center gap-1 py-2 text-xs sm:text-sm" data-testid={`linea-${linea.codigo}`}>
      {celdas.producto}
      {celdas.cantidad}
      {onEditarPrecio ? <button type="button" className="text-right min-h-11 text-blue-700 underline" aria-label={`Corregir precio de ${linea.label}`} data-testid={`cuadre-precio-${linea.codigo}`} onClick={onEditarPrecio}><span className="block text-xs text-gray-500 sm:hidden">Precio unidad</span>{formatCurrency(precio)}</button> : <span className="text-right"><span className="block text-xs text-gray-500 sm:hidden">Precio unidad</span>{formatCurrency(precio)}</span>}
      {celdas.subtotal}
    </div>
  )
}

export function PedidoCuadreV2({
  pedido,
  cuadre,
  embarquesAbiertos,
  onUpdateCuadre,
  onUpdateProductoEntregado,
  deudas = null,
  recibidoEnRuta = null,
  repartidor = 'el repartidor',
  embarqueNumero,
  legacy = false,
  isAdmin = false,
  onEditarPrecio,
  editorPrecio,
  editorAdicional,
  onPedirMas,
  productosAdicionales = [],
  enlacesPermitidos = false,
  repartoVerificado = true,
}: PedidoCuadreV2Props) {
  const lineas = lineasEntrega(pedido, cuadre.productosEntregados)
  const r = comandoEntregaCierre(pedido, lineas)
  const dinero = resumenDineroPedido(pedido, cuadre.pagos, { deudas, recibidoEnRuta })
  const enRuta = dinero.recibidoEnRuta
  const nombre = `${pedido.nombreCli}${pedido.apellidoCli ? ` ${pedido.apellidoCli}` : ''}`
  const estados = estadosTarjeta(pedido, cuadre, dinero, repartoVerificado)
  const estadoVisible = estados.entrega
  const saldoMostrado = Math.round((estados.cobroNoAplicable ? dinero.saldoPrevio : dinero.queda) * 100) / 100
  const saldoCubierto = !estados.cobroNoAplicable && saldoCubiertoVisual(saldoMostrado)
  const regalos = regalosRegistrados(pedido)
  const regalosPendientes = regalos.some(g => g.pedido !== g.entregado)
  const precioComparado = compararPrecioEntregado(pedido, cuadre)
  const valorEntregado = precioComparado.totalActual
  const deudaRealVisible = Math.max(0, Math.min(dinero.saldoPrevio, valorEntregado - dinero.yaPagado))
  const ui = ESTADO_UI[estadoVisible]
  const pagoClase = {green:'bg-green-100 text-green-800', amber:'bg-amber-100 text-amber-800',red:'bg-red-100 text-red-800',gray:'bg-gray-100 text-gray-700'}[estados.pago.color]
  const folio = 'Pedido #'+pedido.numero
  const pagoReportadoAntes = (pedido.pagos ?? []).filter(p=>p.confirmacion==='REPORTADO').reduce((sum,p)=>sum+(Number(p.monto)||0),0)
  const pagoDiscrepante = (pedido.pagos ?? []).some(p=>p.confirmacion==='DISCREPANTE')

  function cambiarLinea(l: LineaEntrega, valor: number) {
    onUpdateProductoEntregado(pedido.id, l.key, valor)
    const proximo = lineas.map((x) => (x.key === l.key ? { ...x, ahora: valor, falta: Math.max(0, x.pendiente - valor) } : x))
    const estado = comandoEntregaCierre(pedido, proximo)
    onUpdateCuadre(pedido.id, {
      entregado: estado.estado,
      // La decisión sólo tiene sentido mientras quede pendiente.
      ...(estado.requiereDecision ? (pedido.reservaParcialEmbarque && proximo.every(l=>l.ahora===(l.asignada??l.pendiente)) ? { decisionPendiente:'OTRA_VISITA' as const } : pedido.reservaParcialEmbarque&&lineas.every(l=>l.ahora===(l.asignada??l.pendiente))?{decisionPendiente:undefined}:{}) : { decisionPendiente: undefined }),
      ...(estado.estado !== 'NO_ENTREGADO' ? { nuevoEmbarqueId: undefined } : {}),
    })
  }

  const decisiones: Array<{ valor: DecisionPendiente; titulo: string; detalle: string }> = [
    { valor: 'OTRA_VISITA', titulo: 'Otra visita', detalle: 'Queda pendiente en este mismo pedido y se reprograma.' },
    {
      valor: 'NO_QUIERE_RESTO',
      titulo: 'El cliente ya no quiere el resto',
      detalle: 'Pendiente de autorización en oficina: queda anotado, el total NO cambia y el pedido sigue con lo que falta.',
    },
  ]

  return (
    <div className="rounded-lg border bg-white p-4 shadow-sm" data-testid={`cuadre-v2-${pedido.numero}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2">
            {enlacesPermitidos ? <Link href={`/pedidos?openPedido=${encodeURIComponent(pedido.id)}`} prefetch={false} target="_blank" rel="noopener noreferrer" aria-label={folio+' (abre otra pestaña)'} className="font-semibold text-blue-700 underline underline-offset-2">{folio}</Link> : <span className="font-semibold">{folio}</span>}
            <PedidoClienteDisplay clienteId={pedido.clienteId} nombreCli={pedido.nombreCli} apellidoCli={pedido.apellidoCli}
              negocioId={pedido.negocioId} nombreNegocioCli={pedido.nombreNegocioCli} variant="row" linkToClient={enlacesPermitidos} openClientNewTab />
          </div>
          <div className="flex flex-wrap items-center gap-1 text-xs text-gray-600">
            {pedido.barrioCli && <span>{pedido.barrioCli}</span>}
            {pedido.ubicacionEntregaUrl && <a href={pedido.ubicacionEntregaUrl} target="_blank" rel="noopener noreferrer" title="Cómo llegar" aria-label="Cómo llegar" className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full border border-gray-300">📍</a>}
            {pedido.entregaNoAntesDe && <HoraAcordadaChip id={pedido.id} pedido={{estadoEntrega:pedido.estadoEntrega ?? 'PENDIENTE',fechaEntrega:pedido.fechaEntrega,entregaNoAntesDe:pedido.entregaNoAntesDe}}/>}
          </div>
          {enlacesPermitidos && <FiadosAnterioresBadge resumen={pedido.fiadosAnteriores} pedidoId={pedido.id} clienteId={pedido.clienteId} negocioId={pedido.negocioId ?? null} titular={nombre} consultaError={pedido.fiadosConsultaError} nuevaPestana />}
          <div className="mt-1 text-sm text-gray-500">Valor del pedido {formatCurrency(dinero.valorPedido)}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${ui.clase}`} data-testid="estado-derivado">{estadoVisible==='NO_ENTREGADO' && pedido.estadoEntrega==='NO_ENTREGADO' ? 'No entregado' : ui.texto}</span>
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${pagoClase}`} data-testid="estado-pago-cuadre">{estados.pago.texto}</span>
          {estados.cambio && <span className="text-xs text-gray-600" data-testid="cambios-por-confirmar">Cambios por confirmar</span>}
        </div>
      </div>

      <div className="mb-3 rounded-lg border divide-y px-2">
        <div className="hidden sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,.8fr)_minmax(0,.85fr)] gap-1 py-2 text-[11px] text-gray-500">
          <span>Producto</span><span className="text-center">Entregado / Pedido</span><span className="text-right">Precio unidad</span><span className="text-right">Subtotal</span>
        </div>
        {lineas.map(l => <LineaFila key={l.key} linea={l} precio={cuadre.preciosReales[PRECIO_KEY[l.key]]}
          regalo={regalos.some(g => g.producto === l.codigo)}
          onPedirMas={onPedirMas && !pedido.reservaParcialEmbarque && l.pidio > 0 && productosAdicionales.includes(l.codigo) && !regalos.some(g => g.producto === l.codigo) ? () => onPedirMas(l.codigo) : undefined}
          onEditarPrecio={onEditarPrecio && pedido.items?.some(i=>i.producto===l.codigo && (i.cantPedido??0)>0 && Number.isFinite(Number(i.precio))) ? ()=>onEditarPrecio(l.codigo) : undefined}
          renderEditor={editorPrecio?.producto === l.codigo && lineas.find(x => x.codigo === l.codigo)?.key === l.key ? editorPrecio.render : undefined}
          onCambiar={v => cambiarLinea(l,v)} />)}
        {regalos.map(g => <div key={g.producto} className="flex justify-between gap-2 py-2 text-xs" data-testid="regalo-registrado">
          <span>Regalo · {cantidadTexto(g.producto,g.pedido)}</span><span>{cantidadTexto(g.producto,g.entregado)} entregadas de {g.pedido}</span><strong>$0</strong>
        </div>)}
        <div className="flex flex-wrap justify-between gap-2 py-2 text-xs">
          <span>{lineas.filter(l => l.ahora > 0).length > 0 ? `Por registrar: ${lineas.filter(l=>l.ahora>0).map(l => cantidadTexto(l.codigo,l.ahora)).join(', ')}` : 'Sin unidades nuevas por registrar'}</span>
          <strong>Valor de productos: {formatCurrency(valorEntregado)}</strong>
        </div>
      </div>
      {editorAdicional}
      {(regalosPendientes || regalos.some(g => lineas.some(l=>l.codigo===g.producto && l.pendiente>0))) && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">Este pedido tiene regalos. Para registrar nuevas unidades de ese producto, usa el desglose de Pedidos. <a className="underline" href={`/pedidos?openPedido=${pedido.id}`} target="_blank" rel="noreferrer">Abrir pedido</a>.</p>}
      {precioComparado.porcentaje > 5 && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">
        El total ({formatCurrency(precioComparado.totalActual)}) difiere {precioComparado.porcentaje.toFixed(0)}% del original ({formatCurrency(precioComparado.totalOriginal)}) para las mismas unidades entregadas. Revisa el precio unitario.
        {!isAdmin && ' Contacta a un administrador si necesitas corregirlo.'}
      </p>}

      {!legacy && r.requiereDecision && (
        <fieldset className="mb-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-3" data-testid="decision-pendiente">
          <legend className="px-1 text-sm font-bold text-amber-900">¿Qué pasa con lo que falta?</legend>
          <div className="space-y-2">
            {decisiones.map((d) => (
              <label key={d.valor} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border bg-white p-3">
                <input
                  type="radio"
                  name={`decision-${pedido.id}`}
                  className="mt-1"
                  checked={cuadre.decisionPendiente === d.valor}
                  onChange={() => onUpdateCuadre(pedido.id, { decisionPendiente: d.valor })}
                />
                <span className="text-sm">
                  <b>{d.titulo}</b>
                  <br />
                  <span className="text-xs text-gray-600">{d.detalle}</span>
                </span>
              </label>
            ))}
          </div>
          {!cuadre.decisionPendiente && <p className="mt-2 text-xs text-red-700">Elige una opción para continuar.</p>}
        </fieldset>
      )}

      {r.estado === 'NO_ENTREGADO' && embarquesAbiertos.length > 0 && (
        <div className="mb-3">
          <label className="mb-1 block text-sm font-medium text-gray-700">Reasignar a otro embarque</label>
          <select
            value={cuadre.nuevoEmbarqueId || ''}
            onChange={(e) => onUpdateCuadre(pedido.id, { nuevoEmbarqueId: e.target.value || undefined })}
            className="h-11 w-full rounded-lg border px-3 text-sm"
          >
            <option value="">Sin reasignar (queda pendiente)</option>
            {embarquesAbiertos.map((e) => (
              <option key={e.id} value={e.id}>
                #{e.numero} - {e.trabajador.nombre}
              </option>
            ))}
          </select>
        </div>
      )}

      {(estadoVisible !== 'NO_ENTREGADO' || dinero.yaPagado > 0 || cuadre.pagos.some(p=>p.monto>0)) && (
        <div className="rounded-lg bg-gray-50 p-3" data-testid="panel-dinero">
          <div className="text-sm font-semibold text-gray-700">Dinero de este pedido</div>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between"><dt>Valor del pedido</dt><dd>{formatCurrency(dinero.valorPedido)}</dd></div>
            {dinero.deudaAntes > 0 && (
              <div className="flex flex-wrap justify-between gap-2" data-testid="cuadre-debia-antes"><dt><span>Deuda anterior para el reparto</span><span className="sr-only">{nombre} debía de antes</span></dt><dd>{formatCurrency(dinero.deudaAntes)} en otros pedidos</dd></div>
            )}
            <div className="flex justify-between"><dt>Pagos registrados antes</dt><dd>{formatCurrency(dinero.yaPagado)}</dd></div>
            <div className="flex justify-between"><dt>Por cobrar de lo entregado</dt><dd className="font-semibold">{formatCurrency(deudaRealVisible)}</dd></div>
            <div className="flex justify-between"><dt>{enRuta ? 'Cobro nuevo en el cierre' : 'Recibido (por registrar)'}</dt><dd className="font-semibold">{formatCurrency(dinero.cobrarAhora)}</dd></div>
          </dl>

          {enRuta && (
            <div className="mt-2 rounded-lg bg-blue-50 p-2 text-sm text-blue-900" data-testid="cuadre-recibido-ruta">
              🧾 {repartidor} ya recibió {formatCurrency(enRuta.total)} en la calle por esta entrega.
              {enRuta.abonos.length > 0 && <details className="mt-1">
                <summary className="cursor-pointer font-semibold">Abono a cartera registrado {formatCurrency(enRuta.abonos.reduce((sum,a)=>sum+a.monto,0))}</summary>
                <p>Se abonaron a {enRuta.abonos.map((a) => `#${a.numero}: ${formatCurrency(a.monto)}`).join(', ')}.</p>
                <p>Aplicado a este pedido: {formatCurrency(enRuta.alPedido)}</p>
              </details>}
              {enRuta.saldoFavor > 0 && <> Quedaron {formatCurrency(enRuta.saldoFavor)} a favor de {nombre}.</>}
              <p className="mt-1 text-xs text-blue-800">Escribe abajo solo dinero que no se registró en la hoja.</p>
            </div>
          )}

          {r.estado === 'NO_ENTREGADO' && cuadre.pagos.some(p => p.monto > 0) && <p className="text-red-700 text-sm">El servidor no registra cobros en este cierre cuando no hay entrega nueva. Retira el monto anotado y usa el flujo de cobros existente.</p>}
          {(r.estado !== 'NO_ENTREGADO' && (dinero.saldoPrevio > 0 || dinero.deudaAntes > 0)) || cuadre.pagos.some(p=>p.monto>0) ? <CobroPedidoEditor pagos={cuadre.pagos}
            disabled={r.estado === 'NO_ENTREGADO'} permitirQuitarBorrador={r.estado === 'NO_ENTREGADO'}
            onChange={pagos => onUpdateCuadre(pedido.id,{pagos})}/> : null}

          {dinero.reparto && !estados.cobroNoAplicable && (
            <div className="mt-2 rounded-lg border bg-white p-2 text-sm" data-testid="cuadre-reparto">
              <details><summary className="cursor-pointer font-medium text-gray-700">Abono a cartera previsto {formatCurrency(dinero.reparto.anteriores.reduce((sum,a)=>sum+a.montoAplicado,0)+dinero.reparto.posteriores.reduce((sum,a)=>sum+a.montoAplicado,0))} · se abona del más antiguo al de hoy</summary>
              <ul className="mt-1 space-y-1">
                {dinero.reparto.anteriores.map((a) => <FilaReparto key={a.pedidoId} a={a} />)}
                <FilaReparto
                  a={{ pedidoId: pedido.id, numero: pedido.numero, montoAplicado: dinero.reparto.alPedido, saldoRestante: dinero.queda }}
                  etiqueta="Hoy"
                />
                {dinero.reparto.posteriores.map((a) => <FilaReparto key={a.pedidoId} a={a} />)}
              </ul></details>
              <p>Aplicado a este pedido: {formatCurrency(dinero.reparto.alPedido)} (previsto)</p>
              {dinero.reparto.sobrante > 0 && (
                <p className="mt-1 text-gray-700" data-testid="cuadre-sobrante">Sobran {formatCurrency(dinero.reparto.sobrante)} según el reparto previsto; el sistema vuelve a verificar al guardar.</p>
              )}
              <p className="mt-1 text-xs text-gray-600" data-testid="cuadre-recibido-por">
                🧾 Recibido por {repartidor}{embarqueNumero ? ` · embarque #${embarqueNumero}` : ''} · reparto provisional hasta guardar
              </p>
            </div>
          )}

          {dinero.excede && (
            <p className="mt-2 text-sm font-medium text-red-700" data-testid="cobro-excede">
              El cobro ({formatCurrency(dinero.cobrarAhora)}) es mayor que lo que el cliente debe ({formatCurrency(dinero.saldoPrevio)}).
            </p>
          )}

          <div className={`mt-2 rounded-lg p-2 text-sm font-semibold ${!saldoCubierto || dinero.digitalPorVerificar > 0 || dinero.excede || estados.cobroNoAplicable || pagoReportadoAntes > 0 || pagoDiscrepante || !repartoVerificado ? 'bg-amber-100 text-amber-900' : 'bg-green-100 text-green-800'}`} data-testid="queda-por-cobrar">
            {repartoVerificado || dinero.cobrarAhora === 0 ? <>Saldo pendiente: {formatMontoConciliacion(saldoCubierto ? 0 : saldoMostrado)}{saldoCubierto && saldoMostrado > 0 && <> · Diferencia de redondeo: {formatMontoConciliacion(saldoMostrado)}</>}</> : 'Saldo por verificar: no se pudo consultar el reparto del cobro.'}
            {!estados.cobroNoAplicable && dinero.digitalPorVerificar > 0 && <> · Pago digital por verificar: {formatCurrency(dinero.digitalPorVerificar)}</>}
            {pagoReportadoAntes > 0 && <p className="text-xs font-normal">Pago reportado antes, por verificar: {formatCurrency(pagoReportadoAntes)}</p>}
            {pagoDiscrepante && <p className="text-xs font-normal">Hay un pago discrepante registrado. Revisa la evidencia de cobro.</p>}
            {r.totalFalta > 0 && saldoMostrado > 0 && <p className="text-xs font-normal">Incluye unidades que faltan por entregar.</p>}
            {r.totalFalta > 0 && saldoMostrado === 0 && dinero.cobrarAhora === 0 && dinero.yaPagado >= dinero.valorPedido && <p className="text-xs font-normal">Pago registrado antes. Faltan unidades por entregar; no hay cobro nuevo.</p>}
          </div>
          <p className="mt-1 text-xs text-gray-600">
            Efectivo que debe entregar {repartidor} por este pedido: {formatCurrency(estados.cobroNoAplicable ? enRuta?.efectivo ?? 0 : dinero.efectivoDebeEntregar)}
            {!estados.cobroNoAplicable && dinero.digitalPorVerificar > 0 && <> · cobro digital por verificar: {formatCurrency(dinero.digitalPorVerificar)}</>}
          </p>
        </div>
      )}
    </div>
  )
}
