import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ create: vi.fn(), notifyEvent: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { pedidoExcepcionCredito: { create: mocks.create } } }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: mocks.notifyEvent }))
import { SolicitarExcepcionCreditoUseCase } from '../SolicitarExcepcionCreditoUseCase'

describe('Solicitud excepción de crédito — privacidad del aviso', () => {
  it('preserva motivo/nota en el expediente, no los envía ni enlaza el ID en el aviso push', async () => {
    const consulta = { execute: vi.fn().mockResolvedValue({
      errorDeuda: true, limite: 3, count: 3, outstandingAmount: 30000,
    }) }
    mocks.create.mockResolvedValue({ id: 'expediente-sintetico' })
    const uc = new SolicitarExcepcionCreditoUseCase(consulta as never)
    const motivoSolicitud = 'motivo sintético privado'
    const notaSolicitud = 'nota sintética privada'
    expect(await uc.execute({
      clienteId: 'cliente-sintetico', solicitadoPorId: 'usuario-sintetico', motivoSolicitud,
      notaSolicitud, operacion: { total: 1000, totalPagado: 0 },
    })).toMatchObject({ estado: 'PENDIENTE', id: 'expediente-sintetico' })
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ motivoSolicitud, notaSolicitud }) }))
    expect(mocks.notifyEvent).toHaveBeenCalledWith('EXCEPCION_CREDITO_SOLICITADA', {
      title: 'Excepción de crédito solicitada',
      body: 'Hay una solicitud de crédito pendiente de autorización. Revísala en Pedidos.',
      url: '/pedidos',
    })
    const aviso = JSON.stringify(mocks.notifyEvent.mock.calls)
    for (const privado of [motivoSolicitud, notaSolicitud, 'cliente-sintetico', 'expediente-sintetico'])
      expect(aviso).not.toContain(privado)
  })
})
