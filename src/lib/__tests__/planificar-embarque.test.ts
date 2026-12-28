import { describe, expect, it } from 'vitest'
import { emptyStock, type StockSnapshot } from '../embarque-capacidad'
import { proyectarPlanificacionEmbarque } from '../planificar-embarque'

const agua = (n: number): StockSnapshot => ({ ...emptyStock(), PACA_AGUA: n })
const pedido = (cantPedido: number, cantEntrega = 0, cantRegaloPedido = 0, cantRegaloEntrega = 0) => ({
  estadoEntrega: 'PENDIENTE',
  items: [{ producto: 'PACA_AGUA', cantPedido, cantEntrega, cantRegaloPedido, cantRegaloEntrega }],
})
const fisica = (libres: number, comprometidas = 0, deficit = 0) => ({
  verificacion: 'VERIFICADA' as const, disponibles: agua(libres), deficit: agua(deficit), custodia: agua(libres + comprometidas),
})

describe('Planificar desde Pedidos: el cupo de configuración no es carga histórica ni bodega', () => {
  it('20 cargadas y entregadas, nuevo pedido 10: necesita registrar 10 físicas, no inventa stock', () => {
    const viejo = { ...pedido(20,20), estadoEntrega: 'ENTREGADO' }
    const p = proyectarPlanificacionEmbarque(pedido(10), [viejo], fisica(0), 'EN_RUTA', 1, 86, 500)
    expect(p).toMatchObject({ comprometidas: 0, unidadesProyectadas: 10, motivoLimite: null, estadoCarga: 'VERIFICADA', faltantesParaCargar: agua(10) })
  })
  it('si las 10 están ya registradas y libres, asignación directa sin recarga', () => {
    const p = proyectarPlanificacionEmbarque(pedido(10), [], fisica(10), 'EN_RUTA', 1, 86, 500)
    expect(p.faltantesParaCargar).toEqual(agua(0))
  })
  it('86 configuradas, 70 ya comprometidas y 81 reales a bordo, 11 nuevas: no bloquea el antiguo 70', () => {
    const p = proyectarPlanificacionEmbarque(pedido(11), [pedido(70)], fisica(11,70), 'EN_RUTA', 1, 86, 1000)
    expect(p).toMatchObject({ comprometidas: 70, unidadesProyectadas: 81, motivoLimite: null, faltantesParaCargar: agua(0) })
    expect(proyectarPlanificacionEmbarque(pedido(17), [pedido(70)], fisica(17,70), 'ABIERTO', 1, 86, 1000).motivoLimite).toBe('UNIDADES')
  })
  it('usa solo cantidades pendientes y regalos; carga acumulada no se suma a compromisos', () => {
    const p = proyectarPlanificacionEmbarque(pedido(8,4,2,1), [pedido(20,18)], fisica(5,2), 'EN_RUTA', 1, 75, 500)
    expect(p).toMatchObject({ comprometidas: 2, unidadesProyectadas: 7, faltantesParaCargar: agua(0), motivoLimite: null })
  })
  it('la recarga adicional debe respetar el peso/neto físico del vehículo', () => {
    const p = proyectarPlanificacionEmbarque(pedido(10), [pedido(30)], fisica(0,30), 'EN_RUTA', 1, 86, 350)
    expect(p.motivoLimite).toBe('PESO')
  })
  it('sin evidencia no representa mercancía libre; sin carga un ABIERTO es solo planificación', () => {
    expect(proyectarPlanificacionEmbarque(pedido(10), [], null, 'EN_RUTA', 0, 86, 500).estadoCarga).toBe('NO_VERIFICADA')
    expect(proyectarPlanificacionEmbarque(pedido(10), [], null, 'ABIERTO', 0, 86, 500)).toMatchObject({ estadoCarga: 'SOLO_PLANIFICACION', disponibles: null })
  })
})
