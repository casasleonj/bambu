// #1362 / decisión PO 28-dic: varios ABIERTO, solo uno EN_RUTA.
// Flujo real del wizard y del botón de despacho, sin mocks de red/estado.
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import type { Page, Request, Response } from '@playwright/test'
import { test, expect, BASE, createTrabajador, login, goto, usarStockSintetico } from './fixtures'
import { abrirWizard, crearPedido, irAPasoConfirmar, habilitarCrear } from './embarque-wizard'

const db = new PrismaClient()
test.use({ trace: 'retain-on-failure', screenshot: 'only-on-failure' })

async function preparar(page: Page, trabajadorId: string, pedido: { id: string; numero: number }, producto = 'PACA_AGUA', unidades = 5, hora?: string) {
  await abrirWizard(page)
  await page.getByTestId(`pedido-check-${pedido.numero}`).check()
  await expect(page.getByTestId('pedidos-resumen')).toContainText('1 pedido · ' + unidades + ' unidad')
  await irAPasoConfirmar(page)
  const selector = page.getByTestId('confirmar-repartidor')
  // Esta opción debe existir y ser seleccionable incluso con otra misión en ruta.
  await expect(selector.locator(`option[value="${trabajadorId}"]`)).toHaveCount(1)
  await selector.selectOption(trabajadorId)
  await expect(selector).toHaveValue(trabajadorId)
  await expect(page.getByTestId('carga-' + producto)).toHaveValue(String(unidades))
  if (hora) {
    await page.getByTestId('confirmar-hora').fill(hora)
    await expect(page.getByTestId('confirmar-hora')).toHaveValue(hora)
  }
  await habilitarCrear(page)
  await page.getByTestId('wizard-crear').click()
  await expect(page.getByTestId('wizard-resultado')).toContainText('Embarque creado con 1 pedido(s)', { timeout: 15000 })
  await page.getByTestId('wizard-ir-detalle').click()
  // Primer detalle en entorno local puede compilar durante más de 15 s (R4: 19 s).
  await page.waitForURL(/\/embarques\/[^/?#]+$/, { timeout: 60000, waitUntil: 'domcontentloaded' })
  const id = new URL(page.url()).pathname.split('/').pop()!
  const fila = await db.embarque.findUniqueOrThrow({
    where: { id }, select: { id: true, numero: true, numeroViajeDia: true, trabajadorId: true, estado: true, horaSalida: true, pedidos: { select: { id: true } } },
  })
  expect(fila).toMatchObject({ id, trabajadorId, estado: 'ABIERTO', numeroViajeDia: null, pedidos: [{ id: pedido.id }] })
  return fila
}

async function despachar(page: Page, id: string) {
  await goto(page, '/embarques/' + id)
  const enviar = page.getByTestId('enviar-embarque-button')
  const dialogo = page.getByRole('dialog', { name: 'Enviar embarque en ruta' })
  // Esperar hidratación real sin sleeps o doble confirmación.
  await expect(async () => {
    if (!(await dialogo.isVisible())) await enviar.click()
    await expect(dialogo).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15000 })
  const respuesta = page.waitForResponse(r => r.url() === BASE + '/api/embarques/' + id + '/enviar' && r.request().method() === 'POST')
  await dialogo.getByRole('button', { name: 'Enviar en Ruta', exact: true }).click()
  return respuesta
}

test.describe('Preparaciones paralelas y Mi Ruta #1362', () => {
  usarStockSintetico()
  test.afterAll(async () => { await db.$disconnect() })

  test('oficina prepara tres viajes del mismo repartidor; móvil conserva únicamente el que salió a ruta', async ({ page }, testInfo) => {
    test.setTimeout(180000)
    const trabajador = (await createTrabajador(page, { nombre: 'QA preparaciones ' + randomUUID(), rol: 'REPARTIDOR', usaMoto: true })).trabajador
    expect(trabajador?.id).toBeTruthy()
    const seed = await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })
    const username = 'qa-prepara-' + randomUUID()
    const usuario = await db.user.create({ data: { username, password: seed.password, nombre: 'QA Preparaciones', rol: 'REPARTIDOR' } })
    await db.trabajador.update({ where: { id: trabajador.id }, data: { userId: usuario.id } })

    const pA = await crearPedido(page)
    const pB = await crearPedido(page, { recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const pC = await crearPedido(page)
    expect([pA.id, pB.id, pC.id].every(Boolean)).toBe(true)

    // Dos preparaciones separadas por UI; la segunda no pisa la primera.
    const a = await preparar(page, trabajador.id, pA, 'PACA_AGUA', 5, '08:30')
    const b = await preparar(page, trabajador.id, pB, 'BOTELLON', 1, '07:00')
    expect(a.id).not.toBe(b.id)
    expect(b.numero).toBeGreaterThan(a.numero)
    expect(b.horaSalida).not.toBeNull()
    expect(a.horaSalida).not.toBeNull()
    expect(b.horaSalida!.getTime()).toBeLessThan(a.horaSalida!.getTime())
    const ctx = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
    const driver = await ctx.newPage()
    try {
      // Diagnóstico de transporte real: no intercepta ni altera la red.
      const lecturas: { respuesta: Response; desde: number }[] = []
      const inicios = new Map<Request, number>()
      const errores: string[] = []
      const eventos: string[] = []
      const esMiRuta = (r: Request) => {
        const u = new URL(r.url())
        return u.pathname === '/api/embarques' && u.searchParams.get('miRuta') === 'true' && r.method() === 'GET'
      }
      driver.on('request', r => {
        if (esMiRuta(r)) { inicios.set(r, Date.now()); eventos.push('GET ' + r.url()) }
      })
      driver.on('response', r => {
        if (esMiRuta(r.request())) {
          lecturas.push({ respuesta: r, desde: inicios.get(r.request()) ?? Date.now() })
          eventos.push('HTTP ' + r.status() + ' ' + r.url())
        }
      })
      driver.on('requestfailed', r => {
        if (esMiRuta(r) || r.url().includes('/_next/')) errores.push('requestfailed ' + r.url() + ': ' + r.failure()?.errorText)
      })
      driver.on('pageerror', e => errores.push('pageerror: ' + e.message))
      driver.on('console', e => { if (e.type() === 'error') errores.push('console: ' + e.text()) })
      const estadoDriver = () => driver.evaluate(() => ({ visibility: document.visibilityState, hidden: document.hidden, online: navigator.onLine, focused: document.hasFocus(), url: location.href }))
      await login(driver, username, 'rep123')
      await goto(driver, '/repartidor')
      // Antes de salir, B es la próxima hora programada pese a ser de ID mayor.
      // No ofrece operaciones físicas ni cobros; B sí tiene un botellón por recoger.
      const estadoVisible = driver.locator('[data-testid="estado-viaje-activo"]:visible')
      await expect(estadoVisible).toHaveCount(1)
      await expect(driver.locator('main').getByTestId('estado-viaje-activo')).toHaveText('ABIERTO')
      await expect(driver.getByText('ID #' + b.numero, { exact: true })).toBeVisible()
      await expect(driver.getByText('#' + pB.numero, { exact: true })).toBeVisible()
      await expect(driver.getByText('Botellón por recoger', { exact: true })).toBeVisible()
      await expect(driver.getByTestId('btn-venta-libre')).toBeDisabled()
      await expect(driver.getByTestId('btn-recoger-' + pB.id)).toHaveCount(0)
      await expect(driver.getByTestId('btn-entregar-' + pB.id)).toHaveCount(0)

      await page.bringToFront()
      const salida = await despachar(page, a.id)
      expect(salida.status(), await salida.text()).toBe(200)
      await expect(page.getByTestId('cerrar-embarque-button')).toBeVisible({ timeout: 15000 })
      expect(await db.embarque.findUniqueOrThrow({ where: { id: a.id }, select: { estado: true, numeroViajeDia: true } })).toEqual({ estado: 'EN_RUTA', numeroViajeDia: 1 })

      // SSR de la sesión del conductor después del despacho, antes de crear C.
      await driver.bringToFront()
      await goto(driver, '/repartidor')
      const verificarRuta = async (...ajenos: number[]) => {
        await expect(estadoVisible).toHaveCount(1)
        await expect(driver.locator('main').getByTestId('estado-viaje-activo')).toHaveText('EN RUTA')
        await expect(driver.getByText('Embarque 1', { exact: true })).toBeVisible()
        await expect(driver.getByText('ID #' + a.numero, { exact: true })).toBeVisible()
        await expect(driver.getByText('#' + pA.numero, { exact: true })).toBeVisible()
        await expect(driver.getByTestId('btn-venta-libre')).toBeEnabled()
        await expect(driver.getByTestId('btn-entregar-' + pA.id)).toBeVisible()
        await expect(driver.getByTestId('btn-recoger-' + pB.id)).toHaveCount(0)
        await expect(driver.getByTestId('btn-entregar-' + pB.id)).toHaveCount(0)
        await expect(driver.getByTestId('btn-entregar-' + pC.id)).toHaveCount(0)
        for (const n of ajenos) await expect(driver.getByText('#' + n, { exact: true })).toHaveCount(0)
      }
      // SSR no puede confundir el ABIERTO de mayor folio con la misión real.
      await verificarRuta(pB.numero, pC.numero)
      console.log('[ruta-qa] tras SSR', await estadoDriver())

      // Con un viaje en ruta y otro preparado, el selector aún permite crear C.
      await page.bringToFront()
      console.log('[ruta-qa] mientras oficina crea C', await estadoDriver())
      let commitC = 0
      const marcarCommit = (r: Response) => {
        const url = new URL(r.url())
        if (r.request().method() === 'PUT' && /^\/api\/embarques\/[^/]+$/.test(url.pathname) && r.ok()) commitC = Date.now()
      }
      page.on('response', marcarCommit)
      const c = await preparar(page, trabajador.id, pC)
      page.off('response', marcarCommit)
      expect(c.numero).toBeGreaterThan(b.numero)
      expect(commitC, 'PUT de asignación de C confirmado por el servidor').toBeGreaterThan(0)

      // Lectura iniciada DESPUÉS de que el servidor confirmó la preparación C.
      // Se registran desde antes de crearla para no perder un evento SSE temprano.
      // Volver al tab, nunca recargar ni provocar un fetch artificial.
      await driver.bringToFront()
      console.log('[ruta-qa] después de bringToFront', await estadoDriver())
      try {
        await expect.poll(() => lecturas.some(l => l.desde >= commitC), { timeout: 45000, message: 'lectura automática Mi Ruta posterior a C' }).toBe(true)
      } catch (error) {
        console.log('[ruta-qa] estado al vencer', await estadoDriver(), { eventos, errores })
        throw error
      }
      const lectura = lecturas.find(l => l.desde >= commitC)!.respuesta
      console.log('[ruta-qa] lectura automática', await estadoDriver(), { eventos, errores })
      expect(lectura.status()).toBe(200)
      expect((await lectura.json()).embarque.id).toBe(a.id)
      await verificarRuta(pB.numero, pC.numero)

      // El proxy + handler de la misma sesión del conductor también debe
      // rechazar requests directos con IDs propios de B/C. Un 403 de CSRF
      // sería falso positivo: exigir el código de negocio y HTTP exactos.
      const embarques = [a.id, b.id, c.id]
      const pedidos = [pA.id, pB.id, pC.id]
      const snapshot = () => Promise.all([
        db.pedido.findMany({ where: { OR: [{ id: { in: pedidos } }, { embarqueId: { in: embarques } }] },
          select: { id: true, estadoEntrega: true, totalPagado: true, embarqueId: true }, orderBy: { id: 'asc' } }),
        db.pago.count({ where: { OR: [{ pedidoId: { in: pedidos } }, { embarqueId: { in: embarques } }] } }),
        db.embarqueMovimiento.count({ where: { embarqueId: { in: embarques } } }),
        db.entregaExigible.count({ where: { pedidoId: { in: pedidos } } }),
      ])
      const antes = await snapshot()
      const postRechazado = async (path: string, data: object, status: number) => {
        const r = await driver.request.post(BASE + path, { data, headers: { Origin: new URL(BASE).origin, 'X-Bambu-Owner-Id': usuario.id } })
        const body = await r.json()
        expect(r.status(), JSON.stringify(body)).toBe(status)
        expect(body.error?.code).toBe('EMBARQUE_AUN_NO_DESPACHADO')
      }
      const venta = { clienteId: 'CONSUMIDOR_FINAL', embarqueId: c.id, offlineId: randomUUID(),
        items: [{ producto: 'PACA_AGUA', cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: 2800 }],
        fotoEntrega: 'qa-only', gpsLat: 10.04, gpsLng: -73.23 }
      await postRechazado('/api/pedidos/venta-libre', venta, 400)
      await postRechazado('/api/pedidos/venta-libre', venta, 400)
      await postRechazado('/api/embarques/' + b.id + '/botellones',
        { accion: 'RECOGIDA', pedidoId: pB.id, cantidad: 1, offlineId: randomUUID() }, 409)
      // Omitir el contexto físico de un cliente legacy no elude el guard.
      await postRechazado('/api/pedidos/' + pC.id + '/entrega', {
        embarqueId: c.id, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }],
        pagos: [], offlineId: randomUUID(), fotoEntrega: 'qa-only', gpsLat: 10.04, gpsLng: -73.23,
      }, 409)
      // Una ruta válida tampoco puede atribuir dinero a la preparación B.
      await postRechazado('/api/pedidos/' + pA.id + '/entrega', {
        embarqueId: b.id, embarqueEntregaId: a.id, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 1 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 2800 }], offlineId: randomUUID(),
        fotoEntrega: 'qa-only', gpsLat: 10.04, gpsLng: -73.23,
      }, 409)
      expect(await snapshot()).toEqual(antes)

      // UI real de despacho de B: no se permite segunda salida.
      await page.bringToFront()
      const segundo = await despachar(page, b.id)
      expect(segundo.status(), await segundo.text()).toBe(400)
      await expect(page.getByText(/ya tiene el embarque ID #.* en ruta/i)).toBeVisible()
      await expect(page.getByTestId('enviar-embarque-button')).toBeVisible()
      const filas = await db.embarque.findMany({ where: { trabajadorId: trabajador.id }, select: { id: true, estado: true, numeroViajeDia: true } })
      expect(filas).toHaveLength(3)
      expect(filas.filter(e => e.estado === 'EN_RUTA')).toEqual([{ id: a.id, estado: 'EN_RUTA', numeroViajeDia: 1 }])
      expect(filas.filter(e => e.estado === 'ABIERTO')).toEqual(expect.arrayContaining([
        { id: b.id, estado: 'ABIERTO', numeroViajeDia: null }, { id: c.id, estado: 'ABIERTO', numeroViajeDia: null },
      ]))
      await verificarRuta(pB.numero, pC.numero)
    } catch (error) {
      // El contexto móvil se cierra antes del hook de captura automático.
      // Conservar su vista de fallo explícitamente para verificar hidratación.
      const captura = testInfo.outputPath('driver-estado-fallo.png')
      await driver.screenshot({ path: captura }).then(() => testInfo.attach('driver-estado-fallo', { path: captura, contentType: 'image/png' })).catch(() => {})
      throw error
    } finally {
      await ctx.close()
    }
  })

  test('oficina en móvil prepara otro embarque sin sustituir el primero', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const trabajador = (await createTrabajador(page, { nombre: 'QA móvil preparaciones ' + randomUUID(), rol: 'REPARTIDOR', usaMoto: true })).trabajador
    expect(trabajador?.id).toBeTruthy()
    const primero = await crearPedido(page)
    const segundo = await crearPedido(page)
    const a = await preparar(page, trabajador.id, primero)
    const b = await preparar(page, trabajador.id, segundo)
    expect(a.id).not.toBe(b.id)
    const filas = await db.embarque.findMany({ where: { trabajadorId: trabajador.id }, select: { id: true, estado: true, numeroViajeDia: true } })
    expect(filas).toHaveLength(2)
    expect(filas).toEqual(expect.arrayContaining([
      { id: a.id, estado: 'ABIERTO', numeroViajeDia: null },
      { id: b.id, estado: 'ABIERTO', numeroViajeDia: null },
    ]))
  })
})
