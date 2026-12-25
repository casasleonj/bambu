// @tests #624 — el conteo del efectivo incluye la moneda de $1.000 con subtotal automático.
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ArqueoCaja, { DENOMINACIONES } from '../arqueo-caja'

describe('conteo del efectivo: moneda de $1.000 (#624)', () => {
  it('está en la lista de denominaciones como moneda y es la mayor de las monedas', () => {
    const monedas = DENOMINACIONES.filter((d) => d.tipo === 'MONEDA').map((d) => d.valor)
    expect(monedas).toEqual([1000, 500, 200, 100, 50])
    expect(DENOMINACIONES.find((d) => d.valor === 1000)?.label).toBe('$1.000')
  })

  it('sumar monedas de $1.000 muestra su subtotal y entra al total contado y a la diferencia', () => {
    const onChange = vi.fn()
    render(<ArqueoCaja efectivoEsperado={7000} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Contar el efectivo' }))
    const sumar = screen.getByRole('button', { name: 'Sumar 1 a $1.000' })
    for (let i = 0; i < 7; i++) fireEvent.click(sumar)
    // el separador de miles depende del idioma del navegador (toLocaleString): se acepta punto o coma
    expect(screen.getByText(/^\$7[.,]000$/, { selector: 'span.text-amber-700' })).toBeInTheDocument()
    const ultimo = onChange.mock.calls.at(-1)![0]
    expect(ultimo.arqueo[1000]).toBe(7)
    expect(ultimo.totalContado).toBe(7000)
    expect(ultimo.diferencia).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Restar 1 de $1.000' }))
    expect(onChange.mock.calls.at(-1)![0].totalContado).toBe(6000)
  })

  it('se combina con billetes y otras monedas en el mismo total', () => {
    const onChange = vi.fn()
    render(<ArqueoCaja efectivoEsperado={0} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Contar el efectivo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $1.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $500' }))
    expect(onChange.mock.calls.at(-1)![0].totalContado).toBe(11500)
  })

  it('#1029: identifica cada cantidad y conserva el subtotal de cantidades altas', () => {
    const onChange = vi.fn()
    render(<ArqueoCaja efectivoEsperado={0} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Contar el efectivo' }))
    fireEvent.change(screen.getByLabelText('Cantidad de $10.000'), { target: { value: '1234' } })
    fireEvent.change(screen.getByLabelText('Cantidad de $1.000'), { target: { value: '7' } })
    expect(onChange.mock.calls.at(-1)![0]).toMatchObject({
      arqueo: { 10000: 1234, 1000: 7 }, totalContado: 12347000,
    })
  })

  it('#1029: cancelar reinicio conserva el conteo; solo aceptar lo vacía', () => {
    const onChange = vi.fn()
    const onConfirm = vi.fn()
    render(<ArqueoCaja efectivoEsperado={10000} onChange={onChange} onConfirm={onConfirm} />)
    fireEvent.click(screen.getByRole('button', { name: 'Contar el efectivo' }))
    fireEvent.change(screen.getByLabelText('Cantidad de $10.000'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByLabelText('Cantidad de $10.000')).toHaveValue(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, reiniciar' }))
    expect(screen.getByLabelText('Cantidad de $10.000')).toHaveValue(null)
    expect(onChange.mock.calls.at(-1)![0].totalContado).toBe(0)
    expect(onConfirm).not.toHaveBeenCalled()
  })
  it('#1029: no muestra un sobrante obsoleto y exige verificar explícitamente un conteo sin cambios', () => {
    const onConfirm = vi.fn()
    const onChange = vi.fn()
    render(<ArqueoCaja efectivoEsperado={628700} initialArqueo={{100000:6,50000:1}}
      onChange={onChange} onConfirm={onConfirm} revisar comparar={false} ultimoConteo={650000} />)
    fireEvent.click(screen.getByRole('button', { name: 'Revisar conteo' }))
    expect(screen.queryByText(/Sobra.*21[.,]300|Sobran.*21[.,]300/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Confirmar conteo sin cambios' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a contar' }))
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, confirmar' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(onConfirm).toHaveBeenCalledWith(true)
  })

  it('#1029: sin conexión se editan las denominaciones como borrador, sin confirmar', () => {
    const onConfirm = vi.fn(), onChange = vi.fn()
    render(<ArqueoCaja efectivoEsperado={628700} initialArqueo={{100000:6,50000:1}}
      onChange={onChange} onConfirm={onConfirm} comparar={false} puedeConfirmar={false} revisar />)
    fireEvent.click(screen.getByRole('button', { name: 'Revisar conteo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restar 1 de $100.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)![0].totalContado).toBe(550000)
  })

  it('#1029: una consulta pendiente no cierra el formulario ni borra lo contado', () => {
    const onConfirm = vi.fn(), onChange = vi.fn()
    const props = { efectivoEsperado: 20000, onChange, onConfirm }
    const vista = render(<ArqueoCaja {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Contar el efectivo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    vista.rerender(<ArqueoCaja {...props} comparar={false} puedeConfirmar={false} verificando />)
    const esperar = screen.getByRole('button', { name: 'Verificando efectivo…' })
    expect(esperar).toBeDisabled()
    fireEvent.click(esperar)
    expect(screen.getByLabelText('Cantidad de $10.000')).toHaveValue(1)
    expect(onConfirm).not.toHaveBeenCalled()
    vista.rerender(<ArqueoCaja {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

})
