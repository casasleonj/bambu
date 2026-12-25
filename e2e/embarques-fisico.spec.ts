// @tests Tab "Físico" del detalle de embarque — ledger físico, recovery y botellones.
// Suite robusta: happy paths (SOBRANTE y FALTANTE), validaciones de formulario,
// límites de permisos por rol, idempotencia offline (retry con mismo offlineId)
// y responsive/mobile. No solo el camino feliz — también los casos límite que
// el propio contrato del plan maestro exige (ver docs/adr/ADR-*).
import { test, expect, loginAs, goto, skipBaseCaja, createTrabajador, createEmbarque, createCliente, apiPost, apiGet, BASE, waitForToast, checkHorizontalOverflow, usarStockSintetico } from './fixtures'
import type { Page } from '@playwright/test'

// #1298: estos casos prueban el ledger físico, no la disponibilidad de inventario.
// La carga de 1 paca necesita stock, que otras specs del shard pueden haber agotado.
usarStockSintetico()

// checkTouchTargets() de fixtures.ts revisa los primeros 20 elementos
// interactivos de TODA la página en orden de DOM — en esta pantalla eso
// captura el header/sidebar global preexistente (hamburguesa, badge de
// sync, chevron de usuario), no el contenido del tab Físico. Acotamos la
// revisión al panel que realmente construimos.
async function checkTouchTargetsIn(page: Page, containerTestId: string, minSize = 44) {
  const container = page.getByTestId(containerTestId)
  const buttons = container.locator('button, [role="button"], a, input[type="submit"]')
  const count = await buttons.count()
  const failures: string[] = []
  for (let i = 0; i < count; i++) {
    const box = await buttons.nth(i).boundingBox()
    if (box && (box.width < minSize || box.height < minSize)) {
      const text = (await buttons.nth(i).textContent())?.trim().slice(0, 30)
      failures.push(`Button ${i} ("${text}"): ${box.width.toFixed(0)}x${box.height.toFixed(0)} (min: ${minSize}x${minSize})`)
    }
  }
  if (failures.length > 0) {
    throw new Error(`Touch targets too small en #${containerTestId}:\n${failures.join('\n')}`)
  }
}

async function setup(
  page: Page,
  actingRole: 'admin' | 'asistente' = 'admin',
  opts: { sinCarga?: boolean; botellones?: number } = {},
) {
  // POST /api/trabajadores es ADMIN-only — la creación de datos de setup
  // siempre corre como admin, independientemente del rol que interactúe
  // luego con la UI (así el test de ASISTENTE prueba su acceso real a la
  // pantalla, no si puede crear un trabajador, que no puede).
  await loginAs(page, 'admin')
  const t = await createTrabajador(page)
  const trabajadorId = t.trabajador?.id || t.data?.id
  // Crear un embarque con carga > 0 escribe un EmbarqueMovimiento{CARGA} por
  // producto (dual-write F5). `sinCarga` crea el embarque con carga 0 para
  // los tests que necesitan partir de un ledger físico vacío.
  const e = opts.sinCarga
    ? await (await apiPost(page, '/api/embarques', {
        trabajadorId,
        horaSalida: '08:00',
        carga: [{ producto: 'PACA_AGUA', cargadas: 0 }],
      })).json()
    : await createEmbarque(page, trabajadorId, opts.botellones ? [{ producto: 'PACA_AGUA', cargadas: 1 }, { producto: 'BOTELLON', cargadas: opts.botellones }] : 1)
  const embarqueId = e.embarque?.id || e.data?.id
  if (actingRole !== 'admin') {
    await loginAs(page, actingRole)
  }
  return { trabajadorId, embarqueId }
}

/** #353: pedido de botellón con recogida marcada por la oficina, enviado al embarque (la recogida va sobre él). */
async function pedidoBotellonEnEmbarque(page: Page, embarqueId: string, cantidad: number) {
  const cliente = await createCliente(page)
  const res = await apiPost(page, '/api/pedidos', {
    clienteId: cliente.cliente.id,
    canal: 'DOMICILIO',
    ventaRapida: false,
    recogerBotellon: true,
    items: [{ producto: 'BOTELLON', cantidad }],
  })
  expect(res.ok()).toBe(true)
  const body = await res.json()
  const pedidoId: string = body.pedido?.id || body.id
  const enviar = await apiPost(page, `/api/pedidos/${pedidoId}/enviar`, { embarqueId })
  expect(enviar.status()).toBe(201)
  return { pedidoId, clienteNombre: cliente.cliente.nombre as string }
}

async function abrirTabFisico(page: Page, embarqueId: string) {
  await goto(page, `/embarques/${embarqueId}`)
  await page.getByTestId('tab-fisico').click()
  await expect(page.getByTestId('movimientos-timeline')).toBeVisible()
}

test.describe('Embarques — Tab Físico — Happy path', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('SOBRANTE: registrar movimiento, resolver sobrante contra él y ver el disponible restante actualizarse', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { sinCarga: true })
    await abrirTabFisico(page, embarqueId)

    await expect(page.getByText('Sin movimientos registrados todavía.')).toBeVisible()
    await expect(page.getByText('Sin sobrantes ni faltantes registrados todavía.')).toBeVisible()

    await page.getByTestId('registrar-movimiento-button').click()
    await page.getByTestId('movimiento-tipo-CUSTODY_TRANSFER').click()
    await page.getByTestId('movimiento-cantidad-input').fill('10')
    await page.getByTestId('movimiento-origen-select').selectOption('ALMACEN')
    await page.getByTestId('movimiento-destino-select').selectOption('VEHICULO')
    await page.getByTestId('movimiento-submit-button').click()
    await waitForToast(page, 'Movimiento registrado')
    await expect(page.getByTestId('movimientos-timeline')).toContainText('Transferencia')

    await page.getByTestId('nueva-recovery-decision-button').click()
    await expect(page.getByTestId('recovery-tipo-sobrante')).toHaveClass(/border-green-500/)
    const sourceSelect = page.getByTestId('recovery-source-select')
    await expect(sourceSelect.locator('option', { hasText: 'disponible: 10 de 10' })).toHaveCount(1)
    await sourceSelect.selectOption({ index: 1 })
    await expect(page.getByText('Disponible restante:')).toBeVisible()
    await page.getByTestId('recovery-cantidad-input').fill('4')
    await page.getByTestId('recovery-cantidad-aplicada-input').fill('4')
    await page.getByTestId('recovery-reason-input').fill('Sobrante detectado tras verificación en bodega')
    await page.getByTestId('recovery-submit-button').click()
    await waitForToast(page, 'Sobrante resuelto')

    await expect(page.getByTestId('recovery-panel')).toContainText('Sobrante')
    await expect(page.getByTestId('recovery-panel')).toContainText('4 de 4')
    // La etiqueta del origen debe ser amigable, no el enum crudo.
    await expect(page.getByTestId('recovery-panel')).toContainText('Origen: Transferencia')
    await expect(page.getByTestId('recovery-panel')).not.toContainText('CUSTODY_TRANSFER')

    // El disponible restante del mismo origen ahora refleja 10 - 4 = 6.
    await page.getByTestId('nueva-recovery-decision-button').click()
    await expect(page.getByTestId('recovery-source-select').locator('option', { hasText: 'disponible: 6 de 10' })).toHaveCount(1)
    await page.getByText('Cancelar').last().click()
  })

  test('FALTANTE: no exige movimiento de origen y queda registrado como discrepancia', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await abrirTabFisico(page, embarqueId)

    await page.getByTestId('nueva-recovery-decision-button').click()
    await page.getByTestId('recovery-tipo-faltante').click()
    // No debe pedir movimiento de origen para un FALTANTE.
    await expect(page.getByTestId('recovery-source-select')).not.toBeVisible()
    await page.getByTestId('recovery-cantidad-input').fill('3')
    await page.getByTestId('recovery-cantidad-aplicada-input').fill('3')
    await page.getByTestId('recovery-reason-input').fill('Faltante detectado en conteo de cierre')
    await page.getByTestId('recovery-submit-button').click()
    await waitForToast(page, 'Faltante registrado')

    await expect(page.getByTestId('recovery-panel')).toContainText('Faltante')
    await expect(page.getByTestId('recovery-panel')).toContainText('3 de 3')
    // Un faltante nunca tiene "Origen:" — no existe fuente física.
    await expect(page.getByTestId('recovery-panel')).not.toContainText('Origen:')
  })

  test('Botellones (#353): la recogida va sobre el pedido del cliente y no hay entrega suelta', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { botellones: 2 })
    const { pedidoId, clienteNombre } = await pedidoBotellonEnEmbarque(page, embarqueId, 2)
    await abrirTabFisico(page, embarqueId)

    await expect(page.getByTestId('botellon-entrega-button')).toHaveCount(0)
    await page.getByTestId('botellon-recogida-button').click()
    await page.getByTestId('botellon-pedido-select').selectOption(pedidoId)
    await expect(page.getByTestId('botellon-cantidad-input')).toHaveValue('2')
    await page.getByTestId('botellon-confirmar-button').click()
    await waitForToast(page, 'Recogida registrada')

    await expect(page.getByTestId('botellones-recogidos')).toContainText('2')
    await expect(page.getByTestId('botellones-panel')).toContainText(clienteNombre)

    // Un solo RETORNO atribuido al pedido; ninguna ENTREGA suelta.
    const body = await (await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)).json()
    const botellones = body.movimientos.filter((m: { producto: string }) => m.producto === 'BOTELLON')
    expect(botellones).toHaveLength(2)
    expect(botellones).toEqual(expect.arrayContaining([
      expect.objectContaining({ tipo: 'CARGA', cantidad: 2 }),
      expect.objectContaining({ tipo: 'RETORNO', cantidad: 2, metadata: expect.objectContaining({ tipoEnvase: 'RECOGIDO', pedidoId, clienteId: expect.any(String) }) }),
    ]))
    expect(botellones.some((m: { tipo: string }) => m.tipo === 'ENTREGA')).toBe(false)

    // La entrega suelta por API también se rechaza.
    const suelta = await apiPost(page, `/api/embarques/${embarqueId}/botellones`, { accion: 'ENTREGA', cantidad: 1 })
    expect(suelta.status()).toBe(409)
  })

  test('Sustitución: registrar desde la UI genera RETORNO + ENTREGA (2 movimientos)', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { sinCarga: true })
    await abrirTabFisico(page, embarqueId)

    await expect(page.getByText('Sin movimientos registrados todavía.')).toBeVisible()

    await page.getByTestId('registrar-sustitucion-button').click()
    await page.getByTestId('sustitucion-cantidad-input').fill('2')
    await page.getByTestId('sustitucion-submit-button').click()
    await waitForToast(page, 'Sustitución registrada')

    // La lista de sustituciones muestra la nueva sustitución con sus 2 movimientos.
    await expect(page.getByTestId('sustituciones-list')).toContainText('Sustitución')
    await expect(page.getByTestId('sustituciones-list')).toContainText('Retorno')
    await expect(page.getByTestId('sustituciones-list')).toContainText('Entrega')

    // El ledger físico refleja exactamente esos 2 movimientos separados.
    await expect(page.getByTestId('movimientos-timeline')).toContainText('Retorno')
    await expect(page.getByTestId('movimientos-timeline')).toContainText('Entrega')
  })
})

test.describe('Embarques — Tab Físico — Validaciones de formulario', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('AJUSTE_AUTORIZADO exige efecto + autorización antes de habilitar el envío', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await abrirTabFisico(page, embarqueId)

    await page.getByTestId('registrar-movimiento-button').click()
    await page.getByTestId('movimiento-tipo-AJUSTE_AUTORIZADO').click()
    await page.getByTestId('movimiento-cantidad-input').fill('7')
    // Sin autorización todavía: el submit debe estar deshabilitado.
    await expect(page.getByTestId('movimiento-submit-button')).toBeDisabled()

    await page.getByText('+ Aumenta inventario').click()
    await expect(page.getByTestId('movimiento-submit-button')).toBeDisabled()

    await page.locator('input[placeholder="Motivo y quién autoriza este ajuste"]').fill('Autorizado por gerencia — conteo físico confirmado')
    await expect(page.getByTestId('movimiento-submit-button')).toBeEnabled()

    await page.getByTestId('movimiento-submit-button').click()
    await waitForToast(page, 'Movimiento registrado')
    await expect(page.getByTestId('movimientos-timeline')).toContainText('Ajuste autorizado')
    await expect(page.getByTestId('movimientos-timeline')).toContainText('↑ aumenta')
  })

  test('Movimiento sin cantidad mantiene el envío deshabilitado', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await abrirTabFisico(page, embarqueId)
    await page.getByTestId('registrar-movimiento-button').click()
    await page.getByTestId('movimiento-tipo-REEMPAQUE').click()
    await expect(page.getByTestId('movimiento-submit-button')).toBeDisabled()
    await page.getByTestId('movimiento-cantidad-input').fill('0')
    await expect(page.getByTestId('movimiento-submit-button')).toBeDisabled()
  })

  test('Recovery: cantidad aplicada no puede exceder la solicitada', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await abrirTabFisico(page, embarqueId)
    await page.getByTestId('nueva-recovery-decision-button').click()
    await page.getByTestId('recovery-tipo-faltante').click()
    await page.getByTestId('recovery-cantidad-input').fill('5')
    await page.getByTestId('recovery-cantidad-aplicada-input').fill('9')
    await expect(page.getByText('La cantidad aplicada no puede exceder la solicitada.')).toBeVisible()
    await expect(page.getByTestId('recovery-submit-button')).toBeDisabled()
  })

  test('Recovery SOBRANTE en un embarque sin movimientos elegibles no permite continuar', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { sinCarga: true })
    await abrirTabFisico(page, embarqueId)
    await page.getByTestId('nueva-recovery-decision-button').click()
    // SOBRANTE es el tipo por defecto; sin CARGA/RECARGA/CUSTODY_TRANSFER previos.
    await expect(page.getByText('No hay movimientos con unidades disponibles todavía.')).toBeVisible()
    await expect(page.getByTestId('recovery-source-select')).not.toBeVisible()
  })})

test.describe('Embarques — Tab Físico — CARGA en el ledger (dual-write F5)', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('crear un embarque con carga registra la CARGA en el ledger y la ofrece como origen de un SOBRANTE', async ({ page }) => {
    // createEmbarque carga 1 PACA_AGUA → un EmbarqueMovimiento{CARGA, cantidad 1}.
    const { embarqueId } = await setup(page)

    const res = await page.request.get(`${BASE}/api/embarques/${embarqueId}/movimientos`)
    const body = await res.json()
    const cargas = body.movimientos.filter((m: { tipo: string }) => m.tipo === 'CARGA')
    expect(cargas).toHaveLength(1)
    expect(cargas[0]).toMatchObject({ producto: 'PACA_AGUA', cantidad: 1, destino: 'VEHICULO' })

    await abrirTabFisico(page, embarqueId)
    await expect(page.getByTestId('movimientos-timeline')).toContainText('Carga')
    await expect(page.getByText('Sin movimientos registrados todavía.')).not.toBeVisible()

    await page.getByTestId('nueva-recovery-decision-button').click()
    await expect(page.getByTestId('recovery-source-select').locator('option', { hasText: 'disponible: 1 de 1' })).toHaveCount(1)
  })
})

test.describe('Embarques — Tab Físico — Permisos por rol', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('REPARTIDOR es redirigido antes de ver el detalle del embarque (view:embarques no está en su matriz)', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await skipBaseCaja(page)
    await loginAs(page, 'repartidor')
    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await expect(page).toHaveURL(/\/repartidor$/)
  })

  test('ASISTENTE puede registrar movimientos igual que ADMIN (no es exclusivo de ADMIN)', async ({ page }) => {
    const { embarqueId } = await setup(page, 'asistente')
    await abrirTabFisico(page, embarqueId)
    await expect(page.getByTestId('registrar-movimiento-button')).toBeVisible()
    await page.getByTestId('registrar-movimiento-button').click()
    await page.getByTestId('movimiento-tipo-DESCARTE').click()
    await page.getByTestId('movimiento-cantidad-input').fill('2')
    await page.getByTestId('movimiento-submit-button').click()
    await waitForToast(page, 'Movimiento registrado')
  })
})

test.describe('Embarques — Tab Físico — Idempotencia (retry offline)', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('POST /movimientos con el mismo offlineId dos veces no duplica', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const e = await createEmbarque(page, t.trabajador?.id || t.data?.id)
    const embarqueId = e.embarque?.id || e.data?.id
    const offlineId = `e2e-fisico-${Date.now()}`
    const body = { tipo: 'DESCARTE', producto: 'PACA_AGUA', cantidad: 3, offlineId }

    const r1 = await apiPost(page, `/api/embarques/${embarqueId}/movimientos`, body)
    expect(r1.status()).toBe(201)
    const r2 = await apiPost(page, `/api/embarques/${embarqueId}/movimientos`, body)
    expect(r2.ok()).toBe(true)
    const b2 = await r2.json()
    expect(b2.deduped).toBe(true)

    const list = await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)
    const listBody = await list.json()
    const matching = listBody.movimientos.filter((m: { offlineId: string | null }) => m.offlineId === offlineId)
    expect(matching.length).toBe(1)
  })

  test('rechaza custodias ajenas al catálogo canónico sin insertar movimientos', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { sinCarga: true })
    for (const custodia of ['OTRA_BODEGA', '', 'vehiculo', 'VEHICULO ', 45]) {
      const response = await apiPost(page, `/api/embarques/${embarqueId}/movimientos`, {
        tipo: 'CUSTODY_TRANSFER', producto: 'PACA_AGUA', cantidad: 3,
        origen: custodia, destino: 'VEHICULO',
      })
      expect(response.status(), `custodia inválida: ${String(custodia)}`).toBe(400)
    }

    const sinReferenciaValida = await apiPost(page, `/api/embarques/${embarqueId}/movimientos`, {
      tipo: 'DESCARTE', producto: 'PACA_AGUA', cantidad: 1, offlineId: '  ',
    })
    expect(sinReferenciaValida.status()).toBe(400)

    const lista = await (await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)).json()
    expect(lista.movimientos.filter((m: { tipo: string }) => m.tipo === 'CUSTODY_TRANSFER' || m.tipo === 'DESCARTE')).toHaveLength(0)
  })

  test('una referencia no puede identificarse con otro embarque ni con otra cantidad', async ({ page }) => {
    await loginAs(page, 'admin')
    // Solo se permite un embarque abierto por trabajador: usar dos repartidores.
    const ta = await createTrabajador(page)
    const tb = await createTrabajador(page)
    const a = await createEmbarque(page, ta.trabajador?.id || ta.data?.id)
    const b = await createEmbarque(page, tb.trabajador?.id || tb.data?.id)
    const aId = a.embarque?.id || a.data?.id
    const bId = b.embarque?.id || b.data?.id
    expect(aId).not.toBe(bId)
    const offlineId = `e2e-custodia-${Date.now()}`
    const body = { tipo: 'CUSTODY_TRANSFER', producto: 'PACA_AGUA', cantidad: 3,
      origen: 'ALMACEN', destino: 'VEHICULO', metadata: { motivo: 'auditoria', nivel: 2 },
      offlineId }

    expect((await apiPost(page, `/api/embarques/${aId}/movimientos`, body)).status()).toBe(201)
    const referenciaCruzada = await apiPost(page, `/api/embarques/${bId}/movimientos`, body)
    expect(referenciaCruzada.status()).toBe(409)
    const mensaje = JSON.stringify(await referenciaCruzada.json())
    expect(mensaje).toContain('REFERENCIA_MOVIMIENTO_DISTINTA')
    expect(mensaje).not.toContain(aId)

    const cantidadDistinta = await apiPost(page, `/api/embarques/${aId}/movimientos`, { ...body, cantidad: 4 })
    expect(cantidadDistinta.status()).toBe(409)

    const mismoMovimiento = await apiPost(page, `/api/embarques/${aId}/movimientos`, {
      ...body, metadata: { nivel: 2, motivo: 'auditoria' },
    })
    expect(mismoMovimiento.ok()).toBe(true)
    expect((await mismoMovimiento.json()).deduped).toBe(true)

    const rowsA = await (await apiGet(page, `/api/embarques/${aId}/movimientos`)).json()
    const rowsB = await (await apiGet(page, `/api/embarques/${bId}/movimientos`)).json()
    expect(rowsA.movimientos.filter((m: { offlineId: string | null }) => m.offlineId === offlineId)).toHaveLength(1)
    expect(rowsB.movimientos.filter((m: { offlineId: string | null }) => m.offlineId === offlineId)).toHaveLength(0)
  })

  test('dos solicitudes simultáneas con igual referencia insertan un único movimiento', async ({ page }) => {
    const { embarqueId } = await setup(page, 'admin', { sinCarga: true })
    const offlineId = `e2e-carrera-${Date.now()}`
    const body = { tipo: 'DESCARTE', producto: 'PACA_AGUA', cantidad: 2, offlineId }
    const [primero, segundo] = await Promise.all([
      apiPost(page, `/api/embarques/${embarqueId}/movimientos`, body),
      apiPost(page, `/api/embarques/${embarqueId}/movimientos`, body),
    ])
    expect([primero.status(), segundo.status()].sort()).toEqual([200, 201])

    const lista = await (await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)).json()
    expect(lista.movimientos.filter((m: { offlineId: string | null }) => m.offlineId === offlineId)).toHaveLength(1)
  })

  test('POST /botellones con el mismo offlineId dos veces no duplica', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const e = await createEmbarque(page, t.trabajador?.id || t.data?.id, [{ producto: 'PACA_AGUA', cargadas: 1 }, { producto: 'BOTELLON', cargadas: 2 }])
    const embarqueId = e.embarque?.id || e.data?.id
    const offlineId = `e2e-botellon-${Date.now()}`
    const { pedidoId } = await pedidoBotellonEnEmbarque(page, embarqueId, 2)
    const body = { accion: 'RECOGIDA', cantidad: 2, pedidoId, offlineId }

    const r1 = await apiPost(page, `/api/embarques/${embarqueId}/botellones`, body)
    expect(r1.status()).toBe(201)
    const r2 = await apiPost(page, `/api/embarques/${embarqueId}/botellones`, body)
    expect(r2.ok()).toBe(true)
    const b2 = await r2.json()
    expect(b2.deduped).toBe(true)

    const list = await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)
    const listBody = await list.json()
    const matching = listBody.movimientos.filter((m: { offlineId: string | null }) => m.offlineId === offlineId)
    expect(matching.length).toBe(1)
  })

  // ADR-SUSTITUCION-001 / contrato §9
  test('POST /sustituciones crea DOS movimientos físicos separados (RETORNO + ENTREGA)', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const e = await createEmbarque(page, t.trabajador?.id || t.data?.id)
    const embarqueId = e.embarque?.id || e.data?.id

    const res = await apiPost(page, `/api/embarques/${embarqueId}/sustituciones`, {
      producto: 'PACA_AGUA',
      cantidad: 1,
      motivo: 'Bolsa rota al descargar',
    })
    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.sustitucion.movimientoRecepcion.tipo).toBe('RETORNO')
    expect(body.sustitucion.movimientoRecepcion.destino).toBe('INSPECCION')
    expect(body.sustitucion.movimientoEntrega.tipo).toBe('ENTREGA')
    expect(body.sustitucion.movimientoEntrega.destino).toBe('CLIENTE')

    // El ledger físico tiene exactamente esos 2 movimientos (no uno ambiguo).
    const list = await apiGet(page, `/api/embarques/${embarqueId}/movimientos`)
    const movs = (await list.json()).movimientos as Array<{ tipo: string; producto: string }>
    expect(movs.filter((m) => m.producto === 'PACA_AGUA' && (m.tipo === 'RETORNO' || m.tipo === 'ENTREGA')).length).toBe(2)
  })

  test('POST /sustituciones con el mismo offlineId dos veces no duplica', async ({ page }) => {
    await loginAs(page, 'admin')
    const t = await createTrabajador(page)
    const e = await createEmbarque(page, t.trabajador?.id || t.data?.id)
    const embarqueId = e.embarque?.id || e.data?.id
    const offlineId = `e2e-sust-${Date.now()}`
    const body = { producto: 'PACA_HIELO', cantidad: 2, offlineId }

    const r1 = await apiPost(page, `/api/embarques/${embarqueId}/sustituciones`, body)
    expect(r1.status()).toBe(201)
    const r2 = await apiPost(page, `/api/embarques/${embarqueId}/sustituciones`, body)
    expect(r2.ok()).toBe(true)
    expect((await r2.json()).deduped).toBe(true)

    const list = await apiGet(page, `/api/embarques/${embarqueId}/sustituciones`)
    const sustituciones = (await list.json()).sustituciones as Array<{ offlineId: string | null }>
    expect(sustituciones.filter((s) => s.offlineId === offlineId).length).toBe(1)
  })
})

test.describe('Embarques — Tab Físico — Responsive / mobile', () => {
  test.use({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1',
  })

  test('el tab Físico no produce overflow horizontal y los botones cumplen tamaño mínimo táctil', async ({ page }) => {
    const { embarqueId } = await setup(page)
    await abrirTabFisico(page, embarqueId)
    await checkHorizontalOverflow(page)
    await checkTouchTargetsIn(page, 'tab-fisico-panel', 44)
  })
})
