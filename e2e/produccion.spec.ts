// @tests E2E Producción — Suite exhaustiva
import {test, expect, loginAs, goto, apiPost, apiGet, apiPut, createSellador, getSellador,  resetDatabase} from './fixtures'

/** #645: el asistente pide confirmar cuando hay diferencia de stock; si el diálogo aparece, lo confirma (si no, sigue). */
async function confirmarSiPregunta(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click({ timeout: 3000 }).catch(() => undefined)
}

test.describe('Producción — E2E Exhaustivo', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeAll(() => {
    resetDatabase()
  })


  // ─── Helpers ───────────────────────────────────────────────────────────────

  // ─── 1. #630 F4A: Producción con un solo conteo por producto ───────────────

  test('carga inicial: formulario compartido e historial', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/produccion')

    await expect(page.getByRole('heading', { name: 'Producción', exact: true })).toBeVisible()
    await expect(page.getByTestId('form-produccion-cierre')).toBeVisible()
    await expect(page.getByTestId('historial-produccion')).toBeVisible()
    // Un solo conteo por producto: no hay A/B ni asistente de pasos.
    await expect(page.getByTestId('conteo-agua-a')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Siguiente →' })).toHaveCount(0)
    await expect(page.locator('#pc-prod-agua')).toBeVisible()
    await expect(page.locator('#pc-prod-hielo')).toBeVisible()
  })

  test('guardar deshabilitado sin sellador y con motivo visible', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/produccion')
    await page.locator('#pc-prod-agua').fill('10')
    await expect(page.getByTestId('guardar-produccion')).toBeDisabled()
    await expect(page.getByTestId('produccion-motivo')).toContainText('sellador')
  })

  test('alta sin conteo final: queda «aún no se contó» (no 0) en el historial', async ({ page }) => {
    test.slow()
    await loginAs(page, 'admin')
    let sellador = await getSellador(page)
    if (!sellador) {
      await createSellador(page)
      const res = await apiGet(page, '/api/trabajadores?rol=SELLADOR&activo=true')
      sellador = (await res.json()).trabajadores?.[0]
    }
    if (!sellador) throw new Error('No hay sellador disponible para el escenario')

    await goto(page, '/produccion')
    await page.locator('#pc-sellador').selectOption(sellador.id)
    await page.getByTestId('pc-turno-NOCHE').click()
    await page.getByTestId('pc-alcance-NINGUNO').click()
    await page.locator('#pc-prod-agua').fill('40')
    await page.locator('#pc-prod-hielo').fill('20')
    await page.getByTestId('guardar-produccion').click()
    await confirmarSiPregunta(page)

    await expect(page.getByTestId('historial-produccion')).toContainText('aún no se contó', { timeout: 15000 })
  })

  test('conteo final con diferencia exige observación', async ({ page }) => {
    await loginAs(page, 'admin')
    const sellador = await getSellador(page)
    if (!sellador) throw new Error('No hay sellador disponible para el escenario')
    await goto(page, '/produccion')
    await page.locator('#pc-sellador').selectOption(sellador.id)
    await page.getByTestId('pc-turno-MANANA').click()
    await page.getByTestId('pc-alcance-TURNO').click()
    await page.locator('#pc-prod-agua').fill('30')
    await page.locator('#pc-fin-agua').fill('1')
    await page.locator('#pc-prod-hielo').fill('10')
    await page.locator('#pc-fin-hielo').fill('1')
    // El conteo físico se declara para los tres productos: vacío no es cero.
    // El criterio previo de justificar diferencias se mantiene.
    await expect(page.getByTestId('guardar-produccion')).toBeDisabled()
    await expect(page.getByTestId('produccion-motivo')).toContainText('Escribe el conteo de los tres productos')
    await page.locator('#pc-fin-botellones').fill('0')
    await expect(page.getByTestId('produccion-diferencia')).toBeVisible()
    await expect(page.getByTestId('guardar-produccion')).toBeDisabled()
    await page.locator('#pc-obs').fill('Diferencia explicada en la prueba E2E')
    await expect(page.getByTestId('guardar-produccion')).toBeEnabled()
  })

  // #1207 (decisión del PO 2026-12-12): la producción se registra y corrige en Producción; el cierre muestra solo totales.
  test('Cierre muestra la producción solo como totales, sin formulario', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/cierre')
    await expect(page.getByRole('heading', { name: 'Botellones', exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('form-produccion-cierre')).toHaveCount(0)
    await expect(page.getByTestId('producciones-del-dia')).toHaveCount(0)
  })

  test('GET /api/produccion/preview retorna estructura correcta', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiGet(page, '/api/produccion/preview')
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('stockIniAgua')
    expect(body).toHaveProperty('stockIniHielo')
    expect(body).toHaveProperty('ventasAgua')
    expect(body).toHaveProperty('ventasHielo')
    expect(body).toHaveProperty('repartidores')
    expect(body).toHaveProperty('embarquesAbiertos')
    expect(Array.isArray(body.repartidores)).toBe(true)
  })

  // ─── 10. Submit duplicado (409) ───────────────────────────────────────────

  test('segundo registro mismo turno retorna 409', async ({ page }) => {
    test.slow()
    await loginAs(page, 'admin')

    let sellador = await getSellador(page)
    if (!sellador) {
      await createSellador(page)
      const res2 = await apiGet(page, '/api/trabajadores?rol=SELLADOR&activo=true')
      sellador = (await res2.json()).trabajadores?.[0]
    }
    if (!sellador) throw new Error('No hay sellador disponible para el escenario')

    const registrar = async () => {
      await goto(page, '/produccion')
      await page.locator('#pc-sellador').selectOption(sellador.id)
      await page.getByTestId('pc-turno-TARDE').click()
      await page.getByTestId('pc-alcance-NINGUNO').click()
      await page.locator('#pc-prod-agua').fill('90')
      await page.locator('#pc-prod-hielo').fill('45')
      await page.getByTestId('guardar-produccion').click()
      await confirmarSiPregunta(page)
    }

    await registrar()
    await expect(page.getByTestId('historial-produccion')).toContainText('Agua 90', { timeout: 15000 })

    // Segundo registro MISMO sellador + MISMO turno → el servidor rechaza (409) y la pantalla lo dice.
    await registrar()
    await expect(page.getByText(/Ya existe producción|trabajador y turno/i).first()).toBeVisible({ timeout: 15000 })
  })

  // ─── 11. Validación de rol sellador (API) ─────────────────────────────────

  test('POST con trabajador no-sellador retorna 400', async ({ page }) => {
    await loginAs(page, 'admin')

    // Crear repartidor
    const repRes = await apiPost(page, '/api/trabajadores', {
      nombre: `Repartidor NoSell ${Date.now() % 10000}`,
      rol: 'REPARTIDOR',
      tipoPago: 'COMISION',
      usaMoto: true,
      comPacaAgua: 500,
      comPacaHielo: 300,
    })
    const repBody = await repRes.json()
    const repId = repBody.trabajador?.id

    if (!repId) test.skip(true, 'No repartidor created')

    const res = await apiPost(page, '/api/produccion', {
      turno: 'NOCHE',
      trabajadorId: repId,
      items: [
        {
          producto: 'PACA_AGUA',
          stockIni: 0,
          conteoA: 50,
          conteoB: 50,
          stockFinFisico: 50,
        },
        {
          producto: 'PACA_HIELO',
          stockIni: 0,
          conteoA: 25,
          conteoB: 25,
          stockFinFisico: 25,
        },
      ],
    })

    expect(res.status()).toBe(400)
    const errBody = await res.json()
    expect(errBody.error).toContain('SELLADOR')
  })

  // ─── 17. GET /api/produccion con filtro por fecha ─────────────────────────

  test('GET /api/produccion retorna registros del día', async ({ page }) => {
    await loginAs(page, 'admin')

    const today = new Date().toISOString().split('T')[0]
    const res = await apiGet(page, `/api/produccion?fecha=${today}`)
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('produccion')
    expect(Array.isArray(body.produccion)).toBe(true)
  })

  // ─── 18. FIX 1.5: obs obligatorio cuando hay diferencia (server-side) ──────

  test('FIX 1.5: POST con diferencia y obs vacío debe rechazarse con 400', async ({ page }) => {
    await loginAs(page, 'admin')

    // Crear sellador fresco y obtener SU id (no el primero de la lista)
    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    // conteos 100+100 → prod=200. Físico=0 vs esperado≈338 → diferencia != 0
    const res = await apiPost(page, '/api/produccion', {
      turno: 'MANANA',
      trabajadorId: selladorId,
      items: [
        {
          producto: 'PACA_AGUA',
          stockIni: 0,
          conteoA: 100,
          conteoB: 100,
          stockFinFisico: 0, // ← diferencia intencional vs esperado
        },
        {
          producto: 'PACA_HIELO',
          stockIni: 0,
          conteoA: 0,
          conteoB: 0,
          stockFinFisico: 0,
        },
      ],
      // obs intencionalmente ausente
    })

    expect(res.status()).toBe(400)
    const errBody = await res.json()
    // apiError retorna {success: false, error: {message: '...'}}
    const message = errBody?.error?.message || errBody?.message || JSON.stringify(errBody)
    expect(message).toMatch(/diferencia|observaciones/i)
  })

  test('FIX 1.5: POST con diferencia y obs presente debe aceptarse', async ({ page }) => {
    await loginAs(page, 'admin')

    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    const res = await apiPost(page, '/api/produccion', {
      turno: 'TARDE',
      trabajadorId: selladorId,
      items: [
        {
          producto: 'PACA_AGUA',
          stockIni: 0,
          conteoA: 100,
          conteoB: 100,
          stockFinFisico: 0,
        },
        {
          producto: 'PACA_HIELO',
          stockIni: 0,
          conteoA: 0,
          conteoB: 0,
          stockFinFisico: 0,
        },
      ],
      obs: 'Se consumieron 200 pacas como gasto interno de la planta',
    })

    expect([200, 201]).toContain(res.status())
  })

  // ─── 19. FIX 1.1: race condition — concurrent POSTs ──────────────────────

  test('FIX 1.1: dos POSTs concurrentes mismo sellador+turno → solo uno gana', async ({ page }) => {
    await loginAs(page, 'admin')

    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    const payload = {
      turno: 'NOCHE',
      trabajadorId: selladorId,
      // FIX 1.5: obs requerida cuando hay diferencia de stock.
      // En e2e suite, ya hay pedidos ENTREGADOS de tests anteriores,
      // por lo que ventas > 0 y diferencia != 0.
      obs: 'FIX 1.1 race test - diferencia explicada por consumos de tests previos',
      items: [
        {
          producto: 'PACA_AGUA',
          stockIni: 0,
          conteoA: 60,
          conteoB: 60,
          stockFinFisico: 60,
        },
        {
          producto: 'PACA_HIELO',
          stockIni: 0,
          conteoA: 30,
          conteoB: 30,
          stockFinFisico: 30,
        },
      ],
    }

    // Disparar 5 requests en paralelo
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => apiPost(page, '/api/produccion', payload)),
    )

    const statuses = await Promise.all(responses.map((r) => r.status()))
    const successCount = statuses.filter((s) => s === 201).length
    const conflictCount = statuses.filter((s) => s === 409).length

    // Solo 1 debe ganar, los demás deben ser 409
    expect(successCount).toBe(1)
    expect(conflictCount).toBe(4)
    // Ningún 500
    expect(statuses.filter((s) => s >= 500)).toHaveLength(0)
  })

  // ─── 20. FIX 1.6: fecha truncada a medianoche Bogotá ──────────────────────

  test('FIX 1.6: registro creado tiene fecha en 00:00:00 (medianoche Bogotá)', async ({ page }) => {
    await loginAs(page, 'admin')

    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    const today = new Date().toISOString().split('T')[0]
    const res = await apiPost(page, '/api/produccion', {
      turno: 'NOCHE',
      trabajadorId: selladorId,
      // FIX 1.5: obs requerida si hay diferencia
      obs: 'FIX 1.6 fecha midnight test',
      items: [
        {
          producto: 'PACA_AGUA',
          stockIni: 0,
          conteoA: 40,
          conteoB: 40,
          stockFinFisico: 40,
        },
        {
          producto: 'PACA_HIELO',
          stockIni: 0,
          conteoA: 20,
          conteoB: 20,
          stockFinFisico: 20,
        },
      ],
    })

    expect([200, 201]).toContain(res.status())

    const verifyRes = await apiGet(page, `/api/produccion?fecha=${today}`)
    const verifyBody = await verifyRes.json()
    const nuevo = ((verifyBody.produccion as Array<{ trabajadorId: string; turno: string; fecha: string }> | undefined) || []).find(
      (p) => p.trabajadorId === selladorId && p.turno === 'NOCHE',
    )
    if (nuevo) {
      // La fecha debe ser YYYY-MM-DDT05:00:00.000Z (= 00:00 Bogotá -05:00)
      expect(nuevo.fecha).toMatch(/T05:00:00\.000Z$/)
    }
  })

  // ─── 21. PUT /api/produccion/[id] (Bloque 4) ────────────────────────────────

  test('PUT corregir conteos del mismo día → 200, valores actualizados', async ({ page }) => {
    await loginAs(page, 'admin')

    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    // Crear Produccion
    const createRes = await apiPost(page, '/api/produccion', {
      turno: 'TARDE',
      trabajadorId: selladorId,
      obs: 'Creación original para test PUT',
      items: [
        { producto: 'PACA_AGUA', stockIni: 0, conteoA: 50, conteoB: 50, stockFinFisico: 50 },
        { producto: 'PACA_HIELO', stockIni: 0, conteoA: 25, conteoB: 25, stockFinFisico: 25 },
      ],
    })
    expect([200, 201]).toContain(createRes.status())
    const createBody = await createRes.json()
    const produccionId = createBody.produccion?.id
    expect(produccionId).toBeDefined()

    // Corregir conteos via PUT
    const putRes = await apiPut(page, `/api/produccion/${produccionId}`, {
      items: [
        { producto: 'PACA_AGUA', conteoA: 60, conteoB: 60 }, // prod cambia 50→60
        { producto: 'PACA_HIELO', conteoA: 30, conteoB: 30 }, // prod cambia 25→30
      ],
    })
    expect(putRes.status()).toBe(200)
    const putBody = await putRes.json()
    expect(putBody.produccion).toBeDefined()
    const items = putBody.produccion.items as Array<{ producto: string; producido: number }>
    const aguaItem = items.find((i) => i.producto === 'PACA_AGUA')
    expect(aguaItem!.producido).toBe(60) // (60+60)/2
    const hieloItem = items.find((i) => i.producto === 'PACA_HIELO')
    expect(hieloItem!.producido).toBe(30)
  })

  test('PUT con diferencia y obs vacío → 400 (FIX 1.5)', async ({ page }) => {
    await loginAs(page, 'admin')

    const sellador = await createSellador(page)
    const selladorId = sellador?.trabajador?.id || sellador?.id
    if (!selladorId) test.skip(true, 'No se pudo crear sellador')

    // Crear Produccion con obs
    const createRes = await apiPost(page, '/api/produccion', {
      turno: 'MANANA',
      trabajadorId: selladorId,
      obs: 'Creación con obs',
      items: [
        { producto: 'PACA_AGUA', stockIni: 0, conteoA: 50, conteoB: 50, stockFinFisico: 50 },
        { producto: 'PACA_HIELO', stockIni: 0, conteoA: 25, conteoB: 25, stockFinFisico: 25 },
      ],
    })
    const createBody = await createRes.json()
    const produccionId = createBody.produccion?.id

    // PUT con diferencia intencional (stockFinFisico distinto) y obs='' → debe fallar
    const putRes = await apiPut(page, `/api/produccion/${produccionId}`, {
      items: [
        { producto: 'PACA_AGUA', stockFinFisico: 0 }, // diff != 0
        { producto: 'PACA_HIELO' },
      ],
      obs: '', // borrando obs → falla FIX 1.5
    })
    expect(putRes.status()).toBe(400)
    const errBody = await putRes.json()
    const message = errBody?.error?.message || errBody?.message || JSON.stringify(errBody)
    expect(message).toMatch(/diferencia|observaciones/i)
  })

  test('PUT en id inexistente → 404', async ({ page }) => {
    await loginAs(page, 'admin')
    const putRes = await apiPut(page, '/api/produccion/id_que_no_existe_999', {
      obs: 'cualquier cosa',
    })
    expect(putRes.status()).toBe(404)
  })

  test('PUT sin items ni obs → 400 (Zod refine)', async ({ page }) => {
    await loginAs(page, 'admin')
    const putRes = await apiPut(page, '/api/produccion/cualquierid', {})
    expect(putRes.status()).toBe(400)
  })

  test('PUT con items pero producto inválido → 400 (Zod strict)', async ({ page }) => {
    await loginAs(page, 'admin')
    const putRes = await apiPut(page, '/api/produccion/cualquierid', {
      items: [
        { producto: 'BOTELLON', conteoA: 5 }, // producto no permitido
        { producto: 'PACA_HIELO' },
      ],
    })
    expect(putRes.status()).toBe(400)
  })
})
