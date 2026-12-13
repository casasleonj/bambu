// @tests #1205 — aviso de precio mínimo al EDITAR en el formulario clásico (maqueta aprobada por el PO
// 2026-12-12, escenarios E1–E10). La regla es la del servidor (`ActualizarPedidoUseCase`): solo se revisan
// las líneas que cambian y un precio escrito a mano cuenta como `manual`.
import { describe, it, expect } from 'vitest'
import {
  evaluarPrecioMinimoFormulario,
  leerViolacionesRechazo,
  textoLineaBloqueada,
  textoLineaHistorica,
  type ParametrosEvaluacion,
} from '../precio-minimo-formulario'
import type { PrecioTier } from '@/modules/pedidos/domain/types'

// Paca de agua: tramo 1–4 con mínimo 2300 y tramo 5+ con mínimo 2100. Paca de hielo: mínimo 2500.
const TABLA: Record<string, PrecioTier[]> = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 4, precio: 2800, canal: 'AMBOS', precioMinimo: 2300 },
    { cantMin: 5, cantMax: null, precio: 2600, canal: 'AMBOS', precioMinimo: 2100 },
  ],
  PACA_HIELO: [{ cantMin: 1, cantMax: null, precio: 3000, canal: 'AMBOS', precioMinimo: 2500 }],
}

const base = (over: Partial<ParametrosEvaluacion> = {}): ParametrosEvaluacion => ({
  lineas: [],
  canal: 'DOMICILIO',
  tabla: TABLA,
  permiteManualValido: false,
  ...over,
})

describe('#1205 · precio mínimo al editar', () => {
  it('E1: un precio escrito bajo el mínimo bloquea al editar, con el mínimo del tramo', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, precioManual: 2000, origenResuelto: 'volumen' }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r.bloquean).toEqual([{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, minimo: 2300, canal: 'DOMICILIO' }])
    expect(textoLineaBloqueada(r.bloquean[0])).toBe('Mínimo para domicilio: $2.300 por unidad. Sube el precio para guardar.')
  })

  it('E1: bloquea aunque el resolver aún no haya respondido (sin origen resuelto)', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, precioManual: 2000 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r.bloquean).toHaveLength(1)
  })

  it('E2: con el precio en el mínimo o más no bloquea', () => {
    for (const precio of [2300, 2800]) {
      const r = evaluarPrecioMinimoFormulario(base({
        lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio, precioManual: precio }],
        iniciales: { PACA_AGUA: { cantidad: 2 } },
      }))
      expect(r).toEqual({ bloquean: [], historicas: [], autorizadas: [] })
    }
  })

  it('E3: al cambiar la cantidad se usa el mínimo del tramo nuevo', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 6, precio: 2200, precioManual: 2200 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r.bloquean).toEqual([])
    const r2 = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 6, precio: 2000, precioManual: 2000 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r2.bloquean[0]?.minimo).toBe(2100)
  })

  it('E4: una línea vieja sin tocar bajo el mínimo no bloquea; queda como nota', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [
        { codigo: 'PACA_HIELO', cantidad: 3, precio: 2200, precioManual: 2200 },
        { codigo: 'PACA_AGUA', cantidad: 2, precio: 2800, origenResuelto: 'volumen' },
      ],
      iniciales: { PACA_HIELO: { cantidad: 3, precioManual: 2200 }, PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r.bloquean).toEqual([])
    expect(r.historicas.map((v) => v.codigo)).toEqual(['PACA_HIELO'])
    expect(textoLineaHistorica(r.historicas[0])).toBe('Precio guardado antes del mínimo ($2.500). Se mantiene mientras no cambies esta línea.')
  })

  it('E5: si se toca la línea vieja (precio o cantidad) vuelve a bloquear', () => {
    const iniciales = { PACA_HIELO: { cantidad: 3, precioManual: 2200 } }
    const otroPrecio = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_HIELO', cantidad: 3, precio: 2300, precioManual: 2300 }], iniciales,
    }))
    const otraCantidad = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_HIELO', cantidad: 4, precio: 2200, precioManual: 2200 }], iniciales,
    }))
    expect(otroPrecio.bloquean).toHaveLength(1)
    expect(otraCantidad.bloquean).toHaveLength(1)
  })

  it('E6: el precio especial del cliente no se revisa', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 1900, origenResuelto: 'cliente' }],
      iniciales: { PACA_AGUA: { cantidad: 1 } },
    }))
    expect(r.bloquean).toEqual([])
  })

  it('E6: pero un precio escrito a mano sobre un cliente con precio especial sí se revisa (el servidor lo trata como manual)', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 1900, precioManual: 1900, origenResuelto: 'cliente' }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    }))
    expect(r.bloquean).toHaveLength(1)
  })

  it('E7: el admin autorizado no queda bloqueado; su precio queda como nota azul', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, precioManual: 2000, origenResuelto: 'volumen' }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
      permiteManualValido: true,
    }))
    expect(r.bloquean).toEqual([])
    expect(r.autorizadas).toHaveLength(1)
  })

  it('E7: el permiso del admin no cubre un precio de tabla bajo el mínimo', () => {
    const tabla: Record<string, PrecioTier[]> = { PACA_AGUA: [{ cantMin: 1, cantMax: null, precio: 2000, canal: 'AMBOS', precioMinimo: 2300 }] }
    const r = evaluarPrecioMinimoFormulario(base({
      tabla,
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, origenResuelto: 'volumen' }],
      iniciales: { PACA_AGUA: { cantidad: 1 } },
      permiteManualValido: true,
    }))
    expect(r.bloquean).toHaveLength(1)
  })

  it('E8: el rechazo del servidor bloquea con su mínimo hasta corregir el precio o cambiar la cantidad', () => {
    const rechazoServidor = [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' as const }]
    const sigue = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, precioManual: 2400 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
      rechazoServidor,
    }))
    expect(sigue.bloquean).toEqual([{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' }])
    const corregido = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2500, precioManual: 2500 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
      rechazoServidor,
    }))
    expect(corregido.bloquean).toEqual([])
  })

  it('E8: el rechazo del servidor se muestra aunque la tabla no haya cargado', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      tabla: {},
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, precioManual: 2400 }],
      rechazoServidor: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' }],
    }))
    expect(r.bloquean).toHaveLength(1)
  })

  it('al crear (sin líneas iniciales) se revisan todas las líneas como antes (#1180)', () => {
    const r = evaluarPrecioMinimoFormulario(base({
      lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, precioManual: 2000 }],
    }))
    expect(r.bloquean).toHaveLength(1)
    expect(r.historicas).toEqual([])
  })

  it('sin tabla cargada, sin cantidad o sin precio no se evalúa (el servidor valida igual)', () => {
    expect(evaluarPrecioMinimoFormulario(base({ tabla: {}, lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2000, precioManual: 2000 }] })).bloquean).toEqual([])
    expect(evaluarPrecioMinimoFormulario(base({ lineas: [{ codigo: 'PACA_AGUA', cantidad: 0, precio: 2000, precioManual: 2000 }] })).bloquean).toEqual([])
    expect(evaluarPrecioMinimoFormulario(base({ lineas: [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 0 }] })).bloquean).toEqual([])
  })

  it('lee solo violaciones bien formadas de la respuesta 422', () => {
    expect(leerViolacionesRechazo([
      { codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' },
      { codigo: 'PACA_HIELO', cantidad: 2, precio: 'x', minimo: 2500, canal: 'DOMICILIO' },
      { codigo: 'BOTELLON', cantidad: 1, precio: 1, minimo: 2, canal: 'OTRO' },
      null,
    ])).toEqual([{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' }])
    expect(leerViolacionesRechazo(undefined)).toEqual([])
  })
})
