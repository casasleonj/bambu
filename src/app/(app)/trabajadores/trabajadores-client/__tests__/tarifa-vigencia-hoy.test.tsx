// @tests cambio de tarifa o rol que rige desde hoy (maqueta aprobada por el PO el 2026-12-19): aviso en el formulario y
// confirmación cuando el trabajador ya tiene producción o pagos del día.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { TrabajadorFormModal } from '../trabajador-form-modal'
import type { TrabajadorFormData } from '../types'

const SERGIO: TrabajadorFormData = {
  nombre: 'Sergio', rol: 'EMPACADOR', tipoPago: 'COMISION', usaMoto: false, capacidadKg: 500,
  comPacaAgua: 120, comPacaHielo: 120, comBotellon: 120, comRepartAgua: 0, comRepartHielo: 0, comRepartBotellon: 0,
  salarioFijo: 0, frecuenciaPago: null, diasPago: [], pagoFueraDeCaja: false, telefono: '',
}
const impacto = (extra: Record<string, unknown> = {}) => ({
  dia: '2026-12-19', cajaCerrada: false, comisionAntes: 25_320, comisionDespues: 65_410, pagado: 0, pendienteDespues: 65_410,
  requiereConfirmacion: true, permiteHoy: true, motivoSoloManana: null,
  producciones: [{ produccionId: 'p1', turno: 'MANANA', antes: 25_320, despues: 65_410, items: [
    { producto: 'BOTELLON', unidades: 2, antes: 240, despues: 620 },
    { producto: 'PACA_AGUA', unidades: 209, antes: 25_080, despues: 64_790 },
    { producto: 'PACA_HIELO', unidades: 0, antes: 0, despues: 0 },
  ] }],
  ...extra,
})
const conflicto = (i: Record<string, unknown>) => ({ ok: false, status: 409, json: async () => ({ success: false, error: {
  message: 'Confirma desde cuándo rige la tarifa', code: 'CONFIRMAR_VIGENCIA_TARIFA', vigenciaTarifa: i } }) })
const ok = { ok: true, status: 200, json: async () => ({ success: true, trabajador: { id: 't1' } }) }

const fetchMock = vi.fn()
const onSaved = vi.fn()
const onClose = vi.fn()
beforeEach(() => {
  fetchMock.mockReset(); onSaved.mockReset(); onClose.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
const abrir = () => render(<TrabajadorFormModal open onClose={onClose} onSaved={onSaved} isEdit editingId="t1" initialData={SERGIO} />)
const subirTarifa = () => fireEvent.change(screen.getByLabelText('Com. paca agua'), { target: { value: '310' } })
const cuerpo = (n: number) => JSON.parse(fetchMock.mock.calls[n][1].body as string)

describe('Trabajador: el cambio de tarifa rige desde hoy', () => {
  it('al cambiar una tarifa avisa que rige desde hoy; sin cambios de tarifa no avisa', () => {
    abrir()
    expect(screen.queryByTestId('aviso-tarifa-hoy')).toBeNull()
    subirTarifa()
    expect(screen.getByTestId('aviso-tarifa-hoy')).toHaveTextContent('La tarifa nueva rige desde hoy')
  })

  it('con producción del día: muestra el antes y después y «Aplicar desde hoy» reenvía con vigencia HOY', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto())).mockResolvedValueOnce(ok)
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    const panel = await screen.findByTestId('confirmar-vigencia-tarifa')
    expect(panel).toHaveTextContent('¿Aplicar la tarifa nueva a lo de hoy?')
    expect(panel).toHaveTextContent('Agua · 209 pacas')
    expect(panel).toHaveTextContent('25.320')
    expect(panel).toHaveTextContent('65.410')
    expect(panel).toHaveTextContent('Todavía no se le ha pagado nada hoy')
    expect(cuerpo(0).vigenciaTarifa).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar desde hoy' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(cuerpo(1)).toMatchObject({ comPacaAgua: 310, vigenciaTarifa: 'HOY' })
  })

  it('«Desde mañana» reenvía con vigencia MANANA', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto())).mockResolvedValueOnce(ok)
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    await screen.findByTestId('confirmar-vigencia-tarifa')
    fireEvent.click(screen.getByRole('button', { name: 'Desde mañana' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(cuerpo(1).vigenciaTarifa).toBe('MANANA')
  })

  it('ya pagado y sube: muestra lo pagado y lo que queda pendiente', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto({ pagado: 25_300, pendienteDespues: 40_110 })))
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    const panel = await screen.findByTestId('confirmar-vigencia-tarifa')
    expect(panel).toHaveTextContent('Ya pagado hoy')
    expect(panel).toHaveTextContent('25.300')
    expect(panel).toHaveTextContent('Queda pendiente')
    expect(panel).toHaveTextContent('40.110')
  })

  it.each([
    ['PAGADO_SUPERA', 'Hoy ya se le pagó más de lo que daría la tarifa nueva'],
    ['CAJA_CERRADA', 'La caja de hoy ya se cerró'],
    ['REPARTO_SUPERA_TOTAL', 'lo de los ayudantes de hoy pasa de su comisión'],
  ])('solo desde mañana (%s): no ofrece «Aplicar desde hoy»', async (motivo, texto) => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto({ permiteHoy: false, motivoSoloManana: motivo, pagado: 25_300, comisionDespues: 21_100 }))).mockResolvedValueOnce(ok)
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    const panel = await screen.findByTestId('confirmar-vigencia-tarifa')
    expect(panel).toHaveTextContent('Este cambio rige desde mañana')
    expect(panel).toHaveTextContent(texto)
    expect(screen.queryByRole('button', { name: 'Aplicar desde hoy' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar desde mañana' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(cuerpo(1).vigenciaTarifa).toBe('MANANA')
  })

  it('la tabla lista agua antes que botellón', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto()))
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    const texto = (await screen.findByTestId('confirmar-vigencia-tarifa')).textContent ?? ''
    expect(texto.indexOf('Agua · 209 pacas')).toBeGreaterThan(-1)
    expect(texto.indexOf('Agua · 209 pacas')).toBeLessThan(texto.indexOf('Botellón · 2 botellones'))
  })

  it('antes de guardar no promete «desde hoy» sin condiciones: aclara cuándo rige mañana', () => {
    abrir(); subirTarifa()
    expect(screen.getByTestId('aviso-tarifa-hoy')).toHaveTextContent('salvo que la caja de hoy ya esté cerrada o ya se le haya pagado más de lo que daría la tarifa nueva')
  })

  it.each([
    ['CAJA_CERRADA', 'La caja de hoy ya se cerró'],
    ['PAGADO_SUPERA', 'Hoy ya se le pagó más de lo que daría la tarifa nueva'],
  ])('tras «Cancelar» en solo desde mañana (%s), el aviso del formulario dice que rige desde mañana', async (motivo, texto) => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto({ permiteHoy: false, motivoSoloManana: motivo })))
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    await screen.findByTestId('confirmar-vigencia-tarifa')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    const aviso = screen.getByTestId('aviso-tarifa-hoy')
    expect(aviso).toHaveTextContent('Este cambio rige desde mañana')
    expect(aviso).toHaveTextContent(texto)
    expect(aviso).not.toHaveTextContent('rige desde hoy')
  })

  it('si después cambia otra vez la tarifa, el aviso vuelve a la regla general (ya no sabe si solo es mañana)', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto({ permiteHoy: false, motivoSoloManana: 'PAGADO_SUPERA' })))
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    await screen.findByTestId('confirmar-vigencia-tarifa')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.change(screen.getByLabelText('Com. paca agua'), { target: { value: '400' } })
    expect(screen.getByTestId('aviso-tarifa-hoy')).toHaveTextContent('La tarifa nueva rige desde hoy')
  })

  it('«Cancelar» en la confirmación vuelve al formulario sin guardar', async () => {
    fetchMock.mockResolvedValueOnce(conflicto(impacto({ permiteHoy: false, motivoSoloManana: 'CAJA_CERRADA' })))
    abrir(); subirTarifa()
    fireEvent.click(screen.getByRole('button', { name: /actualizar|guardar/i }))
    await screen.findByTestId('confirmar-vigencia-tarifa')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByTestId('confirmar-vigencia-tarifa')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onSaved).not.toHaveBeenCalled()
  })
})
