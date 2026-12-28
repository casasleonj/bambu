import type { ProductoConciliacion } from '@/modules/embarques/domain/services/cierre-embarque.service'
import { getProductoIconConfig } from '@/lib/producto-iconos'
import type { ProductoRetorno } from './types'

type Cantidades = Record<string, number>
type ConfigProducto = { codigo: string; nombre: string }

interface DatosFilas {
  productos: ConfigProducto[]
  carga: Cantidades
  entregado: Cantidades
  discrepancias: Cantidades
  retornos: Record<string, ProductoRetorno>
  filasServidor?: ProductoConciliacion[]
}

export interface FilaConciliacion {
  codigo: string
  nombre: string
  cargado: number
  entregado: number
  promociones: number
  retorno: ProductoRetorno
  discrepancia: number
}

/** Filtrado de presentación únicamente: nunca descartar movimientos ni diferencias.
 * Un producto inactivo o ausente de configuración sigue siendo relevante si hay
 * evidencia física (incluida una anotación aún no confirmada).
 */
export function filasConciliacionVisibles({ productos, carga, entregado, discrepancias, retornos, filasServidor }: DatosFilas): FilaConciliacion[] {
  const servidor = new Map(filasServidor?.map(p => [p.producto as string, p]))
  const codigos = new Set([...productos.map(p => p.codigo), ...Object.keys(carga), ...Object.keys(entregado),
    ...Object.keys(discrepancias), ...Object.keys(retornos), ...servidor.keys()])
  return [...codigos].flatMap(codigo => {
    const fila = servidor.get(codigo)
    const retorno = retornos[codigo] ?? { devueltas: 0, cambios: 0, rotas: 0 }
    const cargado = fila?.cargadas ?? carga[codigo] ?? 0
    const entregadoActual = fila?.entregadas ?? entregado[codigo] ?? 0
    const promociones = fila?.promociones ?? 0
    const discrepancia = fila?.discrepancia ?? discrepancias[codigo] ?? 0
    if (![cargado, entregadoActual, promociones, discrepancia, retorno.devueltas, retorno.cambios, retorno.rotas,
      fila?.devueltas, fila?.cambios, fila?.rotas].some(n => n != null && n !== 0)) return []
    return [{ codigo, nombre: productos.find(p => p.codigo === codigo)?.nombre ?? getProductoIconConfig(codigo).label,
      cargado, entregado: entregadoActual, promociones, retorno, discrepancia }]
  })
}

type Campo = keyof ProductoRetorno
type Totales = { cargado: number; entregado: number; promociones: number; devueltas: number; cambios: number; rotas: number; diferencia: number }
const columnas = ['Producto', 'Cargado', 'Entregado', 'Devueltas', 'Cambios', 'Filtradas', 'Diferencia']
const rejilla = 'grid grid-cols-2 gap-2 lg:grid-cols-[minmax(0,1.65fr)_repeat(6,minmax(0,1fr))] lg:items-center'
const etiqueta = 'block text-xs font-medium text-gray-500 lg:sr-only'
const campo = 'min-w-0 w-full max-w-24 rounded-lg border px-2 py-2 text-center text-sm font-medium'

export function ConciliacionProductos({ filas, totales, v2, updateRetorno }: {
  filas: FilaConciliacion[]; totales: Totales; v2: boolean
  updateRetorno: (codigo: string, campo: Campo, valor: number) => void
}) {
  return (
    <div className="min-w-0" data-testid="conciliacion-productos">
      <div aria-hidden="true" className="hidden rounded-lg bg-gray-50 px-2 py-3 text-xs font-medium text-gray-600 lg:grid lg:grid-cols-[minmax(0,1.65fr)_repeat(6,minmax(0,1fr))] lg:gap-2">
        {columnas.map((c, i) => <span key={c} className={i === 0 ? '' : 'text-center'}>{c}</span>)}
      </div>
      {filas.length === 0 && <p className="p-3 text-sm text-gray-600" role="status">No hay productos cargados ni movimientos en este embarque.</p>}
      {filas.map(fila => {
        const { codigo, nombre, retorno, discrepancia } = fila
        const Icon = getProductoIconConfig(codigo).Icon
        return (
          <div key={codigo} className={`${rejilla} my-2 rounded-lg border p-3 text-sm lg:my-0 lg:rounded-none lg:border-0 lg:border-b lg:px-2`} data-testid={`conciliacion-fila-${codigo}`}>
            <h3 className="col-span-2 flex min-w-0 items-center gap-2 font-semibold break-words lg:col-span-1"><Icon size={16} className="shrink-0" />{nombre}</h3>
            <div className="min-w-0 text-center"><span className={etiqueta}>Cargado</span><strong>{fila.cargado}</strong></div>
            <div className="min-w-0 text-center"><span className={etiqueta}>Entregado</span>{fila.entregado}{fila.promociones > 0 && <span className="block text-xs text-gray-600">+ {fila.promociones} promoción</span>}</div>
            <label className="min-w-0 text-center"><span className={etiqueta}>Devueltas</span>
              <input aria-label={`Devueltas · ${nombre}`} type="number" inputMode="numeric" min={0} value={retorno.devueltas} onChange={e => updateRetorno(codigo, 'devueltas', parseInt(e.target.value, 10) || 0)} className={campo} />
            </label>
            {v2 ? <div className="min-w-0 text-center"><span className={etiqueta}>Cambios</span><span data-testid={`cambios-${codigo}`} className="font-semibold">{retorno.cambios}</span></div> : (
              <label className="min-w-0 text-center"><span className={etiqueta}>Cambios</span>
                <input aria-label={`Cambios · ${nombre}`} type="number" inputMode="numeric" min={0} value={retorno.cambios} onChange={e => updateRetorno(codigo, 'cambios', parseInt(e.target.value, 10) || 0)} className={campo} />
              </label>
            )}
            <label className="min-w-0 text-center"><span className={etiqueta}>Filtradas</span>
              <input aria-label={`Filtradas · ${nombre}`} type="number" inputMode="numeric" min={0} value={retorno.rotas} onChange={e => updateRetorno(codigo, 'rotas', parseInt(e.target.value, 10) || 0)} className={campo} />
            </label>
            <div className={`min-w-0 text-center font-bold ${discrepancia > 0 ? 'text-red-600' : discrepancia < 0 ? 'text-green-600' : 'text-gray-500'}`}><span className={etiqueta}>Diferencia</span>{discrepancia > 0 ? `-${discrepancia}` : discrepancia < 0 ? `+${Math.abs(discrepancia)}` : '0'}</div>
          </div>
        )
      })}
      <div className={`${rejilla} rounded-lg bg-gray-50 p-3 font-bold text-sm`} data-testid="conciliacion-productos-totales">
        <span className="col-span-2 lg:col-span-1">Total</span>
        <div className="text-center"><span className={etiqueta}>Cargado</span>{totales.cargado}</div>
        <div className="text-center"><span className={etiqueta}>Entregado</span>{totales.entregado}{totales.promociones > 0 && <span className="block text-xs">+ {totales.promociones} promociones</span>}</div>
        <div className="text-center text-green-600"><span className={etiqueta}>Devueltas</span>{totales.devueltas}</div>
        <div className="text-center text-amber-600"><span className={etiqueta}>Cambios</span>{totales.cambios}</div>
        <div className="text-center text-red-600"><span className={etiqueta}>Filtradas</span>{totales.rotas}</div>
        <div className={`text-center ${totales.diferencia > 0 ? 'text-red-600' : 'text-green-600'}`}><span className={etiqueta}>Diferencia</span>{totales.diferencia > 0 ? `${totales.diferencia} sin cuadrar` : '0 ✅'}</div>
      </div>
    </div>
  )
}
