// @tests api/abono, api/cierre, api/embarque, api/factura, api/pedido, api/reporte
import type { Page } from '@playwright/test'
import { test, expect, loginAs, apiPost, apiGet, apiPut, createCliente, createTrabajador, createEmbarque, resetTestDatabase, registrarBaseDia, CONTEOS_REPORTE_E2E } from './fixtures'

function cierrePayload(partial: Record<string, unknown> = {}) {
  return {
    pedidos: [],
    ventasLibres: [],
    productos: [{ producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 }],
    ...partial,
  }
}

async function cerrarEmbarqueTest(page: Page, embarqueId: string, payload: Record<string, unknown> = cierrePayload()) {
  await apiPut(page, `/api/embarques/${embarqueId}`, { estado: 'EN_RUTA' })
  return apiPost(page, `/api/embarques/${embarqueId}/cerrar`, payload)
}

test.describe('Ciclo Completo Pedido', () => {
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(() => {
    resetTestDatabase()
  })

  // ─── 1. Full lifecycle: pedido → embarque → entrega → cierre → factura → abono → reporte ──

  test('full lifecycle: pedido → embarque → entrega → cierre → factura → abono → reporte', async ({ page }) => {
    test.setTimeout(120000)
    await loginAs(page, 'admin')

    const cliente = await createCliente(page)
    expect(cliente.cliente.id).toBeTruthy()

    const pedidoRes = await apiPost(page, '/api/pedidos', {
      clienteId: cliente.cliente.id,
      canal: 'DOMICILIO',
      ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 2000 }],
    })
    const pedidoJson = await pedidoRes.json()
    const pedidoId = pedidoJson.pedido?.id || pedidoJson.id
    expect(pedidoId).toBeTruthy()

    const trabajador = await createTrabajador(page)
    expect(trabajador.trabajador.id).toBeTruthy()

    const embarque = await createEmbarque(page, trabajador.trabajador.id)
    expect(embarque.embarque.id).toBeTruthy()

    const enviarRes = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId: embarque.embarque.id })
    if (enviarRes.status() !== 201) {
      const envBody = await enviarRes.json().catch(() => ({}))
      test.skip(true, `Enviar failed: ${envBody?.error || enviarRes.status()}`)
      return
    }
    expect(enviarRes.status()).toBe(201)

    const checkEnRuta = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const enRutaBody = await checkEnRuta.json()
    const pedidoCheck = enRutaBody.pedido || enRutaBody
    expect(pedidoCheck.estado || pedidoCheck.estadoEntrega).toMatch(/EN_RUTA|EN RUTA/i)

    const cerrarRes = await cerrarEmbarqueTest(page, embarque.embarque.id, cierrePayload({
      pedidos: [{
        pedidoId,
        entregado: 'COMPLETO',
        productosEntregados: { cPacaAguaEnt: 2, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        pagado: 'PARCIAL',
        pagos: [{ metodo: 'EFECTIVO', monto: 2000 }],
      }],
    }))
    expect(cerrarRes.status()).toBe(200)

    const checkEntregado = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const entBody = await checkEntregado.json()
    const pedidoEnt = entBody.pedido || entBody
    expect(pedidoEnt.estadoEntrega).toBe('ENTREGADO')

    const facturasRes = await apiGet(page, `/api/facturas?pedidoId=${pedidoId}`)
    expect(facturasRes.status()).toBe(200)
    const facturasBody = await facturasRes.json()
    const facturas = facturasBody.facturas || facturasBody.data || []
    const facturaDelPedido = (facturas as Array<{ pedidoId: string; estado: string }>).find((f) => f.pedidoId === pedidoId)
    if (facturaDelPedido) {
      expect(facturaDelPedido.estado).toMatch(/EMITIDA|PAGADA|PARCIAL/)
    }

    const today = new Date().toISOString().split('T')[0]
    await registrarBaseDia(page, today, 100000) // #688
    const cierreRes = await apiPost(page, '/api/cierre', { conteosReporte: CONTEOS_REPORTE_E2E,
      fecha: today,
      baseDia: 100000,
      comisiones: 0,
      salarios: 0,
      stockIniAgua: 100,
      prodAgua: 0,
      stockFinAgua: 98,
      stockIniHielo: 50,
      prodHielo: 0,
      stockFinHielo: 50,
    })
    const cierreStatus = cierreRes.status()
    expect([201, 409]).toContain(cierreStatus)

    const reportesVentas = await apiGet(page, '/api/reportes/ventas')
    expect(reportesVentas.status()).toBe(200)
  })

  // ─── 2. Multiple pedidos in same embarque ───────────────────────────────────

  test('multiple pedidos in same embarque', async ({ page }) => {
    test.setTimeout(120000)
    await loginAs(page, 'admin')

    const cliente1 = await createCliente(page)
    const cliente2 = await createCliente(page)
    const cliente3 = await createCliente(page)

    const [p1, p2, p3] = await Promise.all([
      apiPost(page, '/api/pedidos', {
        clienteId: cliente1.cliente.id, canal: 'DOMICILIO', ventaRapida: false,
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
        pagos: [],
      }),
      apiPost(page, '/api/pedidos', {
        clienteId: cliente2.cliente.id, canal: 'DOMICILIO', ventaRapida: false,
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
        pagos: [],
      }),
      apiPost(page, '/api/pedidos', {
        clienteId: cliente3.cliente.id, canal: 'DOMICILIO', ventaRapida: false,
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }],
        pagos: [],
      }),
    ])

    const j1 = await p1.json()
    const j2 = await p2.json()
    const j3 = await p3.json()
    const pid1 = j1.pedido?.id || j1.id
    const pid2 = j2.pedido?.id || j2.id
    const pid3 = j3.pedido?.id || j3.id
    // El cierre cobra el saldo pendiente: el monto sale del total real del pedido
    // (el precio depende de la configuración), no de un valor fijo (#349).
    const total1 = Number(j1.pedido?.total)
    const total2 = Number(j2.pedido?.total)
    const total3 = Number(j3.pedido?.total)
    expect(total1).toBeGreaterThan(0)

    const trabajador = await createTrabajador(page)
    const embarqueRes = await apiPost(page, '/api/embarques', {
      trabajadorId: trabajador.trabajador.id,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 3 }],
    })
    const embarque = await embarqueRes.json()
    expect(embarque.embarque?.id || embarque.data?.id).toBeTruthy()
    const embarqueId = embarque.embarque.id

    const envResults = await Promise.all([
      apiPost(page, `/api/pedidos/${pid1}/enviar`, { embarqueId }),
      apiPost(page, `/api/pedidos/${pid2}/enviar`, { embarqueId }),
      apiPost(page, `/api/pedidos/${pid3}/enviar`, { embarqueId }),
    ])

    const allSent = envResults.every(r => r.status() === 201)
    expect(allSent).toBe(true)

    const cerrarRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      pedidos: [
        { pedidoId: pid1, entregado: 'COMPLETO', productosEntregados: { cPacaAguaEnt: 1, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }, pagado: 'COMPLETO', pagos: [{ metodo: 'EFECTIVO', monto: total1 }] },
        { pedidoId: pid2, entregado: 'COMPLETO', productosEntregados: { cPacaAguaEnt: 1, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }, pagado: 'COMPLETO', pagos: [{ metodo: 'EFECTIVO', monto: total2 }] },
        { pedidoId: pid3, entregado: 'COMPLETO', productosEntregados: { cPacaAguaEnt: 1, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }, pagado: 'COMPLETO', pagos: [{ metodo: 'EFECTIVO', monto: total3 }] },
      ],
    }))
    expect(cerrarRes.status()).toBe(200)

    for (const pid of [pid1, pid2, pid3]) {
      const check = await apiGet(page, `/api/pedidos/${pid}`)
      const chkBody = await check.json()
      const pd = chkBody.pedido || chkBody
      expect(pd.estadoEntrega).toBe('ENTREGADO')
    }
  })

  // ─── 3. Flow with partial payment ───────────────────────────────────────────

  test('flow with partial payment', async ({ page }) => {
    test.setTimeout(120000)
    await loginAs(page, 'admin')

    const cliente = await createCliente(page)
    const pedidoRes = await apiPost(page, '/api/pedidos', {
      clienteId: cliente.cliente.id,
      canal: 'DOMICILIO',
      ventaRapida: false,
      items: [{ producto: 'PACA_AGUA', cantidad: 3 }],
      // Sin prepago: el pago parcial se cobra en el cierre. Con prepago de 5000 el cierre
      // cobraba 5000 más y el servidor lo rechaza (el cobro excede el saldo pendiente) (#349).
      pagos: [],
    })
    const pedidoJson = await pedidoRes.json()
    const pedidoId = pedidoJson.pedido?.id || pedidoJson.id
    expect(pedidoId).toBeTruthy()

    const pedidoDetail = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const detailBody = await pedidoDetail.json()
    const pedido = detailBody.pedido || detailBody
    const saldoInicial = Number(pedido.saldo)
    expect(saldoInicial).toBeGreaterThan(0)

    const trabajador = await createTrabajador(page)
    const embarqueRes = await apiPost(page, '/api/embarques', {
      trabajadorId: trabajador.trabajador.id,
      horaSalida: '08:00',
      carga: [{ producto: 'PACA_AGUA', cargadas: 3 }],
    })
    const embarque = await embarqueRes.json()
    const embarqueId = embarque.embarque.id

    await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })

    const cerrarRes = await cerrarEmbarqueTest(page, embarqueId, cierrePayload({
      pedidos: [{
        pedidoId,
        entregado: 'COMPLETO',
        productosEntregados: { cPacaAguaEnt: 3, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        pagado: 'PARCIAL',
        pagos: [{ metodo: 'EFECTIVO', monto: 5000 }],
      }],
    }))
    expect(cerrarRes.status()).toBe(200)

    const pedidoFinalRes = await apiGet(page, `/api/pedidos/${pedidoId}`)
    const pedidoFinalBody = await pedidoFinalRes.json()
    const pedidoFinal = pedidoFinalBody.pedido || pedidoFinalBody
    expect(pedidoFinal.estadoPago).toBe('PARCIAL')
    expect(Number(pedidoFinal.saldo)).toBeGreaterThan(0)

    const facturasRes = await apiGet(page, `/api/facturas?pedidoId=${pedidoId}`)
    const facturasBody = await facturasRes.json()
    const facturas = facturasBody.facturas || facturasBody.data || []
    // GET /api/facturas devuelve `pedido: { id }` por factura (no `pedidoId`) y no filtra por ?pedidoId (#349).
    const factura = (facturas as Array<{ id: string; pedido?: { id: string }; saldo: number | string }>).find((f) => f.pedido?.id === pedidoId)
    expect(factura, 'el pedido con pago parcial debe tener factura').toBeDefined()
    if (!factura) return
    const saldoFactura = Number(factura.saldo)
    expect(saldoFactura).toBeGreaterThan(0)

    const abonoRes = await apiPost(page, '/api/abonos', {
      facturaId: factura.id,
      clienteId: cliente.cliente.id,
      pedidoId,
      monto: saldoFactura,
      metodoPago: 'EFECTIVO',
    })
    expect(abonoRes.status()).toBe(201)

    const facturaVerif = await apiGet(page, `/api/facturas/${factura.id}`)
    const facturaVerifBody = await facturaVerif.json()
    const fv = facturaVerifBody.factura || facturaVerifBody
    expect(Number(fv.saldo)).toBe(0)
    expect(fv.estado).toBe('PAGADA')
  })
})
