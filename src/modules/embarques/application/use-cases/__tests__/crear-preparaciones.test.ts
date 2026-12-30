import { describe, expect, it, vi } from 'vitest'
import { CrearEmbarqueUseCase } from '../CrearEmbarqueUseCase'
import { bloquearStockBodegaTx } from '@/lib/stock'

vi.mock('@/lib/stock', () => ({ bloquearStockBodegaTx: vi.fn() }))
vi.mock('@/lib/locks', () => ({ acquireAdvisoryLockTx: vi.fn() }))
vi.mock('../../dto/EmbarqueDTOMapper', () => ({
  EmbarqueDTOMapper: { toDetalle: (e: { id: { value: string } }) => ({ id: e.id.value }) },
}))

function fixture() {
  let secuencia = 0
  const anterior = { id: { value: 'activo-anterior' } }
  const repo = {
    findByOfflineId: vi.fn().mockResolvedValue(null),
    findByTrabajadorAndFecha: vi.fn().mockResolvedValue(anterior),
    getNextNumeroDia: vi.fn().mockResolvedValue(1),
    getNextNumero: vi.fn().mockResolvedValue(1),
    create: vi.fn(async (_data: Record<string, unknown>) => ({ id: { value: 'e' + (++secuencia) } })),
    findById: vi.fn(async (id: string) => ({ id: { value: id } })),
  }
  const trabajadores = { findById: vi.fn().mockResolvedValue({ activo: true, usaMoto: true, capacidadKg: 500 }) }
  const stock = { getStockEstimado: vi.fn().mockResolvedValue({ PACA_AGUA: 100 }) }
  const productos = { create: vi.fn() }
  const tx = {
    embarqueCarga: { create: vi.fn(async (_data: Record<string, unknown>) => ({ id: 'carga-' + secuencia })) },
    embarqueMovimiento: { create: vi.fn() },
  }
  const tm = { executeWithLock: vi.fn(async (_n: string, _k: string, fn: (t: typeof tx) => unknown) => fn(tx)) }
  const uc = new CrearEmbarqueUseCase(repo as never, trabajadores as never, stock as never, productos as never, tm as never)
  const input = {
    trabajadorId: 't1', carga: { PACA_AGUA: 3, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 },
    baseDinero: 0, verificarStock: true,
  }
  return { uc, input, repo, trabajadores, stock, productos, tx }
}

describe('CrearEmbarqueUseCase — varias preparaciones', () => {
  it('no consulta el guard bloqueante anterior; reserva cada nueva carga y no adelanta el viaje visible', async () => {
    const f = fixture()
    await expect(f.uc.execute({ ...f.input, offlineId: 'a', versionAlta: 2 })).resolves.toMatchObject({ id: 'e1' })
    await expect(f.uc.execute({ ...f.input, offlineId: 'b', versionAlta: 2 })).resolves.toMatchObject({ id: 'e2' })
    expect(f.repo.findByTrabajadorAndFecha).not.toHaveBeenCalled()
    expect(bloquearStockBodegaTx).toHaveBeenCalledWith(f.tx)
    expect(f.tx.embarqueCarga.create).toHaveBeenCalledTimes(2)
    expect(f.tx.embarqueCarga.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ offlineId: 'alta-embarque:a' }) }))
    expect(f.tx.embarqueMovimiento.create).toHaveBeenCalledTimes(2)
    expect(f.repo.create.mock.calls.every(([data]) => !('numeroViajeDia' in data))).toBe(true)
  })

  it('sin clave, conserva la protección contra una segunda reserva accidental', async () => {
    const f = fixture()
    await expect(f.uc.execute(f.input)).rejects.toThrow('EMBARQUE_CLAVE_ALTA_REQUERIDA')
    expect(f.repo.create).not.toHaveBeenCalled()
    expect(f.tx.embarqueCarga.create).not.toHaveBeenCalled()
  })

  it('rechaza falta de stock estimado sin crear ni una carga nueva', async () => {
    const f = fixture()
    f.stock.getStockEstimado.mockResolvedValue({ PACA_AGUA: 1 })
    await expect(f.uc.execute(f.input)).rejects.toThrow(/STOCK_INSUFFICIENT/)
    expect(f.repo.create).not.toHaveBeenCalled()
    expect(f.tx.embarqueCarga.create).not.toHaveBeenCalled()
  })

  it('no permite un trabajador inactivo solo para preparar un embarque', async () => {
    const f = fixture()
    f.trabajadores.findById.mockResolvedValue({ activo: false, usaMoto: true, capacidadKg: 500 })
    await expect(f.uc.execute(f.input)).rejects.toMatchObject({ code: 'TRABAJADOR_INACTIVO' })
    expect(f.repo.create).not.toHaveBeenCalled()
  })

  it('reintentar el mismo ID devuelve la preparación y no vuelve a registrar su carga', async () => {
    const f = fixture()
    f.repo.findByOfflineId.mockResolvedValue({ id: { value: 'e-antiguo' }, trabajadorId: 't1' })
    await expect(f.uc.execute({ ...f.input, offlineId: 'mismo' })).resolves.toMatchObject({ id: 'e-antiguo' })
    expect(f.repo.create).not.toHaveBeenCalled()
    expect(f.tx.embarqueCarga.create).not.toHaveBeenCalled()
  })
})
