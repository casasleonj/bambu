import type { BloqueReporte, ReporteJefes, TonoReporte } from '@/lib/reporte-jefes'

// #1183: pantalla del Reporte Jefes. Dibuja el mismo modelo que el PDF (`construirReporteJefes`), en el mismo orden.

const TONO: Record<TonoReporte, string> = {
  ok: 'border-green-500 bg-green-50 text-green-900',
  mal: 'border-red-500 bg-red-50 text-red-900',
  aviso: 'border-amber-500 bg-amber-50 text-amber-900',
  info: 'border-blue-500 bg-blue-50 text-blue-900',
  neutro: 'border-gray-400 bg-gray-50 text-gray-800',
}

/** Celular: la primera celda es el título de la tarjeta. */
const CELDA_TITULO_MOVIL = 'max-sm:block max-sm:px-0 max-sm:py-0.5 max-sm:font-semibold'
/** Celular: el resto de celdas van como «Columna ····· valor», con el nombre de la columna desde data-label. */
const CELDA_TARJETA_MOVIL = 'max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-3 max-sm:px-0 max-sm:py-0.5 max-sm:whitespace-normal max-sm:break-words max-sm:before:shrink-0 max-sm:before:content-[attr(data-label)] max-sm:before:text-xs max-sm:before:font-normal max-sm:before:not-italic max-sm:before:text-muted-foreground'

function Bloque({ b }: { b: BloqueReporte }) {
  switch (b.tipo) {
    case 'destacado':
      return (
        <div className="rounded-xl border p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{b.etiqueta}</div>
          <div className="mt-1 text-3xl font-bold tabular-nums" data-testid="reporte-destacado">{b.valor}</div>
          {b.detalle && <p className="mt-1 text-sm text-muted-foreground">{b.detalle}</p>}
        </div>
      )
    case 'subtitulo':
      return (
        <h4 className="pt-3 text-base font-semibold">
          {b.texto}{b.nota && <span className="font-normal text-sm text-muted-foreground"> {b.nota}</span>}
        </h4>
      )
    case 'tabla': {
      // #1183 QA móvil: con encabezados, en celular cada fila es una tarjeta (la misma tabla, solo estilos,
      // patrón #1060 de Productos) para que no se corten columnas. Sin encabezados son pares etiqueta/valor
      // y caben a lo ancho. En escritorio y en el PDF no cambia nada.
      const tarjetas = Boolean(b.columnas && b.columnas.length > 2)
      return (
        <div className="overflow-x-auto" data-testid="reporte-tabla" data-tarjetas-movil={tarjetas ? 'si' : 'no'}>
          <table className={`w-full text-sm sm:min-w-[18rem] ${tarjetas ? 'max-sm:block' : ''}`}>
            {b.columnas && (
              <thead className={tarjetas ? 'max-sm:hidden' : ''}>
                <tr className="bg-gray-50 text-xs text-muted-foreground">
                  {b.columnas.map((col, i) => (
                    <th key={i} scope="col" className={`px-2 py-1.5 font-semibold ${i === 0 ? 'text-left' : 'text-right'}`}>{col}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className={tarjetas ? 'max-sm:block' : ''}>
              {b.filas.map((f, j) => {
                // Celular: el título de la tarjeta es la primera celda con texto (en «Total de abonos» la
                // primera va vacía) y las celdas vacías no se muestran, para no dejar etiquetas sin valor.
                const titulo = tarjetas ? Math.max(0, f.celdas.findIndex((c) => c.trim() !== '')) : 0
                return (
                  <tr key={j} className={`border-t ${f.estilo === 'total' ? 'border-gray-800 font-bold' : ''} ${f.estilo === 'subtotal' ? 'bg-gray-50 font-semibold' : ''} ${tarjetas ? 'max-sm:block max-sm:py-2' : ''}`}>
                    {f.celdas.map((celda, i) => {
                      const vacia = celda.trim() === ''
                      const movil = !tarjetas ? '' : i === titulo ? CELDA_TITULO_MOVIL : vacia ? 'max-sm:hidden' : CELDA_TARJETA_MOVIL
                      return (
                        <td
                          key={i}
                          data-label={tarjetas && i !== titulo && !vacia ? b.columnas?.[i] : undefined}
                          className={`px-2 py-1.5 ${i === 0 ? 'text-left break-words' : 'text-right tabular-nums whitespace-nowrap'} ${tarjetas && i === titulo ? 'max-sm:text-left' : ''} ${movil} ${celda === 'Sin registrar' || celda === 'No informadas' ? 'italic text-muted-foreground' : ''} ${celda === 'No cuadra' ? 'font-semibold text-red-700' : ''} ${celda === 'Cuadra' ? 'font-semibold text-green-700' : ''}`}
                        >
                          {celda}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )
    }
    case 'aviso':
      return (
        <div className={`rounded-lg border-l-4 p-3 ${TONO[b.tono]}`} role="note">
          <div className="font-bold">{b.texto}</div>
          {b.detalle && <div className="mt-0.5 text-sm">{b.detalle}</div>}
        </div>
      )
    case 'nota':
      return <p className="text-sm text-muted-foreground">{b.texto}</p>
  }
}

export function ReporteJefesVista({ reporte }: { reporte: ReporteJefes }) {
  return (
    <article className="rounded-xl border bg-white" data-testid="reporte-jefes" aria-label={`Reporte Jefes del ${reporte.fechaLarga}`}>
      <header className="flex flex-wrap items-center gap-2 border-b-2 border-gray-800 px-4 py-3 text-sm font-bold tracking-wide sm:px-6">
        <span>AGUA BAMBÚ</span>
        <span className="text-muted-foreground">/</span>
        <span data-testid="reporte-jefes-fecha">{reporte.fechaLarga.toUpperCase()}</span>
        {reporte.horaCierre && <span className="ml-auto text-xs font-normal text-muted-foreground">Cierre registrado a las {reporte.horaCierre}</span>}
      </header>
      {reporte.secciones.map((s) => (
        <section key={s.numero} className="space-y-3 border-b px-4 py-5 last:border-b-0 sm:px-6" data-testid={`reporte-seccion-${s.numero}`}>
          <div>
            <h3 className="text-xl font-bold">{s.titulo}</h3>
            <p className="text-sm text-muted-foreground">{s.subtitulo}</p>
          </div>
          {s.bloques.map((b, i) => <Bloque key={i} b={b} />)}
        </section>
      ))}
      <footer className="px-4 py-3 text-xs text-muted-foreground sm:px-6">Agua Bambú · Reporte Jefes · Cifras en pesos colombianos</footer>
    </article>
  )
}
