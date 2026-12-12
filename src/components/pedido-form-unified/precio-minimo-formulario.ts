/**
 * #1205 / #1197: regla de precio mínimo del formulario de pedido (crear y editar).
 *
 * Es la misma regla que aplica el servidor (D5 de #1060, `encontrarViolacionesPrecioMinimo`),
 * con las dos diferencias que tenía el formulario corregidas:
 *  - Un precio escrito a mano cuenta como origen `manual`, como lo trata el servidor
 *    (`precioManual` gana a cualquier otro origen). Antes se usaba el origen que devolvía
 *    el resolver (base/volumen/cliente), así que un precio escrito sobre un cliente con
 *    precio especial no se revisaba y el admin autorizado quedaba bloqueado en pantalla.
 *  - Al editar, solo se revisan las líneas que cambian (`lineaSinCambio`, la misma regla
 *    compartida que usa `ActualizarPedidoUseCase`). Una línea vieja que no se toca se
 *    guarda tal cual en el servidor, así que la pantalla no la bloquea: solo la anota.
 */

import { lineaSinCambio } from '@/lib/pedido-edicion-items'
import {
  encontrarViolacionesPrecioMinimo,
  type OrigenPrecio,
  type VioladorPrecioMinimo,
} from '@/modules/pedidos/domain/services/precio-minimo.service'
import type { Canal, PrecioTier } from '@/modules/pedidos/domain/types'

/** El origen llega como `string` desde el resolver; solo los valores conocidos entran a la regla. */
export function esOrigenPrecio(valor: string | undefined): valor is OrigenPrecio {
  return valor === 'manual' || valor === 'cliente' || valor === 'volumen' || valor === 'base'
}

export interface LineaFormularioPrecio {
  codigo: string
  cantidad: number
  /** Precio que se ve en la línea (el escrito a mano o el resuelto). */
  precio: number
  /** Precio escrito a mano en el formulario, si lo hay. */
  precioManual?: number
  /** Origen que devolvió `/api/precios/resolver` para esta línea. */
  origenResuelto?: string
}

/** Línea del pedido tal como estaba guardada (solo al editar). */
export interface LineaInicialPrecio {
  cantidad: number
  /** Solo viene cuando el precio guardado fue manual. */
  precioManual?: number
}

export interface EvaluacionPrecioMinimo {
  /** Bloquean el guardado: el servidor las rechazaría. */
  bloquean: VioladorPrecioMinimo[]
  /** Al editar: líneas sin cambio por debajo del mínimo vigente. El servidor las mantiene. */
  historicas: VioladorPrecioMinimo[]
  /** Precio manual bajo el mínimo que el admin autorizado puede guardar (#1195). */
  autorizadas: VioladorPrecioMinimo[]
}

export interface ParametrosEvaluacion {
  lineas: ReadonlyArray<LineaFormularioPrecio>
  /** Solo al editar: líneas guardadas, por código de producto. */
  iniciales?: Readonly<Record<string, LineaInicialPrecio>>
  canal: Canal
  tabla: Readonly<Record<string, PrecioTier[]>>
  /** Admin con permiso vigente de autorizar precios bajo el mínimo. */
  permiteManualValido: boolean
  /** Rechazo del servidor al último guardado (E8): su mínimo es el vigente. */
  rechazoServidor?: ReadonlyArray<VioladorPrecioMinimo>
}

export function evaluarPrecioMinimoFormulario(p: ParametrosEvaluacion): EvaluacionPrecioMinimo {
  const resultado: EvaluacionPrecioMinimo = { bloquean: [], historicas: [], autorizadas: [] }
  const tablaCargada = Object.keys(p.tabla).length > 0

  for (const linea of p.lineas) {
    if (linea.cantidad <= 0 || linea.precio <= 0) continue

    // E8: el servidor ya dijo que este precio no pasa con esta cantidad. Se mantiene hasta
    // que el precio llegue a su mínimo o cambie la cantidad (otro tramo: se revisa de nuevo).
    const rechazo = p.rechazoServidor?.find((v) => v.codigo === linea.codigo && v.cantidad === linea.cantidad)
    if (rechazo && linea.precio < rechazo.minimo) {
      resultado.bloquean.push({ ...rechazo, precio: linea.precio })
      continue
    }

    if (!tablaCargada) continue
    const origen: OrigenPrecio | null = linea.precioManual !== undefined
      ? 'manual'
      : esOrigenPrecio(linea.origenResuelto) ? linea.origenResuelto : null
    if (origen === null) continue

    const [violacion] = encontrarViolacionesPrecioMinimo(
      [{ codigo: linea.codigo, cantidad: linea.cantidad, precio: linea.precio, origen }],
      p.canal,
      p.tabla,
    )
    if (!violacion) continue

    if (p.iniciales) {
      const inicial = p.iniciales[linea.codigo]
      const previo = inicial
        ? { cantidad: inicial.cantidad, precio: inicial.precioManual ?? 0, precioOrigen: inicial.precioManual !== undefined ? 'manual' : 'base' }
        : undefined
      if (lineaSinCambio(previo, { cantidad: linea.cantidad, precioManual: linea.precioManual })) {
        resultado.historicas.push(violacion)
        continue
      }
    }

    if (p.permiteManualValido && origen === 'manual') resultado.autorizadas.push(violacion)
    else resultado.bloquean.push(violacion)
  }
  return resultado
}

/** Lee las `violaciones` de la respuesta 422 `PRECIO_BAJO_MINIMO`; ignora lo que no tenga la forma esperada. */
export function leerViolacionesRechazo(valor: unknown): VioladorPrecioMinimo[] {
  if (!Array.isArray(valor)) return []
  const out: VioladorPrecioMinimo[] = []
  for (const v of valor) {
    if (typeof v !== 'object' || v === null) continue
    const { codigo, cantidad, precio, minimo, canal } = v as Record<string, unknown>
    if (typeof codigo !== 'string' || typeof cantidad !== 'number' || typeof precio !== 'number' || typeof minimo !== 'number') continue
    if (canal !== 'PUNTO' && canal !== 'DOMICILIO') continue
    out.push({ codigo, cantidad, precio, minimo, canal })
  }
  return out
}

const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`
const nombreCanal = (c: Canal) => (c === 'DOMICILIO' ? 'domicilio' : 'punto')

export const textoLineaBloqueada = (v: VioladorPrecioMinimo) =>
  `Mínimo para ${nombreCanal(v.canal)}: ${pesos(v.minimo)} por unidad. Sube el precio para guardar.`
export const textoLineaHistorica = (v: VioladorPrecioMinimo) =>
  `Precio guardado antes del mínimo (${pesos(v.minimo)}). Se mantiene mientras no cambies esta línea.`
export const TEXTO_LINEA_AUTORIZADA = 'Precio bajo el mínimo autorizado por ti. Queda registrado con tu nombre.'
