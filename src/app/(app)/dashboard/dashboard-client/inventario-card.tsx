'use client'

import Link from 'next/link'
import type { InventarioTablero, FuenteInventario } from '@/lib/inventario-tablero'

/**
 * #756 (dentro de #630) — tarjeta «Inventario» del tablero. Maquetas aprobadas por el PO el 13-dic-2026.
 * - Muestra agua, hielo y botellones llenos con la base de la cifra debajo.
 * - Días sin cierre: aviso ámbar con el último cierre y los días que faltan. Base en conteo «del día»: aviso azul.
 * - Negativo en rojo con aviso (sin recorte a cero). Cierre del día ya hecho: etiqueta «Contado».
 * - Mientras carga, bloques grises; si la lectura falla, ningún número (para no confundirlo con cero) y Reintentar.
 */

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/** 'YYYY-MM-DD' → «vie 12-dic». Sin Intl para que servidor y navegador escriban lo mismo. */
export function fmtDia(dia: string): string {
  const [y, m, d] = dia.split('-').map(Number)
  const semana = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return `${DIAS[semana]} ${d}-${MESES[m - 1]}`
}

/** Instante ISO → «7:10 p. m.» en Bogotá (UTC−5, sin horario de verano). */
export function fmtHora(iso: string): string {
  const t = new Date(Date.parse(iso) - 5 * 3_600_000)
  const h24 = t.getUTCHours()
  const h = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h}:${String(t.getUTCMinutes()).padStart(2, '0')} ${h24 < 12 ? 'a. m.' : 'p. m.'}`
}

const TEORICAS: ReadonlySet<FuenteInventario> = new Set(['TEORICO', 'CONTEO_DIA_MAS_TEORICO'])

function listaDias(dias: string[]): string {
  if (dias.length > 3) return `${dias.length} días, desde el ${fmtDia(dias[0])}`
  const f = dias.map((d) => `el ${fmtDia(d)}`)
  return f.length <= 1 ? (f[0] ?? '') : `${f.slice(0, -1).join(', ')} y ${f[f.length - 1]}`
}

type Tono = 'ambar' | 'azul' | 'rojo'
interface Aviso {
  tono: Tono
  titulo: string
  lineas: string[]
  boton: { texto: string; href: string }
}

/** Lo que la tarjeta dice debajo de las cifras y, si aplica, el aviso. Exportado para probarlo sin DOM. */
export function describirInventario(inv: InventarioTablero, hoy: string): { chip: 'CONTADO' | 'ESTIMADO' | null; base: string; aviso: Aviso | null } {
  const esHoy = inv.dia === hoy
  const loDel = esHoy ? 'lo de hoy' : `lo del ${fmtDia(inv.dia)}`
  const teorico = Object.values(inv.fuente).some((f) => TEORICAS.has(f))
  const n = inv.diasSinCierre.length

  let base: string
  if (inv.modo === 'CONTADO_CIERRE') {
    const hora = inv.cierreRegistradoEn ? `, ${fmtHora(inv.cierreRegistradoEn)}` : ''
    base = `Conteo del cierre ${esHoy ? 'de hoy' : 'del'} ${fmtDia(inv.dia)}${hora}`
  } else if (inv.modo === 'AL_DIA') {
    base = inv.ultimoCierreDia ? `Base: cierre del ${fmtDia(inv.ultimoCierreDia)} + ${loDel}` : `Base: stock inicial configurado + ${loDel}`
  } else if (teorico && inv.ultimoCierreDia) {
    base = `Estimado: último cierre del ${fmtDia(inv.ultimoCierreDia)} · ${n} ${n === 1 ? 'día' : 'días'} sin cerrar`
  } else {
    base = inv.conteoDiaDe ? `Base: conteo final del día en Producción, ${fmtDia(inv.conteoDiaDe)}` : `Estimado + ${loDel}`
  }

  const chip = inv.modo === 'CONTADO_CIERRE' ? 'CONTADO' : inv.modo === 'ESTIMADO' ? 'ESTIMADO' : null

  const negativos = [
    inv.agua < 0 && 'agua',
    inv.hielo < 0 && 'hielo',
    inv.botellon < 0 && 'botellones llenos',
  ].filter((x): x is string => typeof x === 'string')
  const faltaCerrar = n > 0 ? `Falta cerrar ${listaDias(inv.diasSinCierre)}.` : null

  let aviso: Aviso | null = null
  if (negativos.length > 0) {
    aviso = {
      tono: 'rojo',
      titulo: 'Revisar: da menos de cero',
      lineas: [
        `Lo entregado supera lo registrado en ${negativos.join(', ')}. Puede faltar un registro de producción o un cierre.`,
        ...(faltaCerrar ? [faltaCerrar] : []),
      ],
      boton: { texto: 'Ir a Producción', href: '/produccion' },
    }
  } else if (inv.modo === 'ESTIMADO' && teorico) {
    aviso = {
      tono: 'ambar',
      titulo: 'Cifra estimada, no es un conteo',
      lineas: [
        `${faltaCerrar ?? 'Hay días sin cierre.'} Se calculó con lo producido y entregado esos días.`,
        ...(inv.entregasAproximadas > 0
          ? [`${inv.entregasAproximadas} ${inv.entregasAproximadas === 1 ? 'entrega de esos días se contó' : 'entregas de esos días se contaron'} sin fecha exacta.`]
          : []),
      ],
      boton: { texto: 'Ir a Cierres', href: '/cierre' },
    }
  } else if (inv.modo === 'ESTIMADO' && inv.conteoDiaDe) {
    aviso = {
      tono: 'azul',
      titulo: 'Base: conteo de Producción',
      lineas: [`El ${fmtDia(inv.conteoDiaDe)} no tiene cierre. Se usó el conteo final marcado «del día».`],
      boton: { texto: 'Ir a Cierres', href: '/cierre' },
    }
  }
  return { chip, base, aviso }
}

const TONO: Record<Tono, string> = {
  ambar: 'border-amber-200 bg-amber-50 text-amber-900',
  azul: 'border-blue-200 bg-blue-50 text-blue-900',
  rojo: 'border-red-200 bg-red-50 text-red-900',
}

function Casilla({ nombre, cantidad, unidad, fondo, color }: { nombre: string; cantidad: number; unidad: string; fondo: string; color: string }) {
  return (
    <div className={`${fondo} px-1 py-3 rounded-xl text-center`}>
      <p className="text-sm text-gray-500 mb-1">{nombre}</p>
      <p className={`text-2xl sm:text-3xl font-bold tabular-nums ${cantidad < 0 ? 'text-red-600' : color}`}>{cantidad}</p>
      <p className="text-xs text-gray-400">{unidad}</p>
    </div>
  )
}

export function InventarioCard({
  inventario,
  cargando,
  hoy,
  onReintentar,
  legado,
}: {
  /** `null`: el servidor no pudo calcularlo. `undefined`: lectura sin este campo (formato anterior). */
  inventario: InventarioTablero | null | undefined
  cargando: boolean
  hoy: string
  onReintentar: () => void
  /** Cifras del formato anterior, solo para una lectura que no trae `inventario`. */
  legado?: { agua: number; hielo: number }
}) {
  const titulo = <h2 className="text-lg font-semibold text-gray-800">Inventario</h2>

  if (cargando) {
    return (
      <div className="bg-white p-5 rounded-xl shadow-sm" aria-busy="true">
        <div className="mb-4">{titulo}</div>
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => <div key={i} className="h-[88px] rounded-xl bg-gray-100 motion-safe:animate-pulse" />)}
        </div>
        <p className="text-xs text-gray-500 mt-3 text-center">Calculando inventario…</p>
      </div>
    )
  }

  if (inventario === undefined && legado) {
    // Lectura guardada con el formato anterior: se muestra como antes, sin
    // inventar base ni avisos que esa lectura no trae.
    return (
      <div className="bg-white p-5 rounded-xl shadow-sm">
        <div className="mb-4">{titulo}</div>
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-blue-50 p-4 rounded-xl text-center">
            <p className="text-sm text-gray-500 mb-1">Agua</p>
            <p className="text-3xl font-bold text-blue-600">{legado.agua}</p>
            <p className="text-xs text-gray-400">pacas</p>
          </div>
          <div className="bg-cyan-50 p-4 rounded-xl text-center">
            <p className="text-sm text-gray-500 mb-1">Hielo</p>
            <p className="text-3xl font-bold text-cyan-600">{legado.hielo}</p>
            <p className="text-xs text-gray-400">pacas</p>
          </div>
        </div>
        <p className="text-xs text-gray-400 mt-3 text-center">Stock inicial + Producción - Ventas entregadas</p>
        <Link href="/produccion" className="block mt-3 text-center text-sm text-blue-600 hover:underline">Registrar producción</Link>
      </div>
    )
  }

  if (!inventario) {
    return (
      <div className="bg-white p-5 rounded-xl shadow-sm">
        <div className="mb-4">{titulo}</div>
        <div role="alert" className={`rounded-lg border p-3 text-sm ${TONO.rojo}`}>
          <p className="font-semibold">No se pudo calcular el inventario</p>
          <p className="mt-1 text-xs">No se muestra ninguna cifra para no confundir con cero. Revisa la conexión e intenta otra vez.</p>
          <button
            type="button"
            onClick={onReintentar}
            className="mt-2 min-h-[44px] w-full rounded-lg bg-red-600 px-3 text-sm font-medium text-white hover:bg-red-700"
          >
            Reintentar
          </button>
        </div>
      </div>
    )
  }

  const { chip, base, aviso } = describirInventario(inventario, hoy)
  return (
    <div className="bg-white p-5 rounded-xl shadow-sm">
      <div className="flex items-center justify-between gap-2 mb-4">
        {titulo}
        {chip === 'CONTADO' && <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-semibold text-green-800">Contado</span>}
        {chip === 'ESTIMADO' && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700">Estimado</span>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Casilla nombre="Agua" cantidad={inventario.agua} unidad="pacas" fondo="bg-blue-50" color="text-blue-600" />
        <Casilla nombre="Hielo" cantidad={inventario.hielo} unidad="pacas" fondo="bg-cyan-50" color="text-cyan-600" />
        <Casilla nombre="Botellón" cantidad={inventario.botellon} unidad="llenos" fondo="bg-violet-50" color="text-violet-600" />
      </div>
      <p className="text-xs text-gray-500 mt-3 text-center">{base}</p>
      {aviso && (
        <div role={aviso.tono === 'rojo' ? 'alert' : 'status'} className={`mt-3 rounded-lg border p-3 text-sm ${TONO[aviso.tono]}`}>
          <p className="font-semibold">{aviso.titulo}</p>
          {aviso.lineas.map((l) => <p key={l} className="mt-1 text-xs">{l}</p>)}
          <Link
            href={aviso.boton.href}
            className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-lg border border-current px-3 text-sm font-medium"
          >
            {aviso.boton.texto}
          </Link>
        </div>
      )}
      <Link href="/produccion" className="block mt-3 text-center text-sm text-blue-600 hover:underline">Registrar producción</Link>
    </div>
  )
}
