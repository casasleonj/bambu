import type { StockSnapshot } from '@/lib/embarque-capacidad'
import type { ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'

const PRODUCTOS: ReadonlyArray<[keyof StockSnapshot, string]> = [
  ['PACA_AGUA', 'Pacas de agua'], ['PACA_HIELO', 'Pacas de hielo'],
  ['BOTELLON', 'Botellones'], ['BOLSA_AGUA', 'Bolsas de agua'], ['BOLSA_HIELO', 'Bolsas de hielo'],
]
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
  const productoUnico = compacto && productos.length === 1 ? productos[0] : null
  const cantidad = (n: number | null) => n === null ? 'No verificado' : `${n}`
  // La tarjeta general prioriza carga, asignación y disponibilidad; el detalle
  // conserva todos los indicadores. Los demás datos de ruta no ocupan tarjetas.
  const principal = compacto && !terminal ? columnas.filter((_,i)=>[0,1,4].includes(i)) : columnas
  const secundarias = compacto && !terminal ? columnas.filter(c=>!principal.includes(c)) : []
  return (
    <section aria-label="Carga del embarque" data-testid="resumen-carga-fisica" className={compacto ? "rounded-lg border bg-white p-2 space-y-2" : "rounded-xl border bg-white p-4 space-y-3"}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">Carga del embarque</h2>
        {productoUnico && <span className="text-xs font-medium text-slate-600" data-testid={`resumen-carga-producto-${productoUnico[0]}`}>{productoUnico[1]}</span>}
        {estadoLectura !== 'actualizada' && <span role="status" className="text-xs font-medium text-amber-800">
          {estadoLectura === 'actualizando' ? 'Actualizando · última lectura' : 'Datos sin actualizar · última lectura'}
        </span>}
      </header>
      {(!resumen || resumen.verificacion === 'NO_VERIFICADA') && <p className="text-sm text-amber-800">Carga física no verificada. Las cantidades desconocidas no se muestran como cero.</p>}
      <div className={`grid gap-2 ${compacto && !terminal ? "grid-cols-3" : "grid-cols-2"} ${compacto ? "" : "md:grid-cols-4"}`}>
        {principal.map(c => <div key={c.titulo} className="min-w-0 rounded-lg bg-slate-50 px-2 py-2">
          <p className="text-xs text-slate-600">{c.titulo}</p>
          <p className="text-lg font-semibold tabular-nums text-slate-900" data-testid={`total-${c.titulo}`}>{cantidad(total(c.valores))}</p>
        </div>)}
      </div>
      {secundarias.length > 0 && <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
        {secundarias.map(c=><div key={c.titulo}><dt>{c.titulo}</dt><dd className="font-semibold tabular-nums text-slate-900" data-testid={`total-${c.titulo}`}>{cantidad(total(c.valores))}</dd></div>)}
      </dl>}
      {productoUnico && (resumen?.deficit?.[productoUnico[0]] ?? 0) > 0 && <p className="text-xs font-medium text-amber-800">Faltan {resumen!.deficit![productoUnico[0]]} unidades para cubrir los pedidos pendientes.</p>}
      {!productoUnico && productos.length > 0 && <div className="space-y-2">
        {productos.map(([p, nombre]) => <div key={p} className="rounded-lg border px-3 py-2" data-testid={`resumen-carga-producto-${p}`}>
          <p className="text-sm font-medium text-slate-900">{nombre}</p>
          <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
            {(compacto ? [...principal,...secundarias.filter(c=>['Entregadas de pedidos','Venta libre entregada'].includes(c.titulo) && (c.valores?.[p] ?? 0)>0)] : columnas).map(c => <div key={c.titulo}><dt>{c.titulo}</dt><dd className="font-semibold tabular-nums text-slate-900">{cantidad(c.valores?.[p] ?? null)}</dd></div>)}
          </dl>
          {(resumen?.deficit?.[p] ?? 0) > 0 && <p className="mt-1 text-xs font-medium text-amber-800">Faltan {resumen!.deficit![p]} unidades para cubrir los pedidos pendientes.</p>}
        </div>)}
      </div>}
    </section>
  )
}
