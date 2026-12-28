// @tests unit/cierre-logic (épica #447, Fase A) — entrega derivada, dinero, conciliación, venta libre
import { describe, it, expect } from 'vitest'
import {
  lineasEntrega,
  derivarEntrega,
  entregaCompleta,
  resumenDineroPedido,
  conciliar,
  clasificarErrorPreview,
  validarVentaLibre,
  totalVentaLibre,
  notaReduccionPendiente,
  puedeCobrarSaldo,
  totalRecibidoConRuta,
  entregadoAcumulado,
  ingresosPedidoCierre,
  debeEntregarEnEfectivo,
  ingresosVentaLibreCierre,
  pedidoPrecioVentaLibre,
  sumarSoltados,
  preciosDesdeResolver,
} from '../cierre-logic'
import type { Pedido, CuadrePedido, VentaLibre } from '../types'

function mkPedido(over: Partial<Pedido> = {}): Pedido {
  return {
    id: 'p1', numero: 11, clienteId: 'c1', nombreCli: 'Carlos', cliente: { id: 'c1', nombre: 'Carlos', telefono: '300' },
    tipo: 'DOMICILIO',
    cPacaAguaPed: 10, cPacaHieloPed: 0, cBotellonFabPed: 0, cBotellonDomPed: 0, cBolsaAguaPed: 0, cBolsaHieloPed: 0,
    cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
    precioPacaAgua: 2300, precioPacaHielo: 0, precioBotellonFab: 0, precioBotellonDom: 0, precioBolsaAgua: 0, precioBolsaHielo: 0,
    total: 23000, totalPagado: 0, saldo: 23000,
    ...over,
  }
}

const CERO = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }

describe('lineasEntrega / derivarEntrega', () => {
  it('solo muestra productos pedidos y calcula pendiente descontando lo ya entregado', () => {
    const p = mkPedido({ cPacaAguaEnt: 4 })
    const l = lineasEntrega(p, { ...CERO, cPacaAguaEnt: 3 })
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ pidio: 10, yaEntregado: 4, pendiente: 6, ahora: 3, falta: 3, exceso: 0 })
  })

  it('10 de 10 → COMPLETO sin decisión', () => {
    const r = derivarEntrega(lineasEntrega(mkPedido(), { ...CERO, cPacaAguaEnt: 10 }))
    expect(r).toMatchObject({ estado: 'COMPLETO', requiereDecision: false, hayExceso: false })
  })

  it('5 de 10 → PARCIAL y exige decisión', () => {
    const r = derivarEntrega(lineasEntrega(mkPedido(), { ...CERO, cPacaAguaEnt: 5 }))
    expect(r).toMatchObject({ estado: 'PARCIAL', requiereDecision: true, totalFalta: 5 })
  })

  it('0 de 10 → NO_ENTREGADO (sin decisión de pendiente: es explícito)', () => {
    const r = derivarEntrega(lineasEntrega(mkPedido(), CERO))
    expect(r).toMatchObject({ estado: 'NO_ENTREGADO', requiereDecision: false })
  })

  it('15 de 10 → exceso (la UI lo bloquea; el cliente pidió más = venta libre)', () => {
    const r = derivarEntrega(lineasEntrega(mkPedido(), { ...CERO, cPacaAguaEnt: 15 }))
    expect(r.hayExceso).toBe(true)
    expect(r.totalExceso).toBe(5)
  })

  it('pedido ya entregado en cierres anteriores y nada nuevo → COMPLETO', () => {
    const p = mkPedido({ cPacaAguaEnt: 10 })
    const r = derivarEntrega(lineasEntrega(p, CERO))
    expect(r.estado).toBe('COMPLETO')
  })

  it('botellón: una sola línea, usa la columna que el pedido realmente tiene', () => {
    const dom = mkPedido({ cPacaAguaPed: 0, cBotellonDomPed: 2 })
    const l = lineasEntrega(dom, { ...CERO, cBotellonDomEnt: 2 })
    expect(l).toHaveLength(1)
    expect(l[0]).toMatchObject({ key: 'cBotellonDomEnt', label: 'Botellón', pidio: 2, ahora: 2 })
    const fab = mkPedido({ cPacaAguaPed: 0, cBotellonFabPed: 3 })
    expect(lineasEntrega(fab, CERO)[0].key).toBe('cBotellonFabEnt')
  })

  it('entregaCompleta rellena con el pendiente de cada línea', () => {
    const p = mkPedido({ cPacaAguaEnt: 4, cBotellonDomPed: 2 })
    expect(entregaCompleta(p)).toEqual({ ...CERO, cPacaAguaEnt: 6, cBotellonDomEnt: 2 })
  })
})

describe('resumenDineroPedido', () => {
  const pedido = mkPedido({ total: 23000, totalPagado: 3000 })
  it('lo que queda por cobrar pasa a ser fiado', () => {
    const r = resumenDineroPedido(pedido, [{ metodo: 'EFECTIVO', monto: 10000 }])
    expect(r).toMatchObject({ valorPedido: 23000, yaPagado: 3000, cobrarAhora: 10000, saldoPrevio: 20000, queda: 10000, esFiado: true, excede: false, pagadoCompleto: false })
  })
  it('cobrar el saldo deja el pedido pagado completo', () => {
    const r = resumenDineroPedido(pedido, [{ metodo: 'NEQUI', monto: 20000 }])
    expect(r).toMatchObject({ queda: 0, esFiado: false, pagadoCompleto: true, digitalPorVerificar: 20000 })
  })
  it('detecta cobro mayor al saldo (el servidor lo rechaza con PAGOS_EXCEDIDOS)', () => {
    expect(resumenDineroPedido(pedido, [{ metodo: 'EFECTIVO', monto: 20001 }]).excede).toBe(true)
  })
  it('prepago completo: nada por cobrar', () => {
    const r = resumenDineroPedido(mkPedido({ total: 23000, totalPagado: 23000 }), [])
    expect(r).toMatchObject({ queda: 0, pagadoCompleto: true, esFiado: false })
  })
  it('efectivo y digital se separan (el efectivo es lo que entrega el repartidor)', () => {
    const r = resumenDineroPedido(pedido, [{ metodo: 'EFECTIVO', monto: 5000 }, { metodo: 'DAVIPLATA', monto: 2000 }])
    expect(r.efectivo).toBe(5000)
    expect(r.digitalPorVerificar).toBe(2000)
  })
})

describe('conciliar (espejo de CierreEmbarqueService)', () => {
  const carga = { PACA_AGUA: 3, PACA_HIELO: 2, BOTELLON: 1, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }
  it('entregar más de lo cargado es discrepancia (antes decía «sin discrepancias»)', () => {
    const r = conciliar(carga, { PACA_AGUA: 5, PACA_HIELO: 2, BOTELLON: 1, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }, {})
    expect(r.porProducto.PACA_AGUA).toBe(-2)
    expect(r.totalSobrantes).toBe(2)
    expect(r.total).toBe(2)
  })
  it('cambios descuentan como en el servidor', () => {
    const r = conciliar(carga, { PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }, { PACA_AGUA: { devueltas: 1, cambios: 1, rotas: 1 } })
    expect(r.porProducto.PACA_AGUA).toBe(0)
    expect(r.totalFaltantes).toBe(2 + 1)
  })
})

describe('clasificarErrorPreview', () => {
  it('400/409/422 son rechazos de negocio: se muestran y bloquean', () => {
    expect(clasificarErrorPreview(400, 'el pedido #11 no está completo')).toEqual({ tipo: 'rechazo', mensaje: 'el pedido #11 no está completo' })
    expect(clasificarErrorPreview(409, 'x').tipo).toBe('rechazo')
  })
  it('sin respuesta, 5xx y 429 son de red/servidor: estimado local', () => {
    expect(clasificarErrorPreview(null).tipo).toBe('red')
    expect(clasificarErrorPreview(500, 'Error al calcular').tipo).toBe('red')
    expect(clasificarErrorPreview(429).tipo).toBe('red')
  })
  it('401/403 son de sesión', () => {
    expect(clasificarErrorPreview(401).tipo).toBe('sesion')
  })
  it('rechazo sin mensaje usa uno genérico', () => {
    expect(clasificarErrorPreview(400).mensaje).toMatch(/revisa/i)
  })
})

describe('validarVentaLibre', () => {
  const base: VentaLibre = {
    clienteId: 'c1', clienteNombre: 'Carlos', cPacaAgua: 2, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0,
    pagos: [{ metodo: 'EFECTIVO', monto: 5600 }], obs: '',
  }
  it('venta válida, pagada completa', () => {
    expect(validarVentaLibre(base, 5600)).toEqual([])
  })
  it('sin cliente y sin «venta al paso» → pide elegir', () => {
    expect(validarVentaLibre({ ...base, clienteId: '' }, 5600).join(' ')).toMatch(/cliente|al paso/i)
  })
  it('pago sin productos no se descarta en silencio: bloquea', () => {
    const v = { ...base, cPacaAgua: 0 }
    expect(validarVentaLibre(v, 0).join(' ')).toMatch(/producto/i)
  })
  it('pago mayor al total bloquea', () => {
    expect(validarVentaLibre({ ...base, pagos: [{ metodo: 'EFECTIVO', monto: 90000 }] }, 5600).join(' ')).toMatch(/excede/i)
  })
  it('venta al paso sin pago completo bloquea (deuda invisible)', () => {
    const v = { ...base, clienteId: 'CONSUMIDOR_FINAL', anonima: true, pagos: [{ metodo: 'EFECTIVO', monto: 1000 }] }
    expect(validarVentaLibre(v, 5600).join(' ')).toMatch(/pago completo/i)
  })
  it('venta al paso con pago completo es válida', () => {
    const v = { ...base, clienteId: 'CONSUMIDOR_FINAL', anonima: true }
    expect(validarVentaLibre(v, 5600)).toEqual([])
  })
  it('cliente bloqueado con saldo bloquea; si paga completo, no', () => {
    const fiada = { ...base, clienteBloqueado: true, pagos: [] }
    expect(validarVentaLibre(fiada, 5600).join(' ')).toMatch(/bloquead/i)
    expect(validarVentaLibre({ ...base, clienteBloqueado: true }, 5600)).toEqual([])
  })
  it('fiado a cliente normal es válido', () => {
    expect(validarVentaLibre({ ...base, pagos: [] }, 5600)).toEqual([])
  })
})

describe('totalVentaLibre', () => {
  it('suma por producto con los precios resueltos; botellón único', () => {
    const v: VentaLibre = { clienteId: 'c', clienteNombre: '', cPacaAgua: 2, cPacaHielo: 1, cBotellonFab: 0, cBotellonDom: 1, cBolsaAgua: 0, cBolsaHielo: 0, pagos: [], obs: '' }
    expect(totalVentaLibre(v, { PACA_AGUA: 2800, PACA_HIELO: 2500, BOTELLON: 10000 })).toBe(2 * 2800 + 2500 + 10000)
  })
  it('producto sin precio resuelto aporta 0 (precio pendiente)', () => {
    const v: VentaLibre = { clienteId: 'c', clienteNombre: '', cPacaAgua: 2, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0, pagos: [], obs: '' }
    expect(totalVentaLibre(v, {})).toBe(0)
  })
})

describe('forma del cuadre', () => {
  it('CuadrePedido acepta decisionPendiente', () => {
    const c: Partial<CuadrePedido> = { decisionPendiente: 'OTRA_VISITA' }
    expect(c.decisionPendiente).toBe('OTRA_VISITA')
  })
})

describe('notaReduccionPendiente (#451: sin cambio de total)', () => {
  const ped = mkPedido()
  const cuadre = (over: Partial<CuadrePedido>): CuadrePedido => ({
    pedidoId: 'p1', entregado: 'PARCIAL', productosEntregados: { ...CERO, cPacaAguaEnt: 5 },
    preciosReales: { pacaAgua: 2300, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
    pagado: 'NO_PAGADO', pagos: [], ...over,
  })
  it('escribe el hecho con el número de pedido y las unidades', () => {
    const n = notaReduccionPendiente([ped], { p1: cuadre({ decisionPendiente: 'NO_QUIERE_RESTO' }) })
    expect(n).toContain('#11')
    expect(n).toContain('5 unidad')
    expect(n).toMatch(/no cambi/)
  })
  it('no dice nada si la decisión es otra visita o no hay pendiente', () => {
    expect(notaReduccionPendiente([ped], { p1: cuadre({ decisionPendiente: 'OTRA_VISITA' }) })).toBe('')
    expect(notaReduccionPendiente([ped], { p1: cuadre({ decisionPendiente: 'NO_QUIERE_RESTO', productosEntregados: { ...CERO, cPacaAguaEnt: 10 } }) })).toBe('')
  })
})

describe('resumenDineroPedido con otras deudas y lo recibido en la calle (#1224)', () => {
  const hoy = mkPedido({ total: 10000, totalPagado: 0 })
  const deuda = (id: string, numero: number, saldo: number) => ({
    id, numero, fecha: '2026-12-01T15:00:00.000Z', total: saldo, totalPagado: 0, saldo, factura: null,
  })
  const deudas = { anteriores: [deuda('v1', 1001, 10000), deuda('v2', 1002, 6000)], posteriores: [] }

  it('el cobro del cierre paga primero el fiado más antiguo y el pedido de hoy queda fiado (no «excede»)', () => {
    const r = resumenDineroPedido(hoy, [{ metodo: 'EFECTIVO', monto: 10000 }], { deudas })
    expect(r.deudaAntes).toBe(16000)
    expect(r.reparto?.anteriores.map((a) => [a.numero, a.montoAplicado])).toEqual([[1001, 10000]])
    expect(r.reparto?.alPedido).toBe(0)
    expect(r).toMatchObject({ queda: 10000, esFiado: true, excede: false, efectivo: 10000 })
  })
  it('lo que sobra después de pagar todo queda a favor y no bloquea', () => {
    const r = resumenDineroPedido(hoy, [{ metodo: 'EFECTIVO', monto: 30000 }], { deudas })
    expect(r.reparto?.alPedido).toBe(10000)
    expect(r.reparto?.sobrante).toBe(4000)
    expect(r).toMatchObject({ queda: 0, pagadoCompleto: true, excede: false })
  })
  it('sin cobro nuevo no hay reparto, pero sí se muestra lo que debía de antes', () => {
    const r = resumenDineroPedido(hoy, [], { deudas })
    expect(r.reparto).toBeNull()
    expect(r.deudaAntes).toBe(16000)
  })
  it('lo recibido en la calle suma al efectivo que debe entregar el repartidor por este pedido', () => {
    const recibidoEnRuta = { total: 12000, efectivo: 7000, alPedido: 2000, abonos: [{ pedidoId: 'v1', numero: 1001, monto: 10000 }], saldoFavor: 0 }
    const r = resumenDineroPedido(hoy, [{ metodo: 'EFECTIVO', monto: 500 }], { recibidoEnRuta })
    expect(r.recibidoEnRuta).toBe(recibidoEnRuta)
    expect(r.efectivoDebeEntregar).toBe(7500)
  })
  it('si no recibió nada en la calle, no se muestra el aviso', () => {
    const r = resumenDineroPedido(hoy, [], { recibidoEnRuta: { total: 0, efectivo: 0, alPedido: 0, abonos: [], saldoFavor: 0 } })
    expect(r.recibidoEnRuta).toBeNull()
    expect(r.efectivoDebeEntregar).toBe(0)
  })
})

describe('atajos y totales con lo recibido en la hoja (#1224)', () => {
  const base = { deudaAntes: 0, recibidoEnRuta: null, saldoPrevio: 8400, cobrarAhora: 0 }
  const ruta = { total: 8400, efectivo: 8400, alPedido: 0, abonos: [], saldoFavor: 0 }

  it('«Cobrar el saldo» solo sin otras deudas, sin dinero de la hoja y con saldo por cobrar', () => {
    expect(puedeCobrarSaldo(base)).toBe(true)
    expect(puedeCobrarSaldo({ ...base, recibidoEnRuta: ruta })).toBe(false)
    expect(puedeCobrarSaldo({ ...base, deudaAntes: 5600 })).toBe(false)
    expect(puedeCobrarSaldo({ ...base, cobrarAhora: 8400 })).toBe(false)
  })

  it('«Recibido» suma lo de la hoja a los cobros del cierre, igual que el cuadre de caja', () => {
    expect(totalRecibidoConRuta(0, { EFECTIVO: 18400 })).toBe(18400)
    expect(totalRecibidoConRuta(8400, { EFECTIVO: 5600, NEQUI: 2800 })).toBe(16800)
    expect(totalRecibidoConRuta(0.1, { EFECTIVO: 0.2 })).toBe(0.3)
    expect(totalRecibidoConRuta(3000, null)).toBe(3000)
    expect(totalRecibidoConRuta(3000, undefined)).toBe(3000)
  })
})

// #437 (QA en navegador 2026-12-21, combinación e006bf1): la pantalla del cierre no
// contaba lo entregado antes en la calle, llamaba fiado al prepago y multiplicaba por 10
// «Debió entregar» cuando el servidor no daba el preview (baseDinero llega como texto).
describe('cuadre de la pantalla (#437)', () => {
  const precios = { pacaAgua: 2800, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 }
  const cuadre = (ahora: number, pagos: Array<{ metodo: string; monto: number }> = []): CuadrePedido => ({
    pedidoId: 'p1', entregado: 'COMPLETO', pagado: 'NO_PAGADO', pagos,
    productosEntregados: { ...CERO, cPacaAguaEnt: ahora }, preciosReales: precios,
  })

  it('lo entregado antes en la calle cuenta en la conciliación (2 antes + 0 ahora = 2)', () => {
    const p = mkPedido({ cPacaAguaPed: 2, cPacaAguaEnt: 2 })
    expect(entregadoAcumulado(p, { ...CERO }).cPacaAguaEnt).toBe(2)
    expect(entregadoAcumulado(mkPedido({ cPacaAguaEnt: 4 }), { ...CERO, cPacaAguaEnt: 6 }).cPacaAguaEnt).toBe(10)
  })

  it('un prepago completo no es fiado; vendido es lo entregado', () => {
    const p = mkPedido({ cPacaAguaPed: 3, total: 8400, totalPagado: 8400, saldo: 0, precioPacaAgua: 2800 })
    expect(ingresosPedidoCierre(p, cuadre(3))).toEqual({ vendido: 8400, fiado: 0 })
  })

  it('entregado en la calle con pago parcial deja como fiado solo lo que falta (5.600 − 2.800)', () => {
    const p = mkPedido({ cPacaAguaPed: 2, cPacaAguaEnt: 2, total: 5600, totalPagado: 2800, saldo: 2800, precioPacaAgua: 2800 })
    expect(ingresosPedidoCierre(p, cuadre(0))).toEqual({ vendido: 5600, fiado: 2800 })
  })

  it('cobro del cierre en efectivo o Nequi baja el fiado; sin cobro todo es fiado', () => {
    const p = mkPedido({ cPacaAguaPed: 2, total: 5600, totalPagado: 0, saldo: 5600, precioPacaAgua: 2800 })
    expect(ingresosPedidoCierre(p, cuadre(2, [{ metodo: 'NEQUI', monto: 5600 }]))).toEqual({ vendido: 5600, fiado: 0 })
    expect(ingresosPedidoCierre(p, cuadre(2))).toEqual({ vendido: 5600, fiado: 5600 })
  })

  it('entrega parcial: el fiado es lo entregado sin pagar, no el pedido completo', () => {
    const p = mkPedido({ precioPacaAgua: 2300 })
    const c = { ...cuadre(5), entregado: 'PARCIAL' as const, preciosReales: { ...precios, pacaAgua: 2300 } }
    expect(ingresosPedidoCierre(p, c)).toEqual({ vendido: 11500, fiado: 11500 })
  })

  it('el cobro que va al fiado más antiguo no baja el fiado de este pedido', () => {
    const p = mkPedido({ cPacaAguaPed: 2, total: 5600, totalPagado: 0, saldo: 5600, precioPacaAgua: 2800 })
    const deudas = { anteriores: [{ pedidoId: 'viejo', numero: 1, fecha: '2026-12-20', saldo: 5600 }], posteriores: [] }
    const r = ingresosPedidoCierre(p, cuadre(2, [{ metodo: 'EFECTIVO', monto: 5600 }]), { deudas: deudas as never })
    expect(r).toEqual({ vendido: 5600, fiado: 5600 })
  })

  it('pedido parcial reprogramado (#447 ronda 3): lo de la misión anterior no cuenta en esta (5 antes + 5 ahora = 5)', () => {
    const p = mkPedido({ cPacaAguaPed: 10, cPacaAguaEnt: 5, total: 23000, totalPagado: 0, saldo: 23000, precioPacaAgua: 2300 })
    const previas = { ...CERO, cPacaAguaEnt: 5 }
    expect(entregadoAcumulado(p, { ...CERO, cPacaAguaEnt: 5 }, previas).cPacaAguaEnt).toBe(5)
    // Lo de la calle en ESTA misión sí cuenta: 5 de antes + 2 en la calle ya están en el acumulado (7).
    expect(entregadoAcumulado({ ...p, cPacaAguaEnt: 7 }, { ...CERO, cPacaAguaEnt: 3 }, previas).cPacaAguaEnt).toBe(5)
    // Vendido es solo lo de esta misión; el fiado sigue siendo todo lo entregado sin pagar del pedido.
    const c = { ...cuadre(5), preciosReales: { ...precios, pacaAgua: 2300 } }
    expect(ingresosPedidoCierre(p, c, { previas })).toEqual({ vendido: 11500, fiado: 23000 })
    // Sin dato de misiones anteriores, como antes.
    expect(entregadoAcumulado(p, { ...CERO, cPacaAguaEnt: 5 }).cPacaAguaEnt).toBe(10)
  })

  it('debió entregar suma la base aunque llegue como texto (antes: «11200» + «0» = 112.000)', () => {
    expect(debeEntregarEnEfectivo(11200, 0, '0')).toBe(11200)
    expect(debeEntregarEnEfectivo(14000, 3000, '20000')).toBe(31000)
    expect(debeEntregarEnEfectivo(5600, 0, null)).toBe(5600)
  })
})

describe('venta libre en el cuadre (#437, QA ronda 2 C3.2b)', () => {
  const vl = (cPacaAgua: number, pagado: number): VentaLibre => ({
    clienteId: 'c', clienteNombre: '', cPacaAgua, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0,
    pagos: pagado ? [{ metodo: 'EFECTIVO', monto: pagado }] : [], obs: '',
  })

  it('usa el precio de la venta libre (2 × $2.800 = $5.600), no el promedio de los pedidos', () => {
    expect(ingresosVentaLibreCierre(vl(2, 5600), { PACA_AGUA: 2800 }, 4600)).toEqual({ vendido: 5600, fiado: 0 })
  })

  it('sin precio cargado usa el respaldo, sin quedar por debajo de lo cobrado', () => {
    expect(ingresosVentaLibreCierre(vl(2, 5600), {}, 4600)).toEqual({ vendido: 5600, fiado: 0 })
    expect(ingresosVentaLibreCierre(vl(2, 0), {}, 4600)).toEqual({ vendido: 4600, fiado: 4600 })
  })

  it('lo que no se cobró queda como fiado', () => {
    expect(ingresosVentaLibreCierre(vl(2, 2000), { PACA_AGUA: 2800 }, 4600)).toEqual({ vendido: 5600, fiado: 3600 })
  })
})

describe('precio de la venta libre igual al del servidor (#447 ronda 3, C3.2b)', () => {
  const vl = (over: Partial<VentaLibre> = {}): VentaLibre => ({
    clienteId: 'c9', clienteNombre: 'Tienda', cPacaAgua: 2, cPacaHielo: 0, cBotellonFab: 1, cBotellonDom: 1, cBolsaAgua: 0, cBolsaHielo: 0,
    pagos: [], obs: '', ...over,
  })

  it('pide el precio por cantidad y cliente, como lo fija el servidor al guardar (domicilio)', () => {
    expect(pedidoPrecioVentaLibre(vl())).toEqual({
      items: [{ codigo: 'PACA_AGUA', cantidad: 2 }, { codigo: 'BOTELLON', cantidad: 2 }],
      canal: 'DOMICILIO', clienteId: 'c9',
    })
  })

  it('venta al paso: sin precios especiales de ningún cliente', () => {
    expect(pedidoPrecioVentaLibre(vl({ anonima: true, clienteId: 'CONSUMIDOR_FINAL' }))?.clienteId).toBeUndefined()
    expect(pedidoPrecioVentaLibre(vl({ clienteId: 'CONSUMIDOR_FINAL' }))?.clienteId).toBeUndefined()
    expect(pedidoPrecioVentaLibre(vl({ clienteId: 'c9', negocioId: 'shop9' }))?.negocioId).toBe('shop9')
    expect(pedidoPrecioVentaLibre(vl({ clienteId: 'CONSUMIDOR_FINAL', negocioId: 'shop9' }))?.negocioId).toBeUndefined()

  })

  it('sin productos no pregunta nada', () => {
    expect(pedidoPrecioVentaLibre(vl({ cPacaAgua: 0, cBotellonFab: 0, cBotellonDom: 0 }))).toBeNull()
  })

  it('con el precio por volumen la venta al paso de 2 pacas se paga con $5.600, no con $13.000', () => {
    const precios = preciosDesdeResolver({ PACA_AGUA: { precio: 2800, origen: 'volumen' } })
    const v = vl({ cBotellonFab: 0, cBotellonDom: 0, anonima: true, clienteId: 'CONSUMIDOR_FINAL', pagos: [{ metodo: 'EFECTIVO', monto: 5600 }] })
    expect(totalVentaLibre(v, precios)).toBe(5600)
    expect(validarVentaLibre(v, totalVentaLibre(v, precios))).toEqual([])
  })
})

describe('pedidos soltados por una entrega parcial en la calle (#447 ronda 4, R4.2)', () => {
  it('suma sus unidades a lo entregado de la conciliación; sin dato no cambia nada', () => {
    const e = { PACA_AGUA: 3, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }
    sumarSoltados(e, { ...CERO, cPacaAguaEnt: 2, cBotellonDomEnt: 1 })
    expect(e).toEqual({ PACA_AGUA: 5, PACA_HIELO: 0, BOTELLON: 1, BOLSA_AGUA: 0, BOLSA_HIELO: 0 })
    sumarSoltados(e, null)
    expect(e.PACA_AGUA).toBe(5)
  })
})
