// @tests #353 — la oficina marca la recogida del botellón en el pedido a domicilio; la marca solo viaja si aplica.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { previewRequestKey, recogerBotellonEfectivo } from '../preview-request'
import { RecogerBotellonCasilla } from '../workspace-recoger-botellon'
import type { DraftPedido } from '../types'

const draft = (over: Partial<DraftPedido> = {}): DraftPedido => ({
  clienteId: 'c1', negocioId: null, canal: 'DOMICILIO', origen: 'PEDIDO',
  items: [{ producto: 'BOTELLON', cantidad: 1 }], pagos: [], recogerBotellon: true, ...over,
})
const cuerpo = (d: DraftPedido, pedidoId?: string) => JSON.parse(previewRequestKey(d, pedidoId)) as { recogerBotellon?: boolean }

describe('recogida del botellón en el borrador (#353)', () => {
  it('solo cuenta a domicilio y con botellón', () => {
    expect(recogerBotellonEfectivo(draft())).toBe(true)
    expect(recogerBotellonEfectivo(draft({ canal: 'PUNTO' }))).toBe(false)
    expect(recogerBotellonEfectivo(draft({ items: [{ producto: 'PACA_AGUA', cantidad: 2 }] }))).toBe(false)
    expect(recogerBotellonEfectivo(draft({ items: [{ producto: 'BOTELLON', cantidad: 0 }] }))).toBe(false)
    expect(recogerBotellonEfectivo(draft({ recogerBotellon: false }))).toBe(false)
  })

  it('al crear viaja solo si aplica; al editar viaja siempre para poder quitarla', () => {
    expect(cuerpo(draft()).recogerBotellon).toBe(true)
    expect(cuerpo(draft({ canal: 'PUNTO' })).recogerBotellon).toBeUndefined()
    expect(cuerpo(draft({ recogerBotellon: false }), 'p1').recogerBotellon).toBe(false)
    expect(cuerpo(draft(), 'p1').recogerBotellon).toBe(true)
  })
})

describe('RecogerBotellonCasilla (#353)', () => {
  it('marcada explica la recogida con su precio y se puede quitar', () => {
    const onChange = vi.fn()
    render(<RecogerBotellonCasilla marcada precioLinea={10_000} precioConfigurado={10_000} onChange={onChange} />)
    expect(screen.getByTestId('workspace-recoger-botellon-ayuda').textContent).toMatch(/recoge vacío donde el cliente.*10\.000 por botellón/)
    fireEvent.click(screen.getByTestId('workspace-recoger-botellon-check'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('sin marcar dice que el botellón ya está en la planta', () => {
    render(<RecogerBotellonCasilla marcada={false} precioLinea={8_500} precioConfigurado={10_000} onChange={vi.fn()} />)
    expect(screen.getByTestId('workspace-recoger-botellon-ayuda').textContent).toMatch(/ya está en la planta.*8\.500/)
  })

  it('sin precio configurado avisa y no deja marcarla', () => {
    render(<RecogerBotellonCasilla marcada={false} precioLinea={8_500} precioConfigurado={null} onChange={vi.fn()} />)
    expect(screen.getByTestId('workspace-recoger-botellon-sin-precio').textContent).toContain('Domicilio con recogida')
    expect((screen.getByTestId('workspace-recoger-botellon-check') as HTMLInputElement).disabled).toBe(true)
  })

  it('mientras calcula no inventa un precio', () => {
    render(<RecogerBotellonCasilla marcada precioLinea={null} precioConfigurado={undefined} onChange={vi.fn()} />)
    expect(screen.getByTestId('workspace-recoger-botellon-ayuda').textContent).toContain('Calculando precio…')
    expect(screen.queryByTestId('workspace-recoger-botellon-sin-precio')).toBeNull()
  })

  it('sin marcar y mientras carga el precio, no deja marcarla todavía', () => {
    render(<RecogerBotellonCasilla marcada={false} precioLinea={null} precioConfigurado={undefined} onChange={vi.fn()} />)
    expect((screen.getByTestId('workspace-recoger-botellon-check') as HTMLInputElement).disabled).toBe(true)
  })

  it('si el precio de la línea llega antes que la configuración, la ayuda sigue en «Calculando precio…» (QA #1313, observación 2)', () => {
    render(<RecogerBotellonCasilla marcada={false} precioLinea={8500} precioConfigurado={undefined} onChange={vi.fn()} />)
    expect((screen.getByTestId('workspace-recoger-botellon-check') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByTestId('workspace-recoger-botellon-ayuda').textContent).toContain('Calculando precio…')
  })
})
