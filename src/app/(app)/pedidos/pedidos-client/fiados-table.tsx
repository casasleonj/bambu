'use client'

import { useCallback, useMemo, useState } from 'react'
import { buscarDifuso } from '@/lib/busqueda-fuzzy'
import { useShallowSearchParams } from '@/hooks/use-shallow-search-params'
import { getEstadoFiados, resolverLimiteFiados } from '@/lib/pedido-utils'
import { MoneyDisplay } from '@/components/money-display'
import { PedidoClienteDisplay } from '@/components/pedido-cliente-display'
import { filtrarPorPeriodo, PERIODOS, type PeriodoFiltro } from './date-utils'
import { PedidoDocumentLinks, type AccesoDocumentosPedido } from './pedido-document-links'
import { useParametroConsulta } from './use-consulta-contexto'
import { FiadosActoresDetalle } from './fiados-actores-detalle'
import { coincideEntregadoPor, ENTREGO_SIN_IDENTIFICAR, opcionesEntregadoPor } from './fiados-actores-vista'
import { ConciliacionesLista } from './conciliaciones-lista'
import { ConciliarFiadoDialog } from './conciliar-fiado-dialog'
import { TrasladarFiadoDialog } from './trasladar-fiado-dialog'
import { RenovarPromesaDialog } from './renovar-promesa-dialog'
import { TrasladadosLista, useTrasladados } from './trasladados-lista'
import type { Pedido, Cliente } from './types'
import { claveGrupoDeuda, grupoDesdeParametro } from '@/lib/fiados-cobro'

export function diasFiadoDesde(fecha: Date): number {
  return Math.floor((Date.now() - fecha.getTime()) / 86400000)
}
/** Suma exacta (en centavos) de las filas que se ven: mismas filas, mismos filtros (#613). #1039: una fila es una
 *  deuda (un negocio, o lo pedido sin negocio); `clientes` cuenta personas distintas. */
export function resumenFiados(rows: Array<{ deuda: number; pedidos: unknown[]; clienteId?: string }>) {
  const centavos = rows.reduce((s, r) => s + Math.round(r.deuda * 100), 0)
  const clientes = new Set<unknown>(rows.map(r => r.clienteId ?? r)).size
  return { total: centavos / 100, deudas: rows.length, clientes, pedidos: rows.reduce((s, r) => s + r.pedidos.length, 0) }
}
export interface FiadoRow {
  /** #1039: cliente + negocio (vacío si es lo pedido sin negocio). Identifica la fila y su cobro. */
  grupoKey: string
  clienteId: string; nombreCli: string; apellidoCli?: string | null; telefonoCli: string
  negocioId?: string | null; nombreNegocioCli?: string | null; pedidos: Pedido[]; deuda: number; antigua: Date
  /** #1039: lo que debe el titular sumando todas sus filas visibles, y en cuántas filas (grupos) está. */
  deudaTitular: number; gruposTitular: number
}
/** #1039: nombre del grupo para el cobro: el negocio; o la persona, con «(sin negocio)» solo si también debe en un negocio. */
export function etiquetaGrupo(row: Pick<FiadoRow, 'negocioId' | 'nombreNegocioCli' | 'nombreCli' | 'apellidoCli' | 'gruposTitular'>): string {
  const persona = [row.nombreCli, row.apellidoCli].filter(Boolean).join(' ')
  return row.negocioId ? (row.nombreNegocioCli || 'Negocio') : row.gruposTitular > 1 ? `${persona} (sin negocio)` : persona
}
/** #1039: la fila coincide con el enlace (cliente y, si viene, su negocio o «sin negocio»). */
export function coincideGrupoSolicitado(row: Pick<FiadoRow, 'clienteId' | 'negocioId'>, clienteId: string | null, negocio: string | null): boolean {
  if (!clienteId) return true
  if (row.clienteId !== clienteId) return false
  const grupo = grupoDesdeParametro(negocio)
  return !grupo || (row.negocioId ?? null) === grupo.negocioId
}
/** Filas de la consulta de Fiados: una por grupo de deuda (#1039: cada negocio, y lo pedido sin negocio), solo deuda
 *  exigible de lo entregado. Fuente única del total (#613, #781). */
/** El saldo exigible permanece intacto para cobro y límites. El legado sin clasificación sigue visible. */
export function importeFiadoVisible(p: Pedido): number {
  return p.corteOperativo ? p.corteOperativo.fiado + p.corteOperativo.sinClasificar
    : p.exigible ?? (p.estadoEntrega === 'ENTREGADO' ? Number(p.saldo) : 0)
}
/** #1002: pedidos de la fila cuya deuda no se pudo clasificar (se muestra «por clasificar» en texto plano). */
export function pedidosPorClasificar(row: Pick<FiadoRow, 'pedidos'>): number {
  return row.pedidos.filter(p => (p.corteOperativo?.sinClasificar ?? 0) > 0).length
}
/** #1001: el cliente «tiene cartera» si figura en la pestaña Fiados (misma fuente y mismas filas). */
export function clienteTieneCartera(pedidosFiados: Pedido[], clienteId: string): boolean {
  return filasFiados(pedidosFiados, 'todos').some(row => row.clienteId === clienteId)
}
/** `entregadoPor` (#614) filtra PEDIDOS antes de agrupar: la deuda de otra persona nunca se traslada. */
export function filasFiados(pedidos: Pedido[], periodo: PeriodoFiltro, entregadoPor = ''): FiadoRow[] {
  const grouped = new Map<string, FiadoRow>()
  for (const p of filtrarPorPeriodo(pedidos, periodo)) {
    if (!coincideEntregadoPor(p, entregadoPor)) continue
    if (['ANULADO', 'CANCELADO'].includes(p.estadoEntrega) || importeFiadoVisible(p) <= 0 || p.clienteId === 'CONSUMIDOR_FINAL') continue
    const grupoKey = claveGrupoDeuda(p.clienteId, p.negocioId)
    const row = grouped.get(grupoKey)
    if (row) { row.pedidos.push(p); row.deuda += importeFiadoVisible(p); if (new Date(p.fecha) < row.antigua) row.antigua = new Date(p.fecha) }
    else grouped.set(grupoKey, { grupoKey, clienteId: p.clienteId, nombreCli: p.nombreCli, apellidoCli: p.apellidoCli,
      telefonoCli: p.telefonoCli, negocioId: p.negocioId ?? null, nombreNegocioCli: p.negocioId ? p.nombreNegocioCli : null,
      pedidos: [p], deuda: importeFiadoVisible(p), antigua: new Date(p.fecha), deudaTitular: 0, gruposTitular: 0 })
  }
  const filas = [...grouped.values()]
  const titulares = new Map<string, { centavos: number; grupos: number }>()
  for (const f of filas) {
    const t = titulares.get(f.clienteId) ?? { centavos: 0, grupos: 0 }
    titulares.set(f.clienteId, { centavos: t.centavos + Math.round(f.deuda * 100), grupos: t.grupos + 1 })
  }
  for (const f of filas) {
    const t = titulares.get(f.clienteId)!
    f.deudaTitular = t.centavos / 100
    f.gruposTitular = t.grupos
  }
  return filas
}
interface Props extends AccesoDocumentosPedido {
  clientes: Cliente[]
  limiteGlobal?: number
  pedidos: Pedido[]
  loading: boolean
  refetching?: boolean
  error: string | null
  activeTab: 'hoy' | 'fiados' | 'alertas'
  onPedidosChange?: () => void
  onCobrar?: (cliente: { id: string; nombre: string; negocioId: string | null; nombreNegocio: string | null; etiqueta: string }) => void
}

export function FiadosTable({ clientes, limiteGlobal, pedidos, loading, refetching, error, onPedidosChange, onCobrar,
  userRole, onOpenPedido, onOpenFactura }: Props) {
  const params = useShallowSearchParams()
  const [periodo, setPeriodo] = useParametroConsulta<PeriodoFiltro>('fiadosPeriodo', 'todos', PERIODOS.map(p => p.key))
  const [search, setSearch] = useParametroConsulta<string>('fiadosBuscar', '')
  const [min, setMin] = useParametroConsulta<string>('fiadosMin', '')
  const [max, setMax] = useParametroConsulta<string>('fiadosMax', '')
  const [entregadoPor, setEntregadoPor] = useParametroConsulta<string>('fiadosEntrego', '')
  const [dias, setDias] = useParametroConsulta<string>('fiadosDias', 'todos', ['todos', '0-7', '8-30', '30+'])
  const [expandido, setExpandido] = useParametroConsulta<string>('fiadosExpandido', '')
  // clienteId legacy solo aparece en enlaces directos: el cambio de pestaña
  // guarda el cliente de Pedidos en pedidosCliente antes de salir de esa vista.
  const clienteSolicitado = params.get('fiadosCliente') || params.get('clienteId')
  // #1039: el enlace desde un pedido puede pedir solo el grupo de ese pedido (su negocio, o «sin negocio»).
  const negocioSolicitado = clienteSolicitado ? params.get('fiadosNegocio') : null
  // #865: la conversión agregada a deuda de trabajador está desactivada hasta el traslado por pedido.
  const [avisoConvertir, setAvisoConvertir] = useState('')
  const [trasladando, setTrasladando] = useState<Pedido | null>(null)
  const [conciliando, setConciliando] = useState<Pedido | null>(null)
  const [renovando, setRenovando] = useState<Pedido | null>(null)
  const mostrarAviso = useCallback((el: HTMLDivElement | null) => { el?.scrollIntoView?.({ block: 'center' }) }, [])
  const puedeCobrar = userRole === 'ADMIN' || userRole === 'ASISTENTE'
  const [vista, setVista] = useParametroConsulta<string>('fiadosVista', 'cobrar', ['cobrar', 'trasladados', 'conciliaciones'])
  const trasladados = useTrasladados(puedeCobrar)
  const verTrasladados = puedeCobrar && vista === 'trasladados'
  const puedeLeerConciliaciones = userRole === 'ADMIN' || userRole === 'CONTADOR'
  const verConciliaciones = puedeLeerConciliaciones && vista === 'conciliaciones'
  const verCobrar = !verTrasladados && !verConciliaciones

  const rows = useMemo(() => filasFiados(pedidos, periodo, entregadoPor), [pedidos, periodo, entregadoPor])
  // Opciones de todo el universo con deuda (no del filtrado) para poder cambiar de persona sin perderlas.
  const opciones = useMemo(() => opcionesEntregadoPor(pedidos.filter(p => !['ANULADO', 'CANCELADO'].includes(p.estadoEntrega) && importeFiadoVisible(p) > 0)), [pedidos])
  const personaFiltro = opciones.personas.find(x => x.id === entregadoPor)
  const actoresFallaron = pedidos.some(p => p.actoresError)
  // Primero aplicar ámbito financiero y filtros; después ordenar por coincidencia.
  // Los importes se calculan sobre los mismos deudores visibles, sin modificar deuda.
  const elegibles = rows.filter(row => {
    const edad = diasFiadoDesde(row.antigua)
    return coincideGrupoSolicitado(row, clienteSolicitado, negocioSolicitado)
      && (!min || row.deuda >= Number(min)) && (!max || row.deuda <= Number(max))
      && (dias === 'todos' || dias === '0-7' && edad <= 7 || dias === '8-30' && edad > 7 && edad <= 30 || dias === '30+' && edad > 30)
  })
  const filtrados = buscarDifuso(elegibles, search, (row) => ({
    textos: [row.nombreCli, row.apellidoCli, row.nombreNegocioCli],
    pesosTexto: [3, 3, 2],
    telefonos: [row.telefonoCli],
  }), (row) => row.grupoKey)
  const hayFiltros = periodo !== 'todos' || Boolean(search || min || max || clienteSolicitado || entregadoPor) || dias !== 'todos'
  const limpiar = () => params.set({ fiadosPeriodo: undefined, fiadosBuscar: undefined, fiadosMin: undefined,
    fiadosMax: undefined, fiadosDias: undefined, fiadosEntrego: undefined, fiadosCliente: undefined, fiadosNegocio: undefined, clienteId: undefined }, { history: 'replace' })
  const limiteBadge = (row: FiadoRow) => {
    const cliente = clientes.find(c => c.id === row.clienteId)
    const limite = resolverLimiteFiados(cliente ?? {}, limiteGlobal == null ? null : String(limiteGlobal))
    const todos = pedidos.filter(p => p.clienteId === row.clienteId && (p.exigible ?? (p.estadoEntrega === 'ENTREGADO' ? Number(p.saldo) : 0)) > 0)
    const estado = getEstadoFiados(todos.map(p => ({ id: p.id, numero: p.numero, saldo: p.exigible ?? Number(p.saldo) })), limite)
    const color = estado.nivel === 'limite' ? 'bg-red-100 text-red-700' : estado.nivel === 'cerca' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-600'
    return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${color}`} title="Pedidos con deuda exigible de todas las fechas / límite configurado">{estado.count}/{estado.limite} fiados en total</span>
  }
  // #1039: cuando la persona debe en más de una fila, cada una lo dice y muestra el total del titular.
  const grupoTitular = (row: FiadoRow) => row.gruposTitular > 1 && <p className="text-xs text-gray-600">
    {!row.negocioId && <span className="mr-1 rounded-full border bg-gray-100 px-2 py-0.5">Sin negocio</span>}
    {[row.nombreCli, row.apellidoCli].filter(Boolean).join(' ')} debe en total <MoneyDisplay value={row.deudaTitular} userRole={userRole} /> en {row.gruposTitular} grupos
  </p>
  const detalle = (row: FiadoRow) => <div className="space-y-3 rounded-lg bg-gray-50 p-3">
    {[...row.pedidos].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.numero - b.numero).map(p => <div key={p.id} className="border-b py-2 last:border-0">
      <p className="text-sm font-medium">Pedido #{p.numero} · {new Date(p.fecha).toLocaleDateString('es-CO', { timeZone: 'America/Bogota' })}</p>
      <p className="text-sm text-gray-600">Fiado en consulta <MoneyDisplay value={p.corteOperativo?.fiado ?? importeFiadoVisible(p)} userRole={userRole} />{Boolean(p.corteOperativo?.sinClasificar) && <> · Por clasificar <MoneyDisplay value={p.corteOperativo!.sinClasificar} userRole={userRole} /></>} · Saldo del pedido <MoneyDisplay value={Number(p.saldo)} userRole={userRole} /> · Total <MoneyDisplay value={Number(p.total)} userRole={userRole} /></p>
      <p className="text-sm text-gray-600">Pagado <MoneyDisplay value={Number(p.totalPagado)} userRole={userRole} /> · {p.estadoEntrega === 'ENTREGADO' ? 'Entrega completa' : 'Entrega parcial'}</p>
      {puedeCobrar && p.promesaPagoFecha && p.estadoEntrega === 'ENTREGADO' && importeFiadoVisible(p) > 0 && new Date(p.promesaPagoFecha).getTime() < Date.now() && <button type="button" className="mt-2 mr-2 min-h-11 rounded-lg border border-blue-300 px-3 text-sm text-blue-700" onClick={() => setRenovando(p)}>Renovar promesa</button>}
      {puedeCobrar && p.trasladoDisponible && p.versionTraslado && importeFiadoVisible(p) > 0 && <button type="button" className="mt-2 min-h-11 rounded-lg border border-red-300 px-3 text-sm text-red-700" onClick={() => setTrasladando(p)}>Trasladar a trabajador</button>}
      {userRole === 'ADMIN' && p.factura?.id && p.estadoEntrega === 'ENTREGADO' && importeFiadoVisible(p) > 0 && <button type="button" className="mt-2 mr-2 min-h-11 rounded-lg border border-blue-300 px-3 text-sm text-blue-700" onClick={() => setConciliando(p)}>Conciliar</button>}
      <FiadosActoresDetalle p={p} userRole={userRole ?? undefined} />
      <PedidoDocumentLinks pedidoId={p.id} numero={p.numero} facturaId={p.factura?.id} facturaNumero={p.factura?.numero}
        userRole={userRole} onOpenPedido={onOpenPedido} onOpenFactura={onOpenFactura} />
    </div>)}
  </div>
  const acciones = (row: FiadoRow) => <div className="flex flex-wrap gap-2">
    <button type="button" className="min-h-11 rounded-lg border px-3 text-sm text-blue-700" aria-expanded={expandido === row.grupoKey}
      onClick={() => setExpandido(expandido === row.grupoKey ? '' : row.grupoKey)}>{expandido === row.grupoKey ? 'Ocultar' : 'Ver pedidos'}</button>
    {puedeCobrar && <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm text-white" onClick={() => onCobrar?.({ id: row.clienteId, nombre: row.nombreCli, negocioId: row.negocioId ?? null, nombreNegocio: row.nombreNegocioCli ?? null, etiqueta: etiquetaGrupo(row) })}>Registrar pago</button>}
    {puedeCobrar && <button type="button" aria-disabled="true" aria-describedby={avisoConvertir === row.grupoKey ? `convertir-aviso-${row.grupoKey}` : undefined}
      className="min-h-11 rounded-lg border border-dashed border-gray-400 bg-gray-200 px-3 text-sm text-gray-600" onClick={() => setAvisoConvertir(row.grupoKey)}>Convertir</button>}
    {puedeCobrar && avisoConvertir === row.grupoKey && <div id={`convertir-aviso-${row.grupoKey}`} ref={mostrarAviso} role="status" className="w-full rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p><strong>Convertir no está disponible por ahora.</strong> Para pasar un fiado a un trabajador hay que elegir un pedido concreto y su responsable; esa opción está en desarrollo. El saldo del cliente no cambió. Mientras tanto puedes registrar el pago o consultar quién entregó cada pedido en «Ver pedidos».</p>
      <button type="button" className="mt-2 min-h-11 rounded-lg border border-amber-400 bg-white px-4" onClick={() => setAvisoConvertir('')}>Entendido</button>
    </div>}
  </div>
  return <section className="space-y-4" aria-label="Consulta de Fiados">
    {userRole === 'ADMIN' && conciliando?.factura?.id && <ConciliarFiadoDialog key={conciliando.factura.id} facturaId={conciliando.factura.id} facturaNumero={conciliando.factura.numero ?? conciliando.numero}
      onClose={() => setConciliando(null)} onCambio={() => onPedidosChange?.()} />}
    {trasladando && <TrasladarFiadoDialog pedido={trasladando} monto={importeFiadoVisible(trasladando)} userRole={userRole}
      onClose={() => setTrasladando(null)} onCambio={() => onPedidosChange?.()} />}
    {renovando && <RenovarPromesaDialog pedido={renovando} onClose={() => setRenovando(null)} onCambio={() => onPedidosChange?.()} />}
    <div className="rounded-xl border border-red-200 bg-red-50 p-4"><h2 className="text-lg font-bold text-red-900">Control de Fiados</h2>
      <p className="mt-1 text-sm text-red-800">Consulta lo entregado y pendiente de pago: una fila por negocio, y otra para lo que la persona pide sin negocio. Cada fila se cobra aparte. Incluye entregas parciales; la mercancía pendiente de entrega no se cobra aquí.</p>
      <p className="mt-1 text-sm text-red-700">Todas las fechas por defecto. Este período es independiente del filtro de Pedidos.</p>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="Período de Fiados">{PERIODOS.map(p => <button key={p.key} type="button" aria-pressed={periodo === p.key}
        className={`min-h-11 rounded-lg border px-3 text-sm ${periodo === p.key ? 'border-red-600 bg-red-600 text-white' : 'border-red-200 bg-white text-red-700'}`}
        onClick={() => setPeriodo(p.key)}>{p.label}</button>)}</div>
    </div>
    {(puedeCobrar || puedeLeerConciliaciones) && <div className="flex flex-wrap gap-2" role="group" aria-label="Vista de Fiados">
      <button type="button" aria-pressed={verCobrar} className={`min-h-11 rounded-lg border px-3 text-sm ${verCobrar ? 'border-blue-600 bg-blue-600 text-white' : 'bg-white text-blue-700'}`} onClick={() => setVista('cobrar')}>Por cobrar</button>
      {puedeCobrar && <button type="button" aria-pressed={verTrasladados} className={`min-h-11 rounded-lg border px-3 text-sm ${verTrasladados ? 'border-blue-600 bg-blue-600 text-white' : 'bg-white text-blue-700'}`} onClick={() => setVista('trasladados')}>Trasladados{trasladados.items.length > 0 && ` · ${trasladados.items.length}`}</button>}
      {puedeLeerConciliaciones && <button type="button" aria-pressed={verConciliaciones} className={"min-h-11 rounded-lg border px-3 text-sm " + (verConciliaciones ? "border-blue-600 bg-blue-600 text-white" : "bg-white text-blue-700")} onClick={() => setVista("conciliaciones")}>Conciliaciones</button>}
    </div>}
    {verConciliaciones ? <ConciliacionesLista userRole={userRole} onOpenFactura={onOpenFactura} /> : verTrasladados ? <TrasladadosLista estado={trasladados} /> : <>
    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p>{pedidos.length ? 'No se pudo actualizar. Se conservan los datos anteriores.' : 'No se pudieron cargar los fiados. No podemos confirmar si hay deudas.'}</p>
      <button className="min-h-11 px-3 font-medium underline" onClick={onPedidosChange}>Reintentar</button>
    </div>}
    {actoresFallaron && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <p><b>No pudimos cargar quién entregó y cobró.</b> Los saldos siguen vigentes y puede seguir cobrando.</p>
      <button className="min-h-11 rounded-lg border bg-white px-3 font-medium" onClick={onPedidosChange}>Reintentar</button></div>}
    {refetching && <p role="status" className="text-sm text-gray-500">Actualizando fiados…</p>}
    <div className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2 lg:grid-cols-6">
      <label className="text-xs font-medium text-gray-600">Entregado por<select aria-label="Entregado por" value={entregadoPor} onChange={e => setEntregadoPor(e.target.value)} className={`mt-1 min-h-11 w-full rounded-lg border p-2 text-sm ${entregadoPor ? 'border-red-500 ring-2 ring-red-100' : ''}`}>
        <option value="">Todos</option>
        {opciones.personas.map(x => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        {opciones.haySinIdentificar && <option value={ENTREGO_SIN_IDENTIFICAR}>Sin identificar</option>}
        {entregadoPor && entregadoPor !== ENTREGO_SIN_IDENTIFICAR && !personaFiltro && <option value={entregadoPor}>Persona sin deudas en consulta</option>}</select></label>
      <label className="text-xs font-medium text-gray-600 sm:col-span-2 lg:col-span-2">Buscar cliente<input aria-label="Buscar cliente" placeholder="Buscar cliente..." value={search} onChange={e => setSearch(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm" /></label>
      <label className="text-xs font-medium text-gray-600">Deuda mínima<input type="number" min="0" placeholder="Deuda min" value={min} onChange={e => setMin(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm" /></label>
      <label className="text-xs font-medium text-gray-600">Deuda máxima<input type="number" min="0" placeholder="Deuda max" value={max} onChange={e => setMax(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm" /></label>
      <label className="text-xs font-medium text-gray-600">Antigüedad<select value={dias} onChange={e => setDias(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm"><option value="todos">Todos los días</option><option value="0-7">0–7 días</option><option value="8-30">8–30 días</option><option value="30+">Más de 30 días</option></select></label>
      {hayFiltros && <button className="min-h-11 text-sm text-blue-700 underline" onClick={limpiar}>Limpiar filtros</button>}
    </div>
    {!(loading && !pedidos.length) && !(error && !pedidos.length) && (() => {
      const r = resumenFiados(filtrados)
      const etiquetaPeriodo = PERIODOS.find(p => p.key === periodo)?.label ?? ''
      return <div className={`rounded-xl border border-red-200 bg-red-50 p-4 ${refetching ? 'opacity-60' : ''}`} data-testid="fiados-total" aria-busy={Boolean(refetching)}>
        <p className="text-xs font-medium text-red-800">Deuda pendiente{hayFiltros ? ' (según los filtros)' : ''}{entregadoPor && ` · entregada por ${entregadoPor === ENTREGO_SIN_IDENTIFICAR ? 'persona sin identificar' : personaFiltro?.nombre ?? 'la persona elegida'}`}</p>
        <p className="text-2xl font-bold text-red-700"><MoneyDisplay value={r.total} userRole={userRole} /> <span className="text-sm font-normal text-red-800">· {r.deudas} deuda{r.deudas === 1 ? '' : 's'} de {r.clientes} cliente{r.clientes === 1 ? '' : 's'} · {r.pedidos} pedido{r.pedidos === 1 ? '' : 's'}</span></p>
        <p className="mt-1 text-xs text-red-800">{periodo === 'todos'
          ? 'Pedidos entregados de todas las fechas con saldo pendiente hoy.'
          : `Pedidos entregados del período «${etiquetaPeriodo}» con saldo pendiente hoy.`} No incluye lo aún no entregado.{entregadoPor && ' Los totales de cada persona pueden coincidir en pedidos compartidos: no se suman entre sí.'}</p>
      </div>
    })()}
    {loading && !pedidos.length ? <p role="status" className="rounded-xl border bg-white p-8 text-center">Cargando fiados…</p>
      : error && !pedidos.length ? null : filtrados.length === 0 ? <div className="rounded-xl border bg-white p-8 text-center">
        <h3 className="font-semibold">{hayFiltros ? 'Sin resultados con estos filtros' : 'No hay deuda pendiente de pedidos entregados'}</h3>
        <p className="mt-2 text-sm text-gray-500">{hayFiltros ? 'Revisa la búsqueda y los filtros. Puede haber otros fiados fuera de esta consulta.' : 'Los pedidos sin entregar se consultan en Pedidos.'}</p>
        {hayFiltros && <button className="mt-3 min-h-11 text-blue-700 underline" onClick={limpiar}>Limpiar filtros</button>}
      </div> : <div className="rounded-xl border bg-white p-4">
        <p className="mb-3 text-sm font-semibold">{filtrados.length} deuda{filtrados.length === 1 ? '' : 's'} de pedidos entregados{periodo !== 'todos' ? ' en el período elegido' : ''}</p>
        <div className="hidden overflow-x-auto md:block" data-testid="fiados-desktop"><table className="w-full text-sm"><thead><tr className="border-b bg-gray-50 text-left text-gray-600"><th className="p-3">Cliente</th><th className="p-3">{periodo === 'todos' ? 'Deuda total' : 'Deuda en el período'}</th><th className="p-3">Pedidos</th><th className="p-3">Días fiado</th><th className="p-3">Acción</th></tr></thead>
          {filtrados.map(row => <tbody key={row.grupoKey}><tr className="border-b"><td className="p-3"><PedidoClienteDisplay {...row} variant="row" showBadge />{grupoTitular(row)}<small className="text-gray-500">{row.telefonoCli}</small></td><td className="p-3 font-bold text-red-600"><MoneyDisplay value={row.deuda} userRole={userRole} /></td><td className="p-3">{row.pedidos.length} en consulta{pedidosPorClasificar(row) > 0 && <>, {pedidosPorClasificar(row)} por clasificar</>}<div>{limiteBadge(row)}</div></td><td className="p-3">{diasFiadoDesde(row.antigua)}</td><td className="p-3">{acciones(row)}</td></tr>{expandido === row.grupoKey && <tr><td colSpan={5} className="p-3">{detalle(row)}</td></tr>}</tbody>)}
        </table></div>
        <div className="space-y-4 md:hidden" data-testid="fiados-mobile">{filtrados.map(row => <article key={row.grupoKey} className="space-y-3 border-b pb-4 last:border-0"><div className="flex justify-between gap-2"><div><PedidoClienteDisplay {...row} variant="row" showBadge />{grupoTitular(row)}<small className="text-gray-500">{row.telefonoCli}</small></div><strong className="text-red-600"><MoneyDisplay value={row.deuda} userRole={userRole} /></strong></div><p className="text-sm text-gray-600">{row.pedidos.length} pedidos{pedidosPorClasificar(row) > 0 && <>, {pedidosPorClasificar(row)} por clasificar</>} · {diasFiadoDesde(row.antigua)} días</p>{limiteBadge(row)}{acciones(row)}{expandido === row.grupoKey && detalle(row)}</article>)}</div>
      </div>}
    </>}
  </section>
}
