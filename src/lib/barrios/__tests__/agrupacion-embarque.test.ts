import { describe, expect, it } from 'vitest'
import { construirCatalogoBarrios } from '../grupo-barrio'
import { agruparPedidosDetalleEmbarque, resolverGrupoBarrioEmbarque } from '../agrupacion-embarque'
import { agruparPedidosCierre } from '@/app/(app)/embarques/[id]/cerrar/cerrar-client/tarjeta-pedido'

const ahora = new Date('2026-12-28T15:00:00Z') // 10:00 Bogotá
const catalogo = construirCatalogoBarrios([
  { id: 'sj', nombre: 'San José', nombreNormalizado: 'san jose', aliases: [{ textoNormalizado: 'san jose viejo' }] },
  { id: 'n', nombre: 'Norte', nombreNormalizado: 'norte', aliases: [] },
])
const sur = { clave: 't:sur', etiqueta: 'Sur' }
const norte = { clave: 'b:n', etiqueta: 'Norte' }
const sanJose = { clave: 'b:sj', etiqueta: 'San José' }
const pedido = (id: string, numero: number, fecha: string, grupoBarrio = sanJose) => ({
  id, numero, createdAt: fecha, grupoBarrio, estadoEntrega: 'EN_RUTA', saldo: 23000, origen: 'PEDIDO',
  items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 0, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
})

describe('Agrupación operativa de pedidos en detalle Embarques', () => {
  it('resuelve catálogo y aliases como Pedidos: override ganador, negocio canónico, titular si no hay otra fuente', () => {
    const fuentes = { cliente: { barrio: 'Norte' }, negocio: { barrio: 'san jose viejo' } }
    expect(resolverGrupoBarrioEmbarque(fuentes, catalogo)).toEqual(sanJose)
    expect(resolverGrupoBarrioEmbarque({ ...fuentes, overrideBarrio: ' NORTE ' }, catalogo)).toEqual(norte)
    expect(resolverGrupoBarrioEmbarque({ ...fuentes, overrideDireccion: 'Nueva dirección, barrio desconocido' }, catalogo))
      .toEqual({ clave: 'sin-barrio', etiqueta: 'Sin barrio' })
    expect(resolverGrupoBarrioEmbarque({ cliente: fuentes.cliente, negocio: { barrioCanonico: { id: 'sj', nombre: 'San José' } } }, catalogo)).toEqual(sanJose)
    expect(resolverGrupoBarrioEmbarque({ cliente: fuentes.cliente }, catalogo)).toEqual(norte)
  })
  it('ordena barrios por el más antiguo exigible y dentro por hora/habitual/FIFO, no por entregados ni futuras', () => {
    const filas = [
      { ...pedido('entregado-sur',1,'2026-12-20T10:00:00Z',sur), estadoEntrega: 'ENTREGADO', saldo: 0 },
      { ...pedido('futuro-san-jose',2,'2026-12-21T10:00:00Z'), fechaEntrega: '2026-12-29T12:00:00Z' },
      pedido('norte-primero',3,'2026-12-22T10:00:00Z',norte),
      pedido('san-jose-antiguo',4,'2026-12-23T10:00:00Z'),
      { ...pedido('habitual',5,'2026-12-24T10:00:00Z'), origen: 'RECURRENTE' },
      { ...pedido('ya-toca',6,'2026-12-25T10:00:00Z'), fechaEntrega: '2026-12-28T15:45:00Z', entregaNoAntesDe: '10:45' },
      { ...pedido('completado',7,'2026-12-20T11:00:00Z'), estadoEntrega: 'ENTREGADO', saldo: 0 },
      { ...pedido('cobro',8,'2026-12-20T11:00:00Z'), estadoEntrega: 'ENTREGADO' },
      { ...pedido('cancelado',9,'2026-12-19T11:00:00Z'), estadoEntrega: 'CANCELADO' },
      { ...pedido('parcial',10,'2026-12-24T11:00:00Z'), items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10, cantRegaloPedido: 1, cantRegaloEntrega: 0 }] },
    ]
    const antes = JSON.stringify(filas)
    const grupos = agruparPedidosDetalleEmbarque(filas, ahora)
    expect(grupos.map(g => g.nombre)).toEqual(['Norte', 'San José', 'Sur'])
    expect(grupos[1].pedidos.map(p => p.id)).toEqual(['ya-toca', 'habitual', 'san-jose-antiguo', 'parcial', 'futuro-san-jose', 'cobro', 'completado', 'cancelado'])
    expect(grupos.flatMap(g => g.pedidos).map(p => p.id).sort()).toEqual(filas.map(p => p.id).sort())
    expect(JSON.stringify(filas)).toEqual(antes)
  })
  it('no inventa barrio en los históricos sin ubicación efectiva y no pierde registros después de 50', () => {
    const filas = Array.from({length: 53}, (_, i) => ({ ...pedido(`p${i}`, i, '2026-12-28T12:00:00Z'), grupoBarrio: undefined, barrioTexto: i % 2 ? 'San JOSE' : 'San José' }))
    const desconocido = { ...filas[0], id: 'sin-barrio', numero: 100, barrioTexto: undefined }
    const grupos = agruparPedidosDetalleEmbarque([...filas, desconocido], ahora)
    expect(grupos.map(g => [g.nombre, g.pedidos.length])).toContainEqual(['Sin barrio', 1])
    expect(grupos.reduce((n, g) => n + g.pedidos.length, 0)).toBe(54)
    expect(grupos.find(g => g.clave === 't:san jose')?.pedidos.map(p => p.numero)).toEqual(Array.from({length:53},(_,i)=>i))
  })
  it('las tarjetas de cierre comparten identidad canónica, conservan su orden visual previo', () => {
    const filas = [{ id: 'a', barrioCli: 'San José viejo', grupoBarrio: sanJose }, { id: 'b', barrioCli: 'Norte', grupoBarrio: norte }, { id: 'c', barrioCli: 'San José', grupoBarrio: sanJose }]
    expect(agruparPedidosCierre(filas).map(g => [g.nombre,g.pedidos.map(p=>p.id)])).toEqual([['San José',['a','c']],['Norte',['b']]])
  })
})
