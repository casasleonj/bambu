'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FechaColombia } from '@/components/ui/fecha-colombia'
import { mostrarDiaColombia } from '@/lib/fecha-local'
import { getTodayString } from '@/lib/dates'
import { DetalleHistorial } from './historial-detalle'
import { RegistrarComisionNomina } from './registrar-comision'
import { conceptoComision, consultaHistorial, errorRango, filtrosIniciales, guardarFiltro, importeComision,
  leerLista, leerTrabajadores, medioComision, useLecturaComisiones, type FiltrosComisiones,
  type JornadaComision, type TrabajadorHistorial } from './historial-datos'

const selectClass = 'min-h-11 w-full min-w-0 rounded-md border border-gray-300 bg-white px-2 py-2 text-sm'

function Jornada({ jornada, trabajador, actualizar }: { jornada: JornadaComision; trabajador?: TrabajadorHistorial; actualizar: () => void }) {
  const [abierto, setAbierto] = useState(false)
  const id = useId()
  const parcial = jornada.totalJornada !== null && (jornada.totalJornada.cantidadPagos !== jornada.subtotalFiltro.cantidadPagos || jornada.totalJornada.monto !== jornada.subtotalFiltro.monto)
  return <Card className="overflow-hidden border-gray-200 bg-white" data-testid="jornada-comision">
    <div className="flex flex-wrap justify-between gap-3 p-3 sm:p-4">
      <div className="flex gap-3"><span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-100">{jornada.concepto === 'PRODUCCION' ? '🏭' : '🚚'}</span><div><h3 className="font-semibold">{jornada.nombre}</h3><p className="text-xs text-slate-500">Trabajo: {mostrarDiaColombia(jornada.fechaTrabajo)}</p><span className="mt-1 inline-block rounded-full bg-slate-100 px-2 py-1 text-xs font-medium">{conceptoComision(jornada.concepto)}</span>{trabajador?.activo === false && <span className="ml-1 rounded-full bg-gray-100 px-2 py-1 text-xs">Desactivado</span>}</div></div>
      <div className="ml-13 flex flex-wrap items-baseline gap-2 sm:ml-0 sm:block sm:text-right"><p className="text-xs text-slate-500">{parcial ? 'Subtotal del filtro' : 'Pagos de la jornada'}</p><p className="text-xl font-bold">{importeComision(jornada.subtotalFiltro.monto)}</p></div>
    </div>
    <ul className="border-t px-3 sm:px-4" aria-label={`Desembolsos de ${jornada.nombre}, ${conceptoComision(jornada.concepto)}`}>
      {jornada.pagos.map(p => <li key={p.id} className="grid grid-cols-2 gap-2 border-b py-3 last:border-0 sm:grid-cols-3" data-testid="pago-comision">
        <div><p className="break-all text-xs text-slate-500">Pago {p.id}</p><p className="text-lg font-semibold">{importeComision(p.monto)}</p></div>
        <div className="col-span-2 row-start-2 text-sm sm:col-span-1 sm:row-start-1 sm:col-start-2"><span className="text-xs text-slate-500">Día del pago </span><b>{p.fechaPagoReal ? mostrarDiaColombia(p.fechaPagoReal) : 'No verificable'}</b>{!p.fechaPagoReal && <p className="text-xs text-amber-800">Solo consta el registro: {mostrarDiaColombia(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(p.registradoAt)))}</p>}{p.correccion && <span className="ml-2 rounded-full bg-amber-100 px-2 py-1 text-xs text-amber-900">Fecha corregida</span>}</div>
        <div className="col-start-2 row-start-1 text-right sm:col-start-3"><span className={`inline-block rounded-full px-2 py-1 text-xs font-medium ${p.metodo === 'EFECTIVO' ? 'bg-green-100 text-green-800' : 'bg-purple-100 text-purple-800'}`}>{p.metodo === 'EFECTIVO' ? '💵' : '📱'} {medioComision(p.metodo)}</span></div>
      </li>)}
    </ul>
    {parcial && <div className="mx-3 mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><b>Total pagado de la jornada: {importeComision(jornada.totalJornada?.monto)}</b><p>El filtro incluye {importeComision(jornada.subtotalFiltro.monto)}. Los otros pagos de esta jornada quedan fuera del rango.</p></div>}
    {jornada.totalJornada === null && <p className="px-3 pb-3 text-sm text-amber-800">Total de la jornada: No verificable.</p>}
    <button className="flex min-h-12 w-full items-center justify-between gap-3 border-t bg-stone-50 px-3 py-3 text-left text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 sm:px-4" aria-label={`Ver trabajo y trazabilidad de ${jornada.nombre}, ${conceptoComision(jornada.concepto)}, ${mostrarDiaColombia(jornada.fechaTrabajo)}`} aria-expanded={abierto} aria-controls={id} onClick={() => setAbierto(v => !v)}>Ver trabajo y trazabilidad <span aria-hidden="true">{abierto ? '⌃' : '⌄'}</span></button>
    <div id={id}>{abierto && <DetalleHistorial jornada={jornada} actualizar={actualizar} />}</div>
  </Card>
}

export function HistorialComisiones() {
  const filtrosId = useId()
  const [filtrosAbiertos, setFiltrosAbiertos] = useState(false)
  const [filtros, setFiltros] = useState<FiltrosComisiones>(filtrosIniciales)
  const [borrador, setBorrador] = useState<FiltrosComisiones>(filtrosIniciales)
  const [pagina, setPagina] = useState(() => {
    if (typeof window === 'undefined') return 1
    const n = Number(new URL(window.location.href).searchParams.get('comisionesPagina') ?? '1')
    return Number.isInteger(n) && n > 0 && n <= 10000 ? n : 1
  })
  const [validacion, setValidacion] = useState<string | null>(null)
  const rangoInvalido = errorRango(filtros)
  const errorVisible = validacion ?? rangoInvalido
  const consulta = consultaHistorial(filtros, pagina)
  const lectura = useLecturaComisiones(rangoInvalido ? null : consulta, leerLista)
  const trabajadores = useLecturaComisiones('/api/trabajadores?activo=all', leerTrabajadores)
  const opciones = trabajadores.estado === 'datos' ? trabajadores.datos : []
  const editados = JSON.stringify(filtros) !== JSON.stringify(borrador)
  function aplicar(f: FiltrosComisiones) {
    const error = errorRango(f)
    setValidacion(error)
    if (error) return
    setFiltros(f); setBorrador(f); setPagina(1); guardarFiltro(f, 1)
    // Consultar también refresca un filtro idéntico; nunca escribe ni genera cola offline.
    lectura.reintentar()
  }
  function cambiarPagina(n: number) { setPagina(n); guardarFiltro(filtros, n) }
  const actualizar = () => lectura.reintentar()
  return <section aria-label="Comisiones pagadas" className="space-y-4 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-blue-600 [&_button:focus-visible]:outline-offset-2 [&_summary:focus-visible]:outline-2 [&_summary:focus-visible]:outline-blue-600">
    <RegistrarComisionNomina onPagado={actualizar} />
    <Card className="border-gray-200 bg-white p-3 sm:p-4">
      <button className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm font-semibold sm:hidden" aria-expanded={filtrosAbiertos} aria-controls={filtrosId} onClick={() => setFiltrosAbiertos(v => !v)}>⚙ Filtros · trabajador, concepto y fechas <span aria-hidden="true">{filtrosAbiertos ? '⌃' : '⌄'}</span></button>
      <form id={filtrosId} className={`${filtrosAbiertos ? 'block pt-3' : 'hidden'} sm:block sm:pt-0`} onSubmit={e => { e.preventDefault(); aplicar(borrador) }}>
        <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-5">
          <div className="min-w-0 min-[380px]:col-span-2 lg:col-span-1"><label className="mb-1 block text-xs font-medium" htmlFor="comisiones-trabajador">Trabajador</label><select id="comisiones-trabajador" className={selectClass} value={borrador.trabajadorId ?? ''} onChange={e => setBorrador(v => ({ ...v, trabajadorId: e.target.value || undefined }))}><option value="">Todos, incluidos desactivados</option>{borrador.trabajadorId && !opciones.some(t => t.id === borrador.trabajadorId) && <option value={borrador.trabajadorId}>Trabajador seleccionado ({borrador.trabajadorId})</option>}{opciones.map(t => <option key={t.id} value={t.id}>{t.nombre}{t.activo ? '' : ' (desactivado)'}</option>)}</select></div>
          <div><label className="mb-1 block text-xs font-medium" htmlFor="comisiones-concepto">Concepto</label><select id="comisiones-concepto" className={selectClass} value={borrador.concepto ?? ''} onChange={e => setBorrador(v => ({ ...v, concepto: e.target.value || undefined }))}><option value="">Todos</option><option value="REPARTO">🚚 Reparto</option><option value="PRODUCCION">🏭 Producción</option>{borrador.concepto && !['REPARTO', 'PRODUCCION'].includes(borrador.concepto) && <option value={borrador.concepto}>{borrador.concepto}</option>}</select></div>
          <div><label className="mb-1 block text-xs font-medium" htmlFor="comisiones-por-fecha">Filtrar fechas de</label><select id="comisiones-por-fecha" className={selectClass} value={borrador.porFecha} onChange={e => setBorrador(v => ({ ...v, porFecha: e.target.value === 'PAGO' ? 'PAGO' : 'TRABAJO' }))}><option value="TRABAJO">Trabajo realizado</option><option value="PAGO">Pago del dinero</option></select></div>
          <div className="min-w-0 [&>div]:min-w-0 [&_div]:border-gray-300"><label className="mb-1 block text-xs font-medium" htmlFor="comisiones-desde">Desde</label><FechaColombia id="comisiones-desde" value={borrador.desde} onChange={desde => setBorrador(v => ({ ...v, desde }))} required /></div>
          <div className="min-w-0 [&>div]:min-w-0 [&_div]:border-gray-300"><label className="mb-1 block text-xs font-medium" htmlFor="comisiones-hasta">Hasta</label><FechaColombia id="comisiones-hasta" value={borrador.hasta} onChange={hasta => setBorrador(v => ({ ...v, hasta }))} required /></div>
        </div>
        <div className="mt-3 flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><p className="text-xs text-slate-500">{borrador.porFecha === 'TRABAJO' ? 'Jornadas trabajadas en el rango. Los pagos pueden haberse hecho después.' : 'Pagos ubicados en el rango. Sin fecha confirmada se usa el registro, identificado aparte.'} Fechas de Bogotá.</p><div className="flex gap-2"><Button type="button" variant="outline" className="flex-1" onClick={() => { const hoy = getTodayString(); aplicar({ desde: hoy, hasta: hoy, porFecha: 'TRABAJO' }) }}>Restablecer</Button><Button type="submit" className="flex-1">Consultar</Button></div></div>
        {trabajadores.estado === 'error' && <p className="mt-2 text-xs text-amber-800">No se pudo cargar el selector de trabajadores. El historial sigue disponible. <button type="button" className="min-h-11 underline" onClick={trabajadores.reintentar}>Reintentar selector</button></p>}
        {editados && <p className="mt-2 text-xs text-amber-800" role="status">Filtros editados. Pulsa Consultar para aplicarlos.</p>}
      </form>
    </Card>
    <p className="text-xs text-slate-500" data-testid="filtro-comisiones-aplicado">{errorVisible ? 'Rango sin consultar: revisa las fechas seleccionadas.' : <>{filtros.porFecha === 'TRABAJO' ? 'Trabajo' : 'Día del pago'}: {mostrarDiaColombia(filtros.desde)} – {mostrarDiaColombia(filtros.hasta)} · {filtros.trabajadorId ? opciones.find(t => t.id === filtros.trabajadorId)?.nombre ?? 'Trabajador seleccionado' : 'Todos los trabajadores'} · {filtros.concepto ? conceptoComision(filtros.concepto) : 'Todos los conceptos'}</>}</p>
    {(validacion || rangoInvalido) && <Card className="border-amber-200 bg-amber-50 p-4" role="alert">{validacion ?? rangoInvalido}</Card>}
    {!errorVisible && lectura.estado === 'carga' && <Card className="space-y-3 border-gray-200 bg-white p-4" role="status" aria-busy="true"><p>Cargando comisiones pagadas…</p><p className="text-xs text-slate-500">Consultando el filtro actual. No se muestran resultados anteriores.</p><div className="h-4 rounded bg-gray-200" /></Card>}
    {!errorVisible && lectura.estado === 'error' && <Card className="space-y-3 border-red-200 bg-white p-4" role="alert"><h2 className="font-semibold">No se pudo consultar el historial</h2><p className="text-sm">{lectura.mensaje}</p><p className="text-xs text-slate-500">Tus filtros se conservan. No se muestran totales parciales.</p><Button variant="outline" onClick={lectura.reintentar}>Reintentar</Button></Card>}
    {!errorVisible && lectura.estado === 'datos' && <>
      {lectura.datos.resumen.sinFechaVerificada > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Hay {lectura.datos.resumen.sinFechaVerificada} pago(s) sin fecha efectiva confirmada en el filtro. Su registro no confirma cuándo se entregó el dinero.{filtros.porFecha === 'PAGO' && ' El lector los ubica por fecha de registro y se identifican aparte.'}</div>}
      {lectura.datos.resumen.cantidadPagos > 0 ? <>
        <Card className="flex flex-col justify-between gap-3 border-blue-200 bg-blue-50 p-4 sm:flex-row sm:items-center"><div><p className="text-xs text-slate-600">Pagos incluidos en el filtro</p><p className="text-3xl font-bold text-blue-800" data-testid="total-comisiones-filtro">{importeComision(lectura.datos.resumen.monto)}</p><p className="mt-1 text-xs text-slate-600">{lectura.datos.resumen.cantidadPagos} desembolso(s) · {lectura.datos.totalJornadas} jornada(s) y concepto(s)</p></div><div className="flex gap-6 border-t border-blue-200 pt-2 sm:border-0 sm:pt-0">{lectura.datos.resumen.efectivo !== 0 && <div><p className="text-xs text-slate-600">💵 Efectivo</p><p className="font-semibold">{importeComision(lectura.datos.resumen.efectivo)}</p></div>}{lectura.datos.resumen.otrosMedios !== 0 && <div><p className="text-xs text-slate-600">📱 Otros medios</p><p className="font-semibold">{importeComision(lectura.datos.resumen.otrosMedios)}</p></div>}</div></Card>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold">Pagos por trabajador y jornada</h2><p className="text-xs text-slate-500">Importes registrados · COP</p></div>
        {lectura.datos.jornadas.map(g => <Jornada key={`${consulta}:${g.trabajadorId}:${g.fechaTrabajo}:${g.concepto}`} jornada={g} trabajador={opciones.find(t => t.id === g.trabajadorId)} actualizar={actualizar} />)}
        {lectura.datos.jornadas.length === 0 && <p role="status">Esta página ya no contiene jornadas. Vuelve a la primera página.</p>}
        <nav className="flex flex-wrap items-center justify-between gap-3" aria-label="Páginas de comisiones"><p className="text-sm text-slate-500">Página {pagina} de {lectura.datos.totalPaginas}</p><div className="flex gap-2"><Button variant="outline" disabled={pagina <= 1} onClick={() => cambiarPagina(pagina - 1)}>Anterior</Button><Button variant="outline" disabled={pagina >= lectura.datos.totalPaginas} onClick={() => cambiarPagina(pagina + 1)}>Siguiente</Button>{pagina > lectura.datos.totalPaginas && <Button variant="outline" onClick={() => cambiarPagina(1)}>Primera página</Button>}</div></nav>
      </> : <Card className="space-y-3 border-gray-200 bg-white p-6 text-center"><p aria-hidden="true" className="text-3xl">📭</p><h2 className="font-semibold">No hay pagos en este rango</h2><p className="text-sm text-slate-500">Prueba otras fechas, otro concepto o todos los trabajadores. Esta consulta no genera una liquidación.</p></Card>}
    </>}
    <p className="text-xs text-slate-500">Pagos diarios registrados desde Cierre o Nómina; cada pago aparece una sola vez. Las liquidaciones de período se consultan en su propia vista; sus importes no se suman aquí.</p>
  </section>
}
