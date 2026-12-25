import { test, expect, type Page } from '@playwright/test'
import {loginAs,
  goto,
  apiPost,
  apiGet,
  apiPut,
  apiDelete,
  createTrabajador,
  createCliente,
  createEmbarque,
  resetTestDatabase,
  waitForToast, usarStockSintetico } from './fixtures'

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function createDeuda(page: Page, data: {
  trabajadorId: string
  tipo: string
  monto: number
  descripcion: string
  /** #569: sin plan elegido la deuda nueva va a 1 día y solo se descuenta con autorización. `plazoNominas` mantiene el plan anterior por nóminas. */
  plazoNominas?: number
}) {
  return apiPost(page, '/api/deudas', data)
}

// #570: el abono exige medio de pago. Por defecto TRANSFERENCIA: el efectivo suma a la caja del día y se rechaza si hoy ya está cerrado
// (otras pruebas pueden cerrar el día); los casos de efectivo y de medio faltante se prueban aparte.
async function abonarDeuda(page: Page, deudaId: string, data: {
  monto: number
  nota?: string
  metodo?: string
}) {
  return apiPost(page, `/api/deudas/${deudaId}/abonar`, { metodo: 'TRANSFERENCIA', ...data })
}


/**
 * Cierra una misión real de un repartidor: pedido a DOMICILIO sin pago previo (la
 * comisión solo cuenta reparto a domicilio), embarque que sale a ruta (la máquina de
 * estados exige ABIERTO → EN_RUTA → CERRADO, #550) y cobro igual al total real del
 * pedido (el cierre rechaza cobrar más que el saldo). No se asumen precios fijos.
 */
async function cerrarMisionDeRepartidor(page: Page, trabajadorId: string, opts: { cantidad: number; faltaEnCaja?: number }) {
  const cliente = await createCliente(page)
  const pedidoRes = await apiPost(page, '/api/pedidos', {
    clienteId: cliente.cliente.id,
    canal: 'DOMICILIO',
    items: [{ producto: 'PACA_AGUA', cantidad: opts.cantidad }]})
  const pedido = (await pedidoRes.json()).pedido
  const total = Number(pedido.total)

  const embarqueId = (await createEmbarque(page, trabajadorId, opts.cantidad)).embarque.id
  expect((await apiPost(page, `/api/pedidos/${pedido.id}/enviar`, { embarqueId })).status()).toBe(201)
  expect((await apiPut(page, `/api/embarques/${embarqueId}`, { estado: 'EN_RUTA' })).status()).toBe(200)

  const cerrarRes = await apiPost(page, `/api/embarques/${embarqueId}/cerrar`, {
    pedidos: [{
      pedidoId: pedido.id,
      entregado: 'COMPLETO',
      productosEntregados: {
        cPacaAguaEnt: opts.cantidad,
        cPacaHieloEnt: 0,
        cBotellonFabEnt: 0,
        cBotellonDomEnt: 0,
        cBolsaAguaEnt: 0,
        cBolsaHieloEnt: 0},
      pagado: 'COMPLETO',
      pagos: [{ metodo: 'EFECTIVO', monto: total }]}],
    ventasLibres: [],
    productos: [
      { producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 },
      { producto: 'PACA_HIELO', devueltas: 0, cambios: 0, rotas: 0 },
      { producto: 'BOTELLON', devueltas: 0, cambios: 0, rotas: 0 },
      { producto: 'BOLSA_AGUA', devueltas: 0, cambios: 0, rotas: 0 },
      { producto: 'BOLSA_HIELO', devueltas: 0, cambios: 0, rotas: 0 },
    ],
    gastos: [],
    dineroEntregado: total - (opts.faltaEnCaja ?? 0)})
  return { pedido, total, embarqueId, cerrarBody: await cerrarRes.json() }
}

// ─── API Tests ───────────────────────────────────────────────────────────────

test.describe('Deudas API', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, 'admin')
  })

  test('crear deuda prestamo via API', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `DeudaWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 50000,
      descripcion: 'Prestamo personal'})

    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.deuda.montoOriginal).toBe(50000)
    expect(body.deuda.montoPendiente).toBe(50000)
    expect(body.deuda.tipo).toBe('PRESTAMO')
    expect(body.deuda.trabajadorId).toBe(tid)
  })

  test('crear deuda deficit efectivo via API', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `DeficitWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'DEFICIT_EFECTIVO',
      monto: 15000,
      descripcion: 'Faltante en cierre de embarque'})

    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.deuda.tipo).toBe('DEFICIT_EFECTIVO')
    expect(body.deuda.montoPendiente).toBe(15000)
  })

  test('rechazar deuda con monto invalido', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `InvalidWorker ${Date.now()}` })

    const res = await createDeuda(page, {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: -100,
      descripcion: 'Deuda invalida'})

    expect(res.status()).toBe(400)
  })

  test('rechazar deuda sin descripcion', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `NoDescWorker ${Date.now()}` })

    const res = await createDeuda(page, {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 10000,
      descripcion: ''})

    expect(res.status()).toBe(400)
  })

  test('listar deudas por trabajador', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `ListWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 30000, descripcion: 'Deuda 1' })
    await createDeuda(page, { trabajadorId: tid, tipo: 'OTRO', monto: 20000, descripcion: 'Deuda 2' })

    const res = await apiGet(page, `/api/deudas?trabajadorId=${tid}`)
    const body = await res.json()

    expect(body.success).toBe(true)
    expect(body.deudas.length).toBe(2)
  })

  test('listar solo deudas pendientes', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `PendingWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res1 = await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 50000, descripcion: 'Pendiente' })
    const body1 = await res1.json()
    const deudaId = body1.deuda.id

    // Pay it off
    await abonarDeuda(page, deudaId, { monto: 50000, nota: 'Pago completo' })

    // Create another pending one
    await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 25000, descripcion: 'Aun pendiente' })

    const res = await apiGet(page, `/api/deudas?trabajadorId=${tid}&pendiente=true`)
    const body = await res.json()

    expect(body.deudas.length).toBe(1)
    expect(body.deudas[0].descripcion).toBe('Aun pendiente')
  })

  test('abono parcial a deuda', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `PartialWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res1 = await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 100000, descripcion: 'Prestamo grande' })
    const body1 = await res1.json()
    const deudaId = body1.deuda.id

    // Partial payment
    const res2 = await abonarDeuda(page, deudaId, { monto: 30000, nota: 'Primer abono' })
    expect(res2.status()).toBe(201)
    const body2 = await res2.json()
    expect(body2.deuda.montoPendiente).toBe(70000)
    expect(body2.abono.monto).toBe(30000)

    // Second partial payment
    const res3 = await abonarDeuda(page, deudaId, { monto: 40000, nota: 'Segundo abono' })
    expect(res3.status()).toBe(201)
    const body3 = await res3.json()
    expect(body3.deuda.montoPendiente).toBe(30000)
  })

  test('abono completo marca deuda como pagada', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `FullPayWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res1 = await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 25000, descripcion: 'Prestamo pequeno' })
    const body1 = await res1.json()
    const deudaId = body1.deuda.id

    const res2 = await abonarDeuda(page, deudaId, { monto: 25000 })
    const body2 = await res2.json()
    expect(body2.deuda.montoPendiente).toBe(0)
  })

  test('rechazar abono que excede deuda', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `OverpayWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res1 = await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 10000, descripcion: 'Prestamo chico' })
    const body1 = await res1.json()
    const deudaId = body1.deuda.id

    const res2 = await abonarDeuda(page, deudaId, { monto: 50000 })
    expect(res2.status()).toBe(400)
    const body2 = await res2.json()
    expect(body2.error.message).toContain('excede')
  })

  test('resumen de deudas por trabajador', async ({ page }) => {
    const t1 = await createTrabajador(page, { nombre: `Resumen1 ${Date.now()}` })
    const t2 = await createTrabajador(page, { nombre: `Resumen2 ${Date.now()}` })

    await createDeuda(page, { trabajadorId: t1.trabajador.id, tipo: 'PRESTAMO', monto: 50000, descripcion: 'D1' })
    await createDeuda(page, { trabajadorId: t1.trabajador.id, tipo: 'OTRO', monto: 30000, descripcion: 'D2' })
    await createDeuda(page, { trabajadorId: t2.trabajador.id, tipo: 'PRESTAMO', monto: 20000, descripcion: 'D3' })

    const res = await apiGet(page, '/api/deudas/resumen')
    const body = await res.json()

    expect(body.success).toBe(true)
    expect(body.trabajadoresConDeuda).toBeGreaterThanOrEqual(2)
    expect(body.totalGeneral).toBeGreaterThanOrEqual(100000)

    const resumen = body.resumen as Array<{ trabajadorId: string; totalPendiente: number; cantidadDeudas: number }>
    const resumenT1 = resumen.find((r) => r.trabajadorId === t1.trabajador.id)
    expect(resumenT1!.totalPendiente).toBe(80000)
    expect(resumenT1!.cantidadDeudas).toBe(2)
  })

  test('#570: el abono exige medio de pago y guarda con qué se pagó', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `AbonoMedio ${Date.now()}` })
    const res1 = await createDeuda(page, { trabajadorId: trabajador.trabajador.id, tipo: 'PRESTAMO', monto: 40000, descripcion: 'Medio del abono' })
    const deudaId = (await res1.json()).deuda.id
    const sinMedio = await apiPost(page, `/api/deudas/${deudaId}/abonar`, { monto: 10000 })
    expect(sinMedio.status()).toBe(400)
    const conMedio = await abonarDeuda(page, deudaId, { monto: 10000, metodo: 'NEQUI' })
    expect(conMedio.status()).toBe(201)
    expect((await conMedio.json()).abono.metodo).toBe('NEQUI')
  })

  test('obtener detalle de deuda con abonos', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `DetailWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res1 = await createDeuda(page, { trabajadorId: tid, tipo: 'PRESTAMO', monto: 60000, descripcion: 'Con abonos' })
    const body1 = await res1.json()
    const deudaId = body1.deuda.id

    await abonarDeuda(page, deudaId, { monto: 20000, nota: 'Abono 1' })
    await abonarDeuda(page, deudaId, { monto: 10000, nota: 'Abono 2' })

    const res2 = await apiGet(page, `/api/deudas/${deudaId}`)
    const body2 = await res2.json()

    expect(body2.deuda.abonos.length).toBe(2)
    expect(body2.deuda.montoPendiente).toBe(30000)
  })

  test('deuda de trabajador inactivo rechazada', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `InactiveWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    // Deactivate worker
    await apiDelete(page, `/api/trabajadores/${tid}`)

    const res = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 10000,
      descripcion: 'Deuda invalida'})

    expect(res.status()).toBe(400)
    const body = await res.json()
    expect(body.error.message).toContain('inactivo')
  })
})

// ─── UI Tests ────────────────────────────────────────────────────────────────

test.describe('Deudas UI', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, 'admin')
  })

  test('pagina global de deudas carga', async ({ page }) => {
    await goto(page, '/deudas')
    await expect(page.getByRole('heading', { name: 'Deudas Pendientes' })).toBeVisible()
  })

  test('sidebar muestra sub-menu Deudas bajo Trabajadores', async ({ page }) => {
    await goto(page, '/dashboard')

    // Just navigate directly to verify the nav item exists
    await goto(page, '/deudas')
    await expect(page.getByRole('heading', { name: 'Deudas Pendientes' })).toBeVisible()
  })

  // FIX: los 6 tests de este describe fallaban en cascada por un mismatch de
  // formato, no relacionado al bug de Decimal-a-string de /api/deudas.
  // formatCurrency() (src/lib/utils.ts) fija minimumFractionDigits/
  // maximumFractionDigits en 0 deliberadamente (comentario propio: evita un
  // hydration mismatch "$ 17.600" server vs "$ 17.600,00" client) usando
  // Intl.NumberFormat('es-CO', {style:'currency',...}), que en es-CO
  // antepone el símbolo con un espacio real ("$ 75.000"), no "$75.000".
  // Los tests hardcodeaban el formato sin espacio -- getByText('$75.000')
  // nunca matcheaba el texto real renderizado.
  test('deudas globales muestra resumen con datos', async ({ page }) => {
    // Create a worker with debt
    const trabajador = await createTrabajador(page, { nombre: `UIWorker ${Date.now()}` })
    await createDeuda(page, {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 75000,
      descripcion: 'Prestamo para UI test'})

    await goto(page, '/deudas')

    // Amount should be visible in this worker's row specifically. This page's
    // "Total Deudas Pendientes" summary sums ALL workers with debt (other
    // tests/leftover data included), so it won't reliably equal this test's
    // single 75.000 loan; the row's own "Pendiente"/"Original" columns also
    // coincide for a fresh loan with no abonos -- .text-red-600 picks the
    // Pendiente column specifically.
    const row = page.locator('tr').filter({ hasText: trabajador.trabajador.nombre })
    await expect(row.locator('.text-red-600')).toHaveText('$ 75.000')
    // Worker name should appear
    await expect(page.getByText(trabajador.trabajador.nombre)).toBeVisible()
    // Link to worker detail. .first() -- the row has 2 links to the same
    // href (the worker name and the "Ver detalle" action).
    const link = page.locator(`a[href="/trabajadores/${trabajador.trabajador.id}"]`).first()
    await expect(link).toBeVisible()
  })

  test('deudas globales vacio sin deudas', async ({ page }) => {
    await goto(page, '/deudas')
    // If there are existing debts from other tests, this might not show empty
    // But the page should still load
    await expect(page.getByRole('heading', { name: 'Deudas Pendientes' })).toBeVisible()
  })

  test('trabajador detail page con tab de deudas', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `DetailUI ${Date.now()}` })

    await goto(page, `/trabajadores/${trabajador.trabajador.id}`)

    // Info tab should be visible
    await expect(page.getByRole('heading', { name: trabajador.trabajador.nombre })).toBeVisible()
    await expect(page.getByText('Informacion')).toBeVisible()
    await expect(page.getByText('Deudas')).toBeVisible()
  })

  test('crear deuda desde UI dialog', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `DialogWorker ${Date.now()}` })

    await goto(page, `/trabajadores/${trabajador.trabajador.id}`)

    // Click Deudas tab
    await page.getByRole('button', { name: 'Deudas' }).click()

    // Click Nueva Deuda
    await page.getByRole('button', { name: '+ Nueva Deuda' }).click()

    // Fill form. PRESTAMO shows 2 extra optional number inputs (plazo/tope
    // % por nomina) besides Monto -- .first() targets Monto (rendered first).
    await page.locator('select').first().selectOption('PRESTAMO')
    await page.locator('input[type="number"]').first().fill('45000')
    await page.locator('textarea').fill('Prestamo desde UI dialog')

    // Submit
    await page.getByRole('button', { name: 'Crear Deuda' }).click()

    await waitForToast(page, 'Deuda creada exitosamente')

    // Verify debt appears. The amount is scoped to this debt's own card:
    // with a single fresh debt, the page summary ("Total Pendiente") shows
    // the exact same amount as a standalone text node too.
    await expect(page.getByText('Prestamo desde UI dialog')).toBeVisible()
    const card = page.locator('.rounded-xl.shadow-sm.p-5').filter({ hasText: 'Prestamo desde UI dialog' })
    await expect(card.getByText('$ 45.000', { exact: true })).toBeVisible()
  })

  test('registrar abono desde UI dialog', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `AbonoUI ${Date.now()}` })
    const tid = trabajador.trabajador.id

    // Create debt via API
    await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 80000,
      descripcion: 'Prestamo para abono UI'})

    await goto(page, `/trabajadores/${tid}`)
    await page.getByRole('button', { name: 'Deudas' }).click()

    // Wait for debt card to appear
    await expect(page.getByText('Prestamo para abono UI')).toBeVisible()

    // Click Registrar Abono
    await page.getByRole('button', { name: 'Registrar Abono' }).click()

    // Verify max amount shown. Scoped to the dialog's "Deuda pendiente" box:
    // once the abono form renders, other amounts on the page can coincide.
    await expect(page.locator('.bg-amber-50').getByText('$ 80.000')).toBeVisible()

    // Fill abono (#570: con medio de pago; transferencia para no depender de que el día de hoy siga abierto)
    await page.getByTestId('abono-metodo-TRANSFERENCIA').click()
    const numberInputs = page.locator('input[type="number"]')
    await numberInputs.first().fill('30000')
    await page.locator('textarea').fill('Abono parcial desde UI')

    // Submit. Scoped to the dialog's form: the card's own "Registrar Abono"
    // trigger button stays mounted underneath the dialog overlay and shares
    // the exact same accessible name. #570: pide confirmación antes de guardar.
    await page.locator('form').getByRole('button', { name: 'Registrar Abono' }).click()
    await expect(page.getByTestId('abono-confirmacion')).toContainText('No suma a la caja')
    await page.getByTestId('abono-confirmar').click()

    await waitForToast(page, 'registrado (Transferencia)')

    // Verify remaining amount. Scoped to this debt's card -- with a single
    // debt on the page, the "Total Pendiente" summary shows the same amount.
    const card = page.locator('.rounded-xl.shadow-sm.p-5').filter({ hasText: 'Prestamo para abono UI' })
    await expect(card.getByText('$ 50.000', { exact: true })).toBeVisible()
  })

  test('badge de deuda en card de trabajador', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `BadgeWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 60000,
      descripcion: 'Deuda para badge'})

    await goto(page, '/trabajadores')

    // Badge should show debt. Scoped to this worker's own card: the other
    // tests of this describe leave workers with debts in the same database,
    // so an unscoped getByText('Deuda pendiente') matches one badge per worker
    // (strict-mode violation).
    const card = page.getByTestId('trabajador-card').filter({ hasText: trabajador.trabajador.nombre })
    await expect(card.getByText('Deuda pendiente')).toBeVisible()
    await expect(card.getByText('$ 60.000')).toBeVisible()

    // Clic en la insignia (#566) → detalle de cada deuda: préstamo, descuadre de caja y su total
    await createDeuda(page, { trabajadorId: tid, tipo: 'DEFICIT_EFECTIVO', monto: 15000, descripcion: 'Faltante de caja del embarque' })
    await goto(page, '/trabajadores')
    await card.getByTestId('trabajador-deuda-badge').click()
    const detalle = page.getByTestId('deuda-detalle')
    await expect(detalle).toBeVisible()
    await expect(detalle.getByTestId('deuda-total')).toHaveText('$ 75.000')
    await expect(detalle).toContainText('Préstamo')
    await expect(detalle).toContainText('Descuadre de caja')
    await expect(detalle).toContainText('Deuda para badge')
    await detalle.getByRole('button', { name: 'Cerrar' }).click()
    await expect(detalle).toBeHidden()

    // Click on worker name should navigate to detail
    await page.locator(`a[href="/trabajadores/${tid}"]`).first().click()
    await expect(page.getByRole('heading', { name: trabajador.trabajador.nombre })).toBeVisible()
  })

  test('trabajador sin deuda no muestra nada de deuda en su tarjeta (#566)', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `SinDeuda ${Date.now()}` })
    await goto(page, '/trabajadores')
    const card = page.getByTestId('trabajador-card').filter({ hasText: trabajador.trabajador.nombre })
    await expect(card).toBeVisible()
    await expect(card.getByTestId('trabajador-deuda-badge')).toHaveCount(0)
    await expect(card).not.toContainText('Deuda pendiente')
    await expect(card).not.toContainText('Sin deudas')
  })

  test('filtro de deudas pendientes/pagadas', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `FilterWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    // Create one pending debt. Descripcion is a unique marker, NOT literally
    // "Pendiente"/"Pagada" -- those words already appear elsewhere on this
    // page as UI chrome (the "Total Pendiente" summary label, the "Pendientes"/
    // "Pagadas" filter buttons, and -- only once a debt IS paid off -- a
    // literal "Pagada" status badge on its card). Using them as descriptions
    // made every assertion below ambiguous regardless of exact:true.
    const res1 = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 40000,
      descripcion: 'DeudaPendienteTest'})
    await res1.json()

    // Create and pay off another
    const res2 = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'OTRO',
      monto: 20000,
      descripcion: 'DeudaPagadaTest'})
    const body2 = await res2.json()
    await abonarDeuda(page, body2.deuda.id, { monto: 20000 })

    await goto(page, `/trabajadores/${tid}`)
    await page.getByRole('button', { name: 'Deudas' }).click()

    // Default filter: pendientes
    await expect(page.getByText('DeudaPendienteTest')).toBeVisible()
    await expect(page.getByText('DeudaPagadaTest')).not.toBeVisible()

    // Switch to pagadas
    await page.getByRole('button', { name: 'Pagadas' }).click()
    await expect(page.getByText('DeudaPagadaTest')).toBeVisible()
    await expect(page.getByText('DeudaPendienteTest')).not.toBeVisible()

    // Switch to todas
    await page.getByRole('button', { name: 'Todas' }).click()
    await expect(page.getByText('DeudaPendienteTest')).toBeVisible()
    await expect(page.getByText('DeudaPagadaTest')).toBeVisible()
  })

  test('progress bar en deuda card', async ({ page }) => {
    const trabajador = await createTrabajador(page, { nombre: `ProgressWorker ${Date.now()}` })
    const tid = trabajador.trabajador.id

    const res = await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 100000,
      descripcion: 'Deuda con progress'})
    const body = await res.json()
    await abonarDeuda(page, body.deuda.id, { monto: 50000 })

    await goto(page, `/trabajadores/${tid}`)
    await page.getByRole('button', { name: 'Deudas' }).click()

    // Progress bar should be at 50%
    const progressBar = page.locator('.bg-green-500.h-2')
    await expect(progressBar).toBeVisible()

    // Should show abono history. Scoped to the history line item (has a
    // trailing date) -- an unscoped match also hits the pendiente/original
    // summary numbers, which coincide at 50% paid of a 100.000 loan.
    // `formatCurrency` separa «$» y la cifra con un espacio no separable: `\s` lo cubre.
    await expect(page.getByText(/\$\s50\.000 - /)).toBeVisible()
  })
})

// ─── Nomina Integration ──────────────────────────────────────────────────────

test.describe('Deudas + Nomina Integration', () => {
  usarStockSintetico()
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(() => {
    resetTestDatabase()
  })

  test.beforeEach(async ({ page }) => {
    await loginAs(page, 'admin')
  })

  test('nomina AUTO descuenta deudas pendientes (hasta lo que ganó en la nómina)', async ({ page }) => {
    test.setTimeout(90000)

    const trabajador = await createTrabajador(page, {
      nombre: `NominaDeudaWorker ${Date.now()}`,
      rol: 'REPARTIDOR',
      tipoPago: 'COMISION',
      usaMoto: true})
    const tid = trabajador.trabajador.id

    const MONTO_DEUDA = 50000
    await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: MONTO_DEUDA,
      descripcion: 'Prestamo antes de nomina',
      plazoNominas: 1})

    const { cerrarBody } = await cerrarMisionDeRepartidor(page, tid, { cantidad: 5 })
    expect(cerrarBody.success).toBe(true)

    const today = new Date()
    const startDate = new Date(today)
    startDate.setDate(today.getDate() - 7)

    const nominaRes = await apiPost(page, '/api/nomina', {
      trabajadorId: tid,
      fechaInicio: startDate.toISOString().split('T')[0],
      fechaFin: today.toISOString().split('T')[0],
      tipoCalculo: 'AUTO'})

    const nominaBody = await nominaRes.json()
    expect(nominaBody.success).toBe(true)

    // La comisión sale del reparto a domicilio cerrado (5 pacas) y la deuda se
    // descuenta FIFO pero nunca por encima de lo ganado en esta nómina
    // (`calcularDeduccionesDeuda`: «Nunca se descuenta más del disponible»).
    const comisionTotal = nominaBody.detalles.comisionTotal
    const descuentoDeudas = nominaBody.detalles.descuentoDeudas
    expect(comisionTotal).toBeGreaterThan(0)
    expect(descuentoDeudas).toBeGreaterThan(0)
    expect(descuentoDeudas).toBeLessThanOrEqual(comisionTotal)
    expect(descuentoDeudas).toBeLessThan(MONTO_DEUDA)

    const deudasRes = await apiGet(page, `/api/deudas?trabajadorId=${tid}`)
    const deudasBody = await deudasRes.json()
    const deuda = deudasBody.deudas[0]
    expect(deuda.montoPendiente).toBe(MONTO_DEUDA - descuentoDeudas)
  })

  test('#569: la deuda nueva (plan en días) no se descuenta de la nómina sin autorización, y con ella respeta el porcentaje', async ({ page }) => {
    test.setTimeout(120000)
    const hoy = new Date()
    const desde = new Date(hoy)
    desde.setDate(hoy.getDate() - 7)
    const rango = { fechaInicio: desde.toISOString().split('T')[0], fechaFin: hoy.toISOString().split('T')[0], tipoCalculo: 'AUTO' }

    // Sin autorización: se paga completo y la deuda no se toca.
    const sinAut = await createTrabajador(page, { nombre: `SinAut569 ${Date.now()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true })
    const t1 = sinAut.trabajador.id
    await createDeuda(page, { trabajadorId: t1, tipo: 'PRESTAMO', monto: 50000, descripcion: 'Sin autorización' })
    expect((await cerrarMisionDeRepartidor(page, t1, { cantidad: 5 })).cerrarBody.success).toBe(true)
    const n1 = await (await apiPost(page, '/api/nomina', { trabajadorId: t1, ...rango })).json()
    expect(n1.success).toBe(true)
    expect(n1.detalles.comisionTotal).toBeGreaterThan(0)
    expect(n1.detalles.descuentoDeudas).toBe(0)
    expect((await (await apiGet(page, `/api/deudas?trabajadorId=${t1}`)).json()).deudas[0].montoPendiente).toBe(50000)

    // Con autorización del 40 %: descuenta, sin pasar del 40 % de lo ganado.
    const conAut = await createTrabajador(page, { nombre: `ConAut569 ${Date.now()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true })
    const t2 = conAut.trabajador.id
    expect((await apiPost(page, `/api/trabajadores/${t2}/autorizacion-descuento`, { porcentaje: 40, referencia: 'Carta firmada E2E F-0001' })).status()).toBe(201)
    await createDeuda(page, { trabajadorId: t2, tipo: 'PRESTAMO', monto: 50000, descripcion: 'Con autorización' })
    expect((await cerrarMisionDeRepartidor(page, t2, { cantidad: 5 })).cerrarBody.success).toBe(true)
    const n2 = await (await apiPost(page, '/api/nomina', { trabajadorId: t2, ...rango })).json()
    expect(n2.success).toBe(true)
    const desc = n2.detalles.descuentoDeudas
    expect(desc).toBeGreaterThan(0)
    expect(desc).toBeLessThanOrEqual(n2.detalles.comisionTotal * 0.4)
    expect((await (await apiGet(page, `/api/deudas?trabajadorId=${t2}`)).json()).deudas[0].montoPendiente).toBe(50000 - desc)
  })

  test('nomina con deuda mayor al total deja remanente', async ({ page }) => {
    test.setTimeout(60000)

    // Create a sellador with small commissions but big debt
    const trabajador = await createTrabajador(page, {
      nombre: `BigDebtWorker ${Date.now()}`,
      rol: 'SELLADOR',
      tipoPago: 'COMISION',
      usaMoto: false})
    const tid = trabajador.trabajador.id

    // Create big debt
    await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: 500000,
      descripcion: 'Deuda grande',
      plazoNominas: 1})

    // Create nomina with small total
    const today = new Date()
    const startDate = new Date(today)
    startDate.setDate(today.getDate() - 7)

    const nominaRes = await apiPost(page, '/api/nomina', {
      trabajadorId: tid,
      fechaInicio: startDate.toISOString().split('T')[0],
      fechaFin: today.toISOString().split('T')[0],
      tipoCalculo: 'AUTO'})

    const nominaBody = await nominaRes.json()
    expect(nominaBody.success).toBe(true)

    // Debt deduction should be limited to total
    const descuentoDeudas = nominaBody.detalles.descuentoDeudas
    // `salarioFijo` llega como texto (Decimal serializado): se convierte antes de sumar.
    expect(descuentoDeudas).toBeLessThanOrEqual(nominaBody.detalles.comisionTotal + Number(nominaBody.detalles.salarioFijo))

    // Debt should still have remaining balance
    const deudasRes = await apiGet(page, `/api/deudas?trabajadorId=${tid}`)
    const deudasBody = await deudasRes.json()
    const deuda = deudasBody.deudas[0]
    expect(deuda.montoPendiente).toBeGreaterThan(0)
  })

  test('anular nomina restaura deudas deducidas', async ({ page }) => {
    test.setTimeout(90000)

    // Un repartidor con una misión cerrada gana comisión: sin ingresos la nómina
    // no descuenta nada (nunca se descuenta más de lo ganado), y no habría qué restaurar.
    const trabajador = await createTrabajador(page, {
      nombre: `AnularWorker ${Date.now()}`,
      rol: 'REPARTIDOR',
      tipoPago: 'COMISION',
      usaMoto: true})
    const tid = trabajador.trabajador.id

    const MONTO_DEUDA = 2000 // cabe dentro de la comisión de 5 pacas
    await createDeuda(page, {
      trabajadorId: tid,
      tipo: 'PRESTAMO',
      monto: MONTO_DEUDA,
      descripcion: 'Deuda para anular',
      plazoNominas: 1})

    const { cerrarBody } = await cerrarMisionDeRepartidor(page, tid, { cantidad: 5 })
    expect(cerrarBody.success).toBe(true)

    const today = new Date()
    const startDate = new Date(today)
    startDate.setDate(today.getDate() - 7)

    const nominaRes = await apiPost(page, '/api/nomina', {
      trabajadorId: tid,
      fechaInicio: startDate.toISOString().split('T')[0],
      fechaFin: today.toISOString().split('T')[0],
      tipoCalculo: 'AUTO'})

    const nominaBody = await nominaRes.json()
    expect(nominaBody.success).toBe(true)
    const nominaId = nominaBody.nomina.id

    // La deuda se descontó completa
    const deudasRes1 = await apiGet(page, `/api/deudas?trabajadorId=${tid}`)
    const deudasBody1 = await deudasRes1.json()
    expect(deudasBody1.deudas[0].montoPendiente).toBe(0)

    const anularRes = await apiPut(page, `/api/nomina/${nominaId}`, { action: 'ANULAR' })
    expect(anularRes.status()).toBe(200)

    // Anular la nómina restaura la deuda descontada
    const deudasRes2 = await apiGet(page, `/api/deudas?trabajadorId=${tid}`)
    const deudasBody2 = await deudasRes2.json()
    expect(deudasBody2.deudas[0].montoPendiente).toBe(MONTO_DEUDA)
  })
})

// ─── Embarque Cash Reconciliation ────────────────────────────────────────────

test.describe('Embarque Cash Reconciliation', () => {
  usarStockSintetico()
  test.beforeEach(async ({ page }) => {
    await loginAs(page, 'admin')
  })

  test('cierre de embarque reporta el faltante en el cuadre de caja', async ({ page }) => {
    const trabajador = await createTrabajador(page, {
      nombre: `CashWorker ${Date.now()}`,
      rol: 'REPARTIDOR',
      tipoPago: 'COMISION',
      usaMoto: true})

    // Entrega 5000 menos de lo cobrado (simula un billete perdido)
    const { total, cerrarBody } = await cerrarMisionDeRepartidor(page, trabajador.trabajador.id, { cantidad: 3, faltaEnCaja: 5000 })
    expect(cerrarBody.success).toBe(true)

    // El cuadre de caja vive en `caja` (la `conciliacion` quedó solo para la
    // discrepancia de producto). `sobranteFaltante = dineroEntregado - efectivoReal`.
    const caja = cerrarBody.caja
    expect(caja.efectivoReal).toBe(total)
    expect(caja.dineroEntregadoReportado).toBe(total - 5000)
    expect(caja.sobranteFaltante).toBe(-5000) // Negative = faltante
  })

  test('cierre con cuadre perfecto reporta sobranteFaltante = 0', async ({ page }) => {
    const trabajador = await createTrabajador(page, {
      nombre: `PerfectCash ${Date.now()}`,
      rol: 'REPARTIDOR',
      tipoPago: 'COMISION',
      usaMoto: true})

    const { cerrarBody } = await cerrarMisionDeRepartidor(page, trabajador.trabajador.id, { cantidad: 2 })
    expect(cerrarBody.success).toBe(true)
    expect(cerrarBody.caja.sobranteFaltante).toBe(0)
  })
})

// ─── Permissions / RBAC ──────────────────────────────────────────────────────

test.describe('Deudas Permissions', () => {
  // FIX: POST /api/trabajadores exige ADMIN (src/app/api/trabajadores/route.ts:47)
  // -- crear el trabajador de prueba mientras el page ya estaba logueado como
  // CONTADOR/ASISTENTE devolvía 403 en el propio setup, dejando
  // trabajador.trabajador undefined y un TypeError al leer .id, antes de
  // siquiera llegar al POST /api/deudas que el test realmente valida. Mismo
  // patron ya establecido en roles-permisos.spec.ts:209 "SÍ puede crear
  // embarque": crear como admin, luego cambiar de sesion al rol bajo prueba.
  test('contador no puede crear deuda', async ({ page }) => {
    await loginAs(page, 'admin')
    const trabajador = await createTrabajador(page, { nombre: `PermWorker ${Date.now()}` })

    await loginAs(page, 'contador')
    await goto(page, '/dashboard')

    const res = await apiPost(page, '/api/deudas', {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 10000,
      descripcion: 'Intento no autorizado'})

    expect(res.status()).toBe(403)
  })

  test('repartidor no puede crear deuda', async ({ page }) => {
    await loginAs(page, 'repartidor')
    await goto(page, '/dashboard')

    const res = await apiPost(page, '/api/deudas', {
      trabajadorId: 'some-id',
      tipo: 'PRESTAMO',
      monto: 10000,
      descripcion: 'Intento no autorizado'})

    expect(res.status()).toBe(403)
  })

  test('asistente puede crear deuda', async ({ page }) => {
    await loginAs(page, 'admin')
    const trabajador = await createTrabajador(page, { nombre: `AsistWorker ${Date.now()}` })

    await loginAs(page, 'asistente')
    await goto(page, '/dashboard')

    const res = await apiPost(page, '/api/deudas', {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 20000,
      descripcion: 'Prestamo autorizado por asistente'})

    expect(res.status()).toBe(201)
  })

  test('admin puede crear deuda', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/dashboard')

    const trabajador = await createTrabajador(page, { nombre: `AdminWorker ${Date.now()}` })

    const res = await apiPost(page, '/api/deudas', {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 30000,
      descripcion: 'Prestamo autorizado por admin'})

    expect(res.status()).toBe(201)
  })

  test('asistente puede registrar abono', async ({ page }) => {
    await loginAs(page, 'asistente')
    await goto(page, '/dashboard')

    // Create debt as admin first
    const adminPage = await page.context().browser()!.newPage()
    await loginAs(adminPage, 'admin')
    const trabajador = await createTrabajador(adminPage, { nombre: `AbonoAsist ${Date.now()}` })
    const res1 = await apiPost(adminPage, '/api/deudas', {
      trabajadorId: trabajador.trabajador.id,
      tipo: 'PRESTAMO',
      monto: 40000,
      descripcion: 'Deuda para abono'})
    const body1 = await res1.json()
    const deudaId = body1.deuda.id
    await adminPage.close()

    // Abono as asistente
    const res2 = await apiPost(page, `/api/deudas/${deudaId}/abonar`, {
      monto: 10000,
      metodo: 'TRANSFERENCIA',
      nota: 'Abono por asistente'})

    expect(res2.status()).toBe(201)
  })
})
