'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { mostrarDiaColombia } from '@/lib/fecha-local'
import type { UnidadesReparto } from '@/lib/comision-repartidor-calculo'
import type { ReferenciaHistorialComision } from '@/lib/nomina-historial-comisiones'
import { conceptoComision, importeComision, instanteComision, leerDetalle, medioComision, useLecturaComisiones,
  type DetalleComision, type JornadaComision } from './historial-datos'

const productos = { agua: '💧 Paca agua', hielo: '🧊 Paca hielo', botellon: '🫙 Botellón' }
const nombresProducto: Record<string, string> = { PACA_AGUA: productos.agua, PACA_HIELO: productos.hielo, BOTELLON: productos.botellon }
const nombreProducto = (v: string): string => nombresProducto[v] ?? v
const claves = ['agua', 'hielo', 'botellon'] as const
const cantidades = (u: UnidadesReparto) => claves.filter(k => u[k] !== 0).map(k => `${u[k]} ${productos[k]}`).join(' · ') || 'Sin unidades registradas'

function Aviso({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{children}</div>
}

type LineaTrabajo = { id: string; producto: string; unidades: number; tarifa: number | null; importe: number; fuente?: string }
function Productos({ lineas }: { lineas: LineaTrabajo[] }) {
  return <div className="overflow-x-auto rounded-lg border border-stone-200">
    <table className="w-full text-xs sm:text-sm"><caption className="sr-only">Cantidades, tarifa por unidad e importe del trabajo seleccionado</caption>
      <thead className="bg-stone-100 text-slate-600"><tr><th className="p-2 text-left">Producto</th><th className="p-2 text-right">Unidades</th><th className="p-2 text-right">Tarifa/un.</th><th className="p-2 text-right">Subtotal</th></tr></thead>
      <tbody>{lineas.map(l => <tr key={l.id} className="border-t border-stone-200"><th className="p-2 text-left font-medium">{l.producto}{l.fuente && <span className="block text-xs font-normal text-slate-500">{l.fuente}</span>}</th><td className="p-2 text-right">{l.unidades}</td><td className="p-2 text-right">{importeComision(l.tarifa)}</td><td className="p-2 text-right font-semibold whitespace-nowrap">{importeComision(l.importe)}</td></tr>)}</tbody>
    </table>
  </div>
}

function Referencia({ referencia, id, tipo }: { referencia?: ReferenciaHistorialComision; id: string; tipo: string }) {
  const texto = `${tipo} ${referencia?.numero != null ? `#${referencia.numero}` : id}`
  return <div className="min-w-0 break-words">
    {referencia?.disponible && referencia.href ? <a className="inline-block py-2 text-blue-700 underline" href={referencia.href} target="_blank" rel="noopener noreferrer">{texto} ↗<span className="sr-only"> (abre otra pestaña)</span></a> : <span className="font-medium">{texto}</span>}
    {referencia && !referencia.disponible && <p className="text-xs text-amber-800">Fuente actual no disponible. Se conserva la referencia histórica.</p>}
    <p className="text-xs text-slate-500 break-all">ID: {id}</p>
  </div>
}

function Trabajo({ detalle, pagoId, actual }: { detalle: DetalleComision; pagoId: string; actual: boolean }) {
  const registro = detalle.evidenciasAlRegistrar.find(e => e.pagoId === pagoId)
  const evidencia = registro?.evidencia
  const referencia = (tipo: ReferenciaHistorialComision['tipo'], id: string) => detalle.referencias.find(r => r.tipo === tipo && r.id === id)
  const trabajo = detalle.trabajo
  if (!actual && !evidencia) return <Aviso><b>Evidencia al registrar: No verificable.</b><p>Este pago no conserva un desglose interpretable. El desembolso sigue visible; no se conoce un saldo a partir de esta ausencia.</p></Aviso>
  if (actual && (!trabajo || !trabajo.hayFuentes)) return <Aviso><b>Cálculo actual: No verificable.</b><p>No hay fuentes actuales suficientes para respaldar un desglose. Esto no equivale a cero.</p></Aviso>
  const lineas: LineaTrabajo[] = []
  let total: number | null = null
  let fuentes: React.ReactNode = null
  let produccion = false
  if (!actual && evidencia?.detalle.tipo === 'REPARTO') {
    const e = evidencia.detalle
    for (const k of claves) if (e.unidades[k] !== 0 || e.importesCentavos[k] !== 0) lineas.push({ id: k, producto: productos[k], unidades: e.unidades[k], tarifa: e.tarifasCentavos[k] / 100, importe: e.importesCentavos[k] / 100 })
    total = evidencia.totalCentavos / 100
    fuentes = e.fuentes.map(f => <div key={`${f.origen}:${f.id}`} className="space-y-2 border-b py-3 last:border-0">
      <Referencia referencia={referencia(f.origen === 'SIN_EMBARQUE' ? 'PEDIDO' : 'EMBARQUE', f.id)} id={f.id} tipo={f.origen === 'SIN_EMBARQUE' ? 'Pedido' : 'Embarque'} />
      <p className="text-sm">{cantidades(f.unidades)}</p>
      {(f.pedidos ?? []).filter(p => f.origen !== 'SIN_EMBARQUE' || p.id !== f.id).map(p => <div key={p.id} className="ml-3 border-l pl-3"><Referencia referencia={referencia('PEDIDO', p.id)} id={p.id} tipo="Pedido" /><p className="text-xs">{cantidades(p.unidades)} · {p.detalle === 'POR_DIA' ? 'Detalle por día' : 'Detalle histórico limitado'}</p></div>)}
      {f.sinPedido && claves.some(k => f.sinPedido![k] > 0) && <p className="text-xs">Sin pedido asociado: {cantidades(f.sinPedido)}</p>}
    </div>)
  } else if (!actual && evidencia?.detalle.tipo === 'PRODUCCION') {
    produccion = true
    total = evidencia.totalCentavos / 100
    for (const r of evidencia.detalle.registros) for (const item of r.items) lineas.push({ id: item.id, producto: nombreProducto(item.producto), unidades: item.unidades, tarifa: item.tarifaImplicitaCentavos === null ? null : item.tarifaImplicitaCentavos / 100, importe: item.importeCentavos / 100, fuente: `Turno ${r.turno}` })
    fuentes = evidencia.detalle.registros.map(r => <details key={r.id} className="border-b py-2"><summary className="cursor-pointer py-2 text-sm font-medium">Registro {r.id} · turno {r.turno}</summary><Referencia referencia={referencia('PRODUCCION', r.id)} id={r.id} tipo="Producción" /><p className="text-sm">Comisión del registro: {importeComision(r.totalCentavos / 100)}</p>{r.items.map(i => <p key={i.id} className="py-1 text-xs break-words">{nombreProducto(i.producto)}: {i.unidades} unidades · {importeComision(i.importeCentavos / 100)} · ítem {i.id}</p>)}</details>)
  } else if (actual && trabajo?.tipo === 'REPARTO') {
    const c = trabajo.calculo
    const u = { agua: c.entregasAgua, hielo: c.entregasHielo, botellon: c.entregasBotellon }
    const m = { agua: c.comAgua, hielo: c.comHielo, botellon: c.comBotellon }
    for (const k of claves) if (u[k] !== 0 || m[k] !== 0) lineas.push({ id: k, producto: productos[k], unidades: u[k], tarifa: c.tarifas[k], importe: m[k] })
    total = c.total
    fuentes = <>{c.revisiones.length > 0 && <Aviso>Hay fuentes por conciliar. Este cálculo actual no acredita el importe histórico ni un saldo.</Aviso>}{c.fuentes.map(f => <div key={`${f.origen}:${f.id}`} className="border-b py-3 last:border-0"><a href={f.href} target="_blank" rel="noopener noreferrer" className="inline-block py-2 text-blue-700 underline">{f.origen === 'SIN_EMBARQUE' ? 'Pedido' : 'Embarque'} {f.numero != null ? `#${f.numero}` : f.id} ↗<span className="sr-only"> (abre otra pestaña)</span></a><p className="text-sm">{cantidades(f.unidades)}</p>{f.pedidos?.map(p => <div key={p.id} className="mt-2 border-l pl-3"><a href={p.href} target="_blank" rel="noopener noreferrer" className="inline-block py-2 text-sm text-blue-700 underline">Pedido #{p.numero} ↗<span className="sr-only"> (abre otra pestaña)</span></a><p className="text-xs">{cantidades(p.unidades)} · creado {mostrarDiaColombia(p.creadoDia)}</p>{p.dias?.filter(d => d.propia).map(d => <p key={d.dia} className="text-xs">Entrega {mostrarDiaColombia(d.dia)}: {cantidades(d.unidades)}</p>)}</div>)}</div>)}</>
  } else if (actual && trabajo?.tipo === 'PRODUCCION') {
    produccion = true
    total = trabajo.totalRegistrado
    for (const r of trabajo.registros) for (const i of r.items) lineas.push({ id: i.id, producto: nombreProducto(i.producto), unidades: i.unidades, tarifa: i.tarifaImplicita, importe: i.importe, fuente: `Turno ${r.turno}` })
    fuentes = trabajo.registros.map(r => <details key={r.id} className="border-b py-2"><summary className="cursor-pointer py-2 text-sm font-medium">Registro {r.id} · turno {r.turno}</summary><p className="text-xs">Fecha: {mostrarDiaColombia(r.fecha)} · {importeComision(r.importe)}</p>{r.items.map(i => <p key={i.id} className="text-xs py-1">{nombreProducto(i.producto)}: {i.unidades} unidades · {importeComision(i.importe)} · ítem {i.id}</p>)}</details>)
  }
  return <div className="space-y-3">
    {actual ? <Aviso>Lectura de las fuentes disponibles ahora. Puede diferir de la evidencia original por cambios posteriores. No modifica el dinero pagado ni determina un saldo.</Aviso> : <Aviso>Evidencia guardada al registrar este pago: trabajo acumulado de la jornada, no unidades asignadas al desembolso. No acredita por sí sola la vigencia histórica de la tarifa.</Aviso>}
    {!actual && registro?.estado === 'REGISTRADA_CON_DIFERENCIAS' && <Aviso><b>La evidencia tiene diferencias.</b> Se muestran los valores conservados, sin corregirlos ni atribuirles un saldo.</Aviso>}
    {produccion && <p className="text-xs text-slate-500">Tarifa implícita: cociente exacto del importe del ítem guardado entre sus unidades; no certifica una tarifa contractual histórica. Si no puede respaldarse, figura «No verificable».</p>}
    {lineas.length ? <Productos lineas={lineas} /> : <p className="text-sm text-slate-500">Sin unidades en el desglose conservado.</p>}
    <div className="flex flex-wrap justify-between gap-2 text-sm font-semibold"><span>{actual ? 'Comisión calculada ahora' : 'Comisión calculada al registrar'}</span><span>{importeComision(total)}</span></div>
    <p className="text-xs text-slate-500">Este importe describe el trabajo. Los desembolsos se muestran por separado y no se suman a este cálculo.</p>
    <div className="border-t pt-3"><h4 className="text-sm font-semibold">Fuentes del trabajo</h4><p className="text-xs text-slate-500">Los enlaces abren otra pestaña para conservar la consulta. Sus rótulos identifican la referencia actual; las cantidades de la evidencia no se actualizan al abrirlos.</p>{fuentes}</div>
  </div>
}

export function DetalleHistorial({ jornada, actualizar }: { jornada: JornadaComision; actualizar: () => void }) {
  const selectorId = useId()
  const [actual, setActual] = useState(false)
  const [seleccion, setSeleccion] = useState<string | null>(null)
  const query = new URLSearchParams({ modo: 'detalle', trabajadorId: jornada.trabajadorId, fechaTrabajo: jornada.fechaTrabajo, concepto: jornada.concepto })
  const lectura = useLecturaComisiones(`/api/nomina/comisiones?${query}`, leerDetalle)
  if (lectura.estado === 'carga') return <p className="p-4 text-sm" role="status">Cargando trabajo y trazabilidad…</p>
  if (lectura.estado === 'error') return <div className="space-y-3 p-4" role="alert"><p>No se pudo cargar el detalle. Los pagos registrados siguen visibles.</p><p className="text-sm text-slate-500">{lectura.mensaje}</p><Button variant="outline" onClick={lectura.reintentar}>Reintentar detalle</Button></div>
  const d = lectura.datos
  const cambio = d.trabajadorId !== jornada.trabajadorId || d.fechaTrabajo !== jornada.fechaTrabajo || d.concepto !== jornada.concepto
    || d.totalJornada.monto !== jornada.totalJornada?.monto || d.totalJornada.cantidadPagos !== jornada.totalJornada?.cantidadPagos
    || jornada.pagos.some(p => { const nuevo = d.pagos.find(n => n.id === p.id); return !nuevo || nuevo.monto !== p.monto || nuevo.fechaPagoReal !== p.fechaPagoReal || nuevo.correccion?.at !== p.correccion?.at })
  if (cambio) return <div className="space-y-3 p-4" role="status"><Aviso>Los pagos o sus fechas cambiaron desde la consulta. Actualiza el historial para ver totales y detalle del mismo estado.</Aviso><Button onClick={actualizar}>Actualizar historial</Button></div>
  const pagoId = seleccion ?? d.pagos.at(-1)?.id ?? ''
  const fuera = d.pagos.filter(p => !jornada.pagos.some(q => q.id === p.id))
  return <div className="space-y-4 border-t p-3 sm:p-4">
    {fuera.length > 0 && <details className="rounded-lg bg-amber-50 p-3 text-sm"><summary className="cursor-pointer py-1 font-medium">Ver {fuera.length} pago(s) fuera del rango</summary>{fuera.map(p => <p className="mt-2 break-words" key={p.id}>Pago {p.id} · {importeComision(p.monto)} · {medioComision(p.metodo)} · {p.fechaPagoReal ? mostrarDiaColombia(p.fechaPagoReal) : 'Fecha de pago no verificable'}</p>)}</details>}
    <div><h3 className="font-semibold">Trabajo de la jornada · {mostrarDiaColombia(d.fechaTrabajo)}</h3><p className="text-xs text-slate-500">{conceptoComision(d.concepto)} · Un solo desglose por jornada y concepto. Las unidades no se repiten por cada pago.</p></div>
    <div className="flex gap-2"><Button variant={actual ? 'outline' : 'secondary'} className="h-auto min-h-11 flex-1 text-xs sm:text-sm" aria-pressed={!actual} onClick={() => setActual(false)}>Evidencia al registrar</Button><Button variant={actual ? 'secondary' : 'outline'} className="h-auto min-h-11 flex-1 text-xs sm:text-sm" aria-pressed={actual} onClick={() => setActual(true)}>Cálculo actual</Button></div>
    {!actual && <div><label htmlFor={selectorId} className="mb-1 block text-sm font-medium">Registro a consultar</label><select id={selectorId} className="min-h-11 w-full min-w-0 rounded-md border bg-white p-2 text-sm" value={pagoId} onChange={e => setSeleccion(e.target.value)}>{d.pagos.map(p => <option key={p.id} value={p.id}>Pago {p.id} · {instanteComision(p.registradoAt)}{jornada.pagos.some(q => q.id === p.id) ? '' : ' · fuera del rango'}</option>)}</select></div>}
    <Trabajo detalle={d} pagoId={pagoId} actual={actual} />
    <details className="border-t pt-2"><summary className="cursor-pointer py-3 text-sm">Fechas, responsables y correcciones de los pagos</summary><div className="space-y-4">{d.pagos.map(p => <div key={p.id} className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm break-words"><p className="break-all font-medium">Pago {p.id}</p><p>{importeComision(p.monto)} · {medioComision(p.metodo)}</p><p>Trabajo: {mostrarDiaColombia(p.fechaTrabajo)} · Día del pago: {p.fechaPagoReal ? mostrarDiaColombia(p.fechaPagoReal) : 'No verificable'}</p><p>Registrado: {instanteComision(p.registradoAt)} (Bogotá)</p><p>Registrado por: {p.registradoPor ?? 'No disponible en el registro'}</p>{p.observacion ? <p className="whitespace-pre-wrap break-words"><b>Observaciones:</b> {p.observacion}</p> : null}{d.correcciones.filter(c => c.pagoId === p.id).map(c => <div key={c.id} className="mt-2 rounded border border-amber-200 bg-amber-50 p-2"><p><b>Corrección:</b> {c.anterior ? mostrarDiaColombia(c.anterior) : 'Sin fecha verificada'} → {mostrarDiaColombia(c.nueva)}</p><p>Motivo: {c.motivo}</p><p>Por {c.por} · {instanteComision(c.at)} (Bogotá)</p></div>)}{!d.correcciones.some(c => c.pagoId === p.id) && <p className="text-xs text-slate-500">Sin correcciones registradas.</p>}</div>)}</div></details>
  </div>
}
