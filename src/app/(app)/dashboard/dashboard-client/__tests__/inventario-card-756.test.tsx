// @tests #756 — textos y estados de la tarjeta Inventario (maquetas aprobadas 13-dic-2026).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { InventarioCard, describirInventario, fmtDia, fmtHora } from '../inventario-card'
import type { InventarioTablero } from '@/lib/inventario-tablero'

const inv = (over: Partial<InventarioTablero> = {}): InventarioTablero => ({
  dia: '2026-12-13', agua: 102, hielo: 48, botellon: 30, modo: 'AL_DIA',
  fuente: { PACA_AGUA: 'CIERRE_PREVIO', PACA_HIELO: 'CIERRE_PREVIO', BOTELLON: 'CIERRE_PREVIO' },
  ultimoCierreDia: '2026-12-12', diasSinCierre: [], conteoDiaDe: null, entregasAproximadas: 0, cierreRegistradoEn: null,
  ...over,
})
const HOY = '2026-12-13'

describe('#756 tarjeta Inventario', () => {
  it('formatos de fecha y hora sin depender del navegador', () => {
    expect(fmtDia('2026-12-12')).toBe('sáb 12-dic')
    expect(fmtHora('2026-12-14T00:10:00Z')).toBe('7:10 p. m.')
    expect(fmtHora('2026-12-13T05:05:00Z')).toBe('12:05 a. m.')
  })

  it('al día: base gris, sin etiqueta ni aviso', () => {
    const d = describirInventario(inv(), HOY)
    expect(d).toEqual({ chip: null, base: 'Base: cierre del sáb 12-dic + lo de hoy', aviso: null })
  })

  it('días sin cierre: estimado ámbar con días y entregas aproximadas', () => {
    const d = describirInventario(inv({
      modo: 'ESTIMADO', ultimoCierreDia: '2026-12-10', diasSinCierre: ['2026-12-11', '2026-12-12'], entregasAproximadas: 3,
      fuente: { PACA_AGUA: 'TEORICO', PACA_HIELO: 'TEORICO', BOTELLON: 'TEORICO' },
    }), HOY)
    expect(d.chip).toBe('ESTIMADO')
    expect(d.base).toBe('Estimado: último cierre del jue 10-dic · 2 días sin cerrar')
    expect(d.aviso?.tono).toBe('ambar')
    expect(d.aviso?.lineas).toEqual([
      'Falta cerrar el vie 11-dic y el sáb 12-dic. Se calculó con lo producido y entregado esos días.',
      '3 entregas de esos días se contaron sin fecha exacta.',
    ])
    expect(d.aviso?.boton.href).toBe('/cierre')
  })

  it('base en conteo «del día»: aviso azul', () => {
    const d = describirInventario(inv({
      modo: 'ESTIMADO', ultimoCierreDia: '2026-12-11', diasSinCierre: ['2026-12-12'], conteoDiaDe: '2026-12-12',
      fuente: { PACA_AGUA: 'CONTEO_DIA', PACA_HIELO: 'CONTEO_DIA', BOTELLON: 'CONTEO_DIA' },
    }), HOY)
    expect(d.base).toBe('Base: conteo final del día en Producción, sáb 12-dic')
    expect(d.aviso?.tono).toBe('azul')
  })

  it('cierre de hoy: etiqueta Contado y hora del cierre', () => {
    const d = describirInventario(inv({ modo: 'CONTADO_CIERRE', ultimoCierreDia: HOY, cierreRegistradoEn: '2026-12-14T00:10:00Z' }), HOY)
    expect(d.chip).toBe('CONTADO')
    expect(d.base).toBe('Conteo del cierre de hoy dom 13-dic, 7:10 p. m.')
  })

  it('negativo: número en rojo y aviso que manda a Producción', () => {
    render(<InventarioCard inventario={inv({ agua: -6 })} cargando={false} hoy={HOY} onReintentar={() => {}} />)
    expect(screen.getByText('-6').className).toContain('text-red-600')
    // Aviso persistente: status, no alert. Un alert aquí choca con el aviso de fallo de
    // actualización del tablero (e2e/dashboard-cobros-526, «una sola alerta en main»).
    expect(screen.getByRole('status')).toHaveTextContent('Revisar: da menos de cero')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('link', { name: 'Ir a Producción' })).toHaveAttribute('href', '/produccion')
  })

  it('muestra botellones llenos', () => {
    render(<InventarioCard inventario={inv()} cargando={false} hoy={HOY} onReintentar={() => {}} />)
    expect(screen.getByText('Botellón')).toBeInTheDocument()
    expect(screen.getByText('30')).toBeInTheDocument()
    expect(screen.getByText('llenos')).toBeInTheDocument()
  })

  it('error: ningún número y Reintentar', () => {
    const reintentar = vi.fn()
    render(<InventarioCard inventario={null} cargando={false} hoy={HOY} onReintentar={reintentar} />)
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo calcular el inventario')
    expect(screen.queryByText('0')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(reintentar).toHaveBeenCalledOnce()
  })

  it('cargando: bloques grises, sin cifras', () => {
    render(<InventarioCard inventario={inv()} cargando hoy={HOY} onReintentar={() => {}} />)
    expect(screen.getByText('Calculando inventario…')).toBeInTheDocument()
    expect(screen.queryByText('102')).toBeNull()
  })

  it('lectura del formato anterior (sin inventario): tarjeta de antes, sin aviso de error', () => {
    render(<InventarioCard inventario={undefined} cargando={false} hoy={HOY} onReintentar={() => {}} legado={{ agua: 97, hielo: 40 }} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('97')).toBeInTheDocument()
    expect(screen.queryByText('Botellón')).toBeNull()
  })
})
