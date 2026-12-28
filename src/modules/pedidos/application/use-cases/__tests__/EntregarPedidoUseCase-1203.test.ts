/**
 * #1203: qué camino de candados toma la entrega. El cobro con dinero que registra la oficina (#1203) o el repartidor
 * en ruta (#1224), sin BONO, con su función encendida y para un cliente registrado puede repartirse entre las deudas
 * (CARTERA primero, como en «Cobrar fiado»). Todo lo demás sigue como antes: un solo candado PEDIDO.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EntregarPedidoUseCase } from '../EntregarPedidoUseCase'
import type { IPedidoRepository } from '../../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../../domain/repositories/IFacturaRepository'
import type { IPagoRepository } from '../../../domain/repositories/IPagoRepository'
import type { ITransactionManager } from '../../../infrastructure/transactions/PrismaTransactionManager'
import type { EntregarPedidoInput } from '../../dto'

const OFICINA = { fechaEntrega: new Date('2026-12-11T17:00:00Z'), recibioDinero: 'OFICINA' } as unknown as NonNullable<EntregarPedidoInput['oficina']>
const base: EntregarPedidoInput = { pedidoId: 'p1', itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }] }

function armar(clienteId: string | null = 'cli_1') {
  const preLectura = vi.fn().mockResolvedValue(clienteId === null ? null : { clienteId })
  const execute = vi.fn((fn: (tx: unknown) => unknown) => fn({ pedido: { findUnique: preLectura } }))
  const executeWithLock = vi.fn().mockResolvedValue({ pedido: {}, deduped: true })
  const txManager = { execute, executeWithLock } as unknown as ITransactionManager
  const uc = new EntregarPedidoUseCase({} as IPedidoRepository, {} as IFacturaRepository, {} as IPagoRepository, txManager)
  return { uc, execute, executeWithLock }
}

afterEach(() => { vi.unstubAllEnvs() })

describe('#1203 EntregarPedidoUseCase: camino de candados', () => {
  it.each<[string, EntregarPedidoInput]>([
    ['entrega con dinero sin embarque ni oficina', { ...base, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }] }],
    ['retiro del cliente con dinero', { ...base, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }], embarqueId: 'e1', clienteRetiro: true }],
    ['repartidor en ruta sin dinero', { ...base, embarqueId: 'e1' }],
    ['oficina sin dinero', { ...base, oficina: OFICINA }],
    ['oficina con monto cero', { ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 0 }] }],
  ])('%s: candado PEDIDO como siempre, sin leer el cliente antes', async (_n, input) => {
    const { uc, execute, executeWithLock } = armar()
    await uc.execute(input)
    expect(execute).not.toHaveBeenCalled()
    expect(executeWithLock).toHaveBeenCalledTimes(1)
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['PEDIDO', 'p1'])
  })

  it.each([{...base,pagos:[{metodo:'BONO' as const,monto:5000}],embarqueId:'e1'},{...base,oficina:OFICINA,pagos:[{metodo:'BONO' as const,monto:5000}]}])('BONO usa CARTERA sin importar origen para no consumir crédito dos veces',async input=>{
    const {uc,execute,executeWithLock}=armar()
    await uc.execute(input)
    expect(execute).toHaveBeenCalledOnce()
    expect(executeWithLock.mock.calls[0].slice(0,2)).toEqual(['CARTERA','cli_1'])
  })

  it('con la función apagada (COBRO_ENTREGA_FIFO=false), la oficina con dinero sigue el camino anterior', async () => {
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    const { uc, execute, executeWithLock } = armar()
    await uc.execute({ ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }] })
    expect(execute).not.toHaveBeenCalled()
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['PEDIDO', 'p1'])
  })

  it('venta sin cliente registrado: lee el cliente y sigue con el candado PEDIDO', async () => {
    const { uc, execute, executeWithLock } = armar('CONSUMIDOR_FINAL')
    await uc.execute({ ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }] })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['PEDIDO', 'p1'])
  })

  it('pedido inexistente: sigue el camino de siempre (que responde que no existe)', async () => {
    const { uc, executeWithLock } = armar(null)
    await uc.execute({ ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }] })
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['PEDIDO', 'p1'])
  })

  it('oficina con dinero y cliente registrado: CARTERA del cliente primero (mismo orden que «Cobrar fiado»)', async () => {
    const { uc, execute, executeWithLock } = armar('cli_1')
    await uc.execute({ ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }, { metodo: 'NEQUI', monto: 1000 }] })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['CARTERA', 'cli_1'])
  })

  // #1224: el cobro del repartidor en ruta también reparte (decisión del PO del 13-dic-2026).
  it('repartidor en ruta con dinero y cliente registrado: CARTERA del cliente primero', async () => {
    const { uc, execute, executeWithLock } = armar('cli_1')
    await uc.execute({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }], embarqueId: 'e1' })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['CARTERA', 'cli_1'])
  })

  it('con COBRO_RUTA_FIFO=false, el repartidor en ruta sigue el camino anterior (candado PEDIDO)', async () => {
    vi.stubEnv('COBRO_RUTA_FIFO', 'false')
    const { uc, execute, executeWithLock } = armar()
    await uc.execute({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }], embarqueId: 'e1' })
    expect(execute).not.toHaveBeenCalled()
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['PEDIDO', 'p1'])
  })

  it('COBRO_RUTA_FIFO=false no apaga el reparto de la oficina', async () => {
    vi.stubEnv('COBRO_RUTA_FIFO', 'false')
    const { uc, executeWithLock } = armar('cli_1')
    await uc.execute({ ...base, oficina: OFICINA, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }] })
    expect(executeWithLock.mock.calls[0].slice(0, 2)).toEqual(['CARTERA', 'cli_1'])
  })
})
