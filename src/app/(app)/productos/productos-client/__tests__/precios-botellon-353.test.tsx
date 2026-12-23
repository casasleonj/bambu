// @tests #353 — Productos muestra los tres precios finales del botellón y guarda «Domicilio con recogida».
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PreciosBotellon } from '../precios-botellon'
import type { Producto } from '../types'

const botellon = (over: Partial<Producto> = {}): Producto => ({
  id: 'b1', codigo: 'BOTELLON', nombre: 'Botellón', descripcion: null, unidad: 'und', contenido: '20 L',
  aplicaDomicilio: true, sobreCostoDomicilio: 2500, precioBase: 7500, precioRecogidaDomicilio: null,
  precios: [
    { id: 't1', productoId: 'b1', canal: 'PUNTO', cantMin: 1, cantMax: null, precio: 7500, precioMinimo: null, activo: true },
    { id: 't2', productoId: 'b1', canal: 'DOMICILIO', cantMin: 1, cantMax: null, precio: 8500, precioMinimo: null, activo: true },
  ],
  ...over,
})
const texto = (id: string) => screen.getByTestId(id).textContent ?? ''

describe('PreciosBotellon (#353)', () => {
  it('muestra en punto y desde la planta según los rangos vigentes', () => {
    render(<PreciosBotellon producto={botellon()} isAdmin onGuardarRecogida={vi.fn()} />)
    expect(texto('precio-botellon-punto')).toMatch(/7\.500/)
    expect(texto('precio-botellon-planta')).toMatch(/8\.500/)
    expect(screen.getByTestId('precio-botellon-recogida-falta')).toBeTruthy()
  })

  it('con el único rango de hoy (ambos canales a 7.500) lo dice tal cual', () => {
    render(<PreciosBotellon producto={botellon({ precios: [{ id: 't', productoId: 'b1', canal: 'AMBOS', cantMin: 1, cantMax: null, precio: 7500, precioMinimo: 7500, activo: true }] })} isAdmin onGuardarRecogida={vi.fn()} />)
    expect(texto('precio-botellon-punto')).toMatch(/7\.500/)
    expect(texto('precio-botellon-planta')).toMatch(/7\.500/)
  })

  it('guarda el precio con recogida', async () => {
    const guardar = vi.fn(async () => true)
    render(<PreciosBotellon producto={botellon()} isAdmin onGuardarRecogida={guardar} />)
    const input = screen.getByTestId('precio-botellon-recogida-input')
    fireEvent.change(input, { target: { value: '10000' } })
    fireEvent.blur(input)
    await waitFor(() => expect(guardar).toHaveBeenCalledWith(10_000))
  })

  it('no guarda un precio con recogida menor que desde la planta', () => {
    const guardar = vi.fn(async () => true)
    render(<PreciosBotellon producto={botellon()} isAdmin onGuardarRecogida={guardar} />)
    const input = screen.getByTestId('precio-botellon-recogida-input')
    fireEvent.change(input, { target: { value: '8000' } })
    fireEvent.blur(input)
    expect(guardar).not.toHaveBeenCalled()
    expect(texto('precio-botellon-recogida-error')).toContain('no puede ser menor')
  })

  it('quien no es administrador solo lo ve', () => {
    render(<PreciosBotellon producto={botellon({ precioRecogidaDomicilio: '10000' })} isAdmin={false} onGuardarRecogida={vi.fn()} />)
    expect(screen.queryByTestId('precio-botellon-recogida-input')).toBeNull()
    expect(texto('precio-botellon-recogida')).toMatch(/10\.000/)
  })
})
