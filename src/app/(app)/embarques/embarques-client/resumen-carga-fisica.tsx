import type { StockSnapshot } from '@/lib/embarque-capacidad'
import type { MotivoNoVerificacionFisica, ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'

const PRODUCTOS: ReadonlyArray<[keyof StockSnapshot, string]> = [
  ['PACA_AGUA', 'Pacas de agua'], ['PACA_HIELO', 'Pacas de hielo'],
  ['BOTELLON', 'Botellones'], ['BOLSA_AGUA', 'Bolsas de agua'], ['BOLSA_HIELO', 'Bolsas de hielo'],
]
const MOTIVOS: Record<MotivoNoVerificacionFisica, string> = {
  CARGA_SIN_REGISTRO: 'No hay registro de carga física.',
  CARGA_INCONSISTENTE: 'Los registros de carga no coinciden.',
  PEDIDO_SIN_DETALLE: 'Hay pedidos sin detalle de productos.',
  RETORNO_PENDIENTE: 'Hay mercancía devuelta pendiente de conciliación.',
  ENTREGA_SIN_EVIDENCIA: 'Hay entregas cuyo origen no se puede confirmar.',
  RESERVA_PARCIAL_OBSOLETA: 'Una asignación parcial cambió. Revisa el pedido antes de comprometer más mercancía.',
  CUSTODIA_INCONSISTENTE: 'Las entradas y salidas del vehículo no coinciden.',
}
export type EstadoLecturaCarga = 'actualizada' | 'actualizando' | 'desactualizada'

function total(carga: StockSnapshot | null): number | null {
  return carga === null ? null : PRODUCTOS.reduce((s, [p]) => s + carga[p], 0)
}

/** #1347/#1366: mostrar exclusivamente la proyección física del servidor.
 * No deriva ventas/entregas del agregado de salidas ni de los pedidos de la fila. */
export function ResumenCargaFisica({ resumen, estadoLectura = 'actualizada', compacto = false }: {
  resumen?: ResumenFisicoEmbarque | null
  estadoLectura?: EstadoLecturaCarga
  compacto?: boolean
}) {
  const terminal = resumen?.verificacion === 'TERMINAL'
  const carga = resumen?.cargadas ?? resumen?.cargaDeclarada ?? null
  const columnas = [
    { titulo: resumen?.cargadas ? 'Cargadas' : 'Carga declarada', valores: carga },
    ...(!terminal ? [
      { titulo: 'Asignadas a pedidos', valores: resumen?.asignadasPedidos ?? null },
      { titulo: 'Pendientes de entrega', valores: resumen?.comprometidas ?? null },
      { titulo: 'A bordo', valores: resumen?.custodia ?? null },
      { titulo: 'Disponible para venta libre', valores: resumen?.disponibles ?? null },
    ] : [{ titulo: 'Devoluciones registradas', valores: resumen?.devueltasRegistradas ?? null }]),
    { titulo: 'Entregadas de pedidos', valores: resumen?.entregadasPedidos ?? null },
    { titulo: 'Venta libre entregada', valores: resumen?.entregadasVentaLibre ?? null },
  ]
  const productos = PRODUCTOS.filter(([p]) => columnas.some(c => (c.valores?.[p] ?? 0) !== 0) || (resumen?.deficit?.[p] ?? 0) > 0)
  const productoUnico = productos.length === 1 ? productos[0] : null
  const cantidad = (n: number | null) => n === null
    ? <><span aria-hidden="true">—</span><span className="sr-only">No verificado</span></>
    : String(n)
  const hayDesconocidos = columnas.some(c => c.valores === null)
  const motivos = resumen?.verificacion === 'NO_VERIFICADA'
    ? [...new Set(resumen.motivosNoVerificacion ?? [])].map(m => MOTIVOS[m]).filter(Boolean)
    : []
  // La tarjeta general prioriza carga, asignación y disponibilidad; el detalle
  // conserva todos los indicadores. Los demás datos de ruta no ocupan tarjetas.
  const principal = terminal ? columnas.slice(0, 2)
    : (compacto ? [0, 1, 4] : [4, 0, 2]).map(i => columnas[i])
  const secundarias = columnas.filter(c => !principal.includes(c))
  return (
    <section aria-label="Carga del embarque" data-testid="resumen-carga-fisica" className={compacto ? "rounded-lg border bg-white p-2 space-y-2" : "rounded-xl border bg-white p-3 sm:p-4 space-y-3"}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Carga del embarque</h2>
        {productoUnico && <span className="text-xs font-medium text-slate-600" data-testid={`resumen-carga-producto-${productoUnico[0]}`}>{productoUnico[1]}</span>}
        {estadoLectura !== 'actualizada' && <span role="status" className="text-xs font-medium text-amber-800">
          {estadoLectura === 'actualizando' ? 'Actualizando · última lectura' : 'Datos sin actualizar · última lectura'}
        </span>}
      </header>
      {(!resumen || resumen.verificacion === 'NO_VERIFICADA' || hayDesconocidos) && (
        <div className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="resumen-carga-verificacion">
          <p>
          {(!resumen || resumen.verificacion === 'NO_VERIFICADA') && <strong>Carga física no verificada. </strong>}
          {hayDesconocidos ? '— Sin verificar (no significa cero).' : 'Se muestran las cantidades que constan en el registro.'}
          </p>
          {motivos.length === 1 && <p className="mt-1">{motivos[0]}</p>}
          {motivos.length > 1 && <details className="mt-1">
            <summary className="cursor-pointer font-medium">Ver motivos ({motivos.length})</summary>
            <ul className="mt-1 list-disc pl-4">{motivos.map(m => <li key={m}>{m}</li>)}</ul>
          </details>}
        </div>
      )}
      <dl className={`grid min-w-0 gap-2 ${terminal ? 'grid-cols-2' : 'grid-cols-3'}`}>
        {principal.map(c => <div key={c.titulo} className="min-w-0 rounded-md bg-slate-50 px-2 py-1.5">
          <dt className="text-[11px] leading-tight text-slate-600 sm:text-xs">{c.titulo}</dt>
          <dd className="text-lg font-semibold leading-tight tabular-nums text-slate-900" data-testid={`total-${c.titulo}`}>{cantidad(total(c.valores))}</dd>
        </div>)}
      </dl>
      {secundarias.length > 0 && <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 border-t pt-2 text-xs text-slate-600 sm:grid-cols-4">
        {secundarias.map(c=><div key={c.titulo} className="min-w-0 flex items-baseline justify-between gap-1">
          <dt className="leading-tight">{c.titulo}</dt>
          <dd className="shrink-0 font-semibold tabular-nums text-slate-900" data-testid={`total-${c.titulo}`}>{cantidad(total(c.valores))}</dd>
        </div>)}
      </dl>}
      {productoUnico && (resumen?.deficit?.[productoUnico[0]] ?? 0) > 0 && <p className="text-xs font-medium text-amber-800">Faltan {resumen!.deficit![productoUnico[0]]} unidades para cubrir los pedidos pendientes.</p>}
      {!productoUnico && productos.length > 0 && <div className="space-y-2" data-testid="resumen-carga-desglose">
        <h3 className="text-xs font-medium text-slate-600">Por producto</h3>
        {productos.map(([p, nombre]) => <div key={p} className="rounded-md border px-2 py-2 sm:px-3" data-testid={`resumen-carga-producto-${p}`}>
          <p className="text-sm font-medium text-slate-900">{nombre}</p>
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600 sm:grid-cols-4">
            {(compacto && !terminal ? [...principal,...secundarias.filter(c=>['Entregadas de pedidos','Venta libre entregada'].includes(c.titulo) && (c.valores?.[p] ?? 0)>0)] : columnas).map(c => <div key={c.titulo}><dt>{c.titulo}</dt><dd className="font-semibold tabular-nums text-slate-900">{cantidad(c.valores?.[p] ?? null)}</dd></div>)}
          </dl>
          {(resumen?.deficit?.[p] ?? 0) > 0 && <p className="mt-1 text-xs font-medium text-amber-800">Faltan {resumen!.deficit![p]} unidades para cubrir los pedidos pendientes.</p>}
        </div>)}
      </div>}
    </section>
  )
}
