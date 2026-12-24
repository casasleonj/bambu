import type { BloqueReporte, ReporteJefes, TonoReporte } from '@/lib/reporte-jefes'
import { pesos } from '@/lib/reporte-jefes'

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

const SEGMENTO: Record<TonoReporte, string> = {
  ok: 'bg-emerald-600', mal: 'bg-red-600', aviso: 'bg-amber-500', info: 'bg-blue-600', neutro: 'bg-slate-500',
}

function VistaResumen({ reporte }: { reporte: ReporteJefes }) {
  if (!reporte.resumen) return null
  return (
    <div className="space-y-4 px-4 py-4 sm:px-6" data-testid="reporte-resumen">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Cifras clave del cierre">
        {reporte.resumen.tarjetas.map((t) => (
          <div key={t.etiqueta} className={`min-w-0 rounded-xl border border-t-4 p-3 ${TONO[t.tono ?? 'info']}`} data-testid="reporte-kpi">
            <p className="text-xs font-semibold">{t.etiqueta}</p>
            <p className="mt-1 break-words text-xl font-bold tabular-nums sm:text-2xl">{t.valor}</p>
            {t.detalle && <p className="mt-1 text-xs">{t.detalle}</p>}
          </div>
        ))}
      </div>
      {reporte.resumen.graficos.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {reporte.resumen.graficos.map((g) => (
            <figure key={g.titulo} className="min-w-0 rounded-xl border bg-white p-3" data-testid="reporte-grafico">
              <figcaption className="mb-2 text-sm font-semibold">{g.titulo} · {pesos(g.total / 100)}</figcaption>
              <div className="flex h-4 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                {g.partes.map((p) => <span key={p.etiqueta} className={SEGMENTO[p.tono]} style={{ width: `${p.centavos * 100 / g.total}%` }} />)}
              </div>
              <ul className="mt-3 space-y-2 text-xs sm:text-sm">
                {g.partes.map(p => <li key={p.etiqueta} className="flex items-start gap-2">
                  <span className={`mt-0.5 size-3 shrink-0 rounded-sm ${SEGMENTO[p.tono]}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">{p.etiqueta}</span>
                  <b className="shrink-0 tabular-nums">{pesos(p.centavos / 100)}</b>
                </li>)}
              </ul>
            </figure>
          ))}
        </div>
      )}
    </div>
  )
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
      <VistaResumen reporte={reporte} />
      {reporte.secciones.map((s) => (
        <section key={s.numero} className={reporte.resumen ? 'mx-4 mb-4 space-y-3 rounded-xl border bg-white p-4 sm:mx-6' : 'space-y-3 border-b px-4 py-5 last:border-b-0 sm:px-6'} data-testid={`reporte-seccion-${s.numero}`}>
          <div>
            <h3 className="text-xl font-bold">{reporte.resumen && <span className="mr-2 inline-flex rounded-lg bg-emerald-50 px-2 py-1 text-sm text-emerald-800">{s.numero}</span>}{s.titulo}</h3>
            <p className="text-sm text-muted-foreground">{s.subtitulo}</p>
          </div>
          {/* Los cobros vivos pendientes del #1222 conservan su visibilidad directa. */}
          {reporte.resumen && s.numero !== '04' ? <>
            {s.cifras && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {s.cifras.map(c => <div key={c.etiqueta} className="min-w-0 rounded-lg border border-l-4 border-l-emerald-600 bg-slate-50 p-2">
                <p className="text-xs font-semibold text-slate-700">{c.etiqueta}</p>
                <p className="break-words text-lg font-bold tabular-nums">{c.valor}</p>
                {c.detalle && <p className="text-xs text-slate-600">{c.detalle}</p>}
              </div>)}
            </div>}
            {s.bloques.filter(b => b.tipo === 'aviso').map((b, i) => <Bloque key={i} b={b} />)}
            <details className="rounded-lg border p-2">
              <summary className="flex min-h-11 cursor-pointer items-center justify-between px-2 text-sm font-semibold text-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600">
                Ver detalle de {s.titulo}<span aria-hidden="true">▾</span>
              </summary>
              <div className="space-y-3 px-2 pb-2">
                {s.bloques.filter(b => b.tipo !== 'aviso').map((b, i) => <Bloque key={i} b={b} />)}
              </div>
            </details>
          </> : s.bloques.map((b, i) => <Bloque key={i} b={b} />)}
        </section>
      ))}
      <footer className="px-4 py-3 text-xs text-muted-foreground sm:px-6">Agua Bambú · Reporte Jefes · Cifras en pesos colombianos</footer>
    </article>
  )
}
