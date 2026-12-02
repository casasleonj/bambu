// @tests api/cliente, api/precio, api/producto
import {test, expect, BASE, loginAs, goto, apiPost, apiGet,  resetDatabase} from './fixtures'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

// #1119: producto dedicado para el test de alta de tramo. Los productos del
// seed ya traen un rango abierto (PACA_AGUA: 10 -> sin techo) y cualquier
// cantMin >= 10 cae DENTRO de él, así que el endpoint responde 409 con razón:
// el rango se solapa. No era `Date.now()` como se diagnosticó al principio, era
// que el test elegía un producto sin hueco libre. Con un producto recién creado
// no hay ningún tramo previo y el alta es determinista.
const CODIGO_PRODUCTO_AISLADO = 'E2E_ALTA_TRAMO'

test.describe('Productos', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeAll(async () => {
    resetDatabase()
    await prisma.producto.upsert({
      where: { codigo: CODIGO_PRODUCTO_AISLADO },
      update: {},
      create: {
        codigo: CODIGO_PRODUCTO_AISLADO,
        nombre: 'Producto aislado E2E (#1119)',
        unidad: 'UNIDAD',
      },
    })
  })

  test.afterAll(async () => {
    await prisma.$disconnect()
  })


  // ─── 1. Page loads ──────────────────────────────────────────────────────────

  test('page loads', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/productos')
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 10000 })
    await expect(page.locator('table').first()).toBeVisible({ timeout: 5000 })
    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toMatch(/Bolsa|Botellón|Paca|Hielo|Agua/i)
  })

  // ─── 2. Editar precio inline ────────────────────────────────────────────────

  test('editar precio inline', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/productos')

    // Use the correct selector: price display button with title="Clic para editar"
    const priceDisplay = page.locator('[title="Clic para editar"]').first()
    if (await priceDisplay.count() === 0) {
      test.skip()
      return
    }
    await priceDisplay.click()
    await page.waitForTimeout(300)

    // FIX 3: input[type="number"].first() matcheaba el input de "Sobrecosto
    // domicilio" o "Precio base" (productos-client/index.tsx:482-509) --
    // ambos son type="number" y se renderizan ANTES que el input de edición
    // del precio del rango en el DOM de la misma card. El test llenaba "999"
    // en el campo equivocado; el precio del rango quedaba sin tocar y se
    // reguardaba con su valor original. Fix: usar el data-testid específico
    // (mismo patrón que ya funciona en productos-comprehensive.spec.ts).
    const priceInput = page.locator('[data-testid^="price-input-"]').first()
    await expect(priceInput).toBeVisible({ timeout: 3000 })

    await priceInput.fill('')
    await priceInput.fill('999')
    await page.waitForTimeout(300)

    const okBtn = page.locator('[data-testid^="price-save-"]').first()
    if (await okBtn.count() > 0) {
      await okBtn.click()
    } else {
      await priceInput.press('Enter')
    }

    // FIX: savePrice() (productos-client/index.tsx) siempre corre GET
    // /api/precios/impacto antes de guardar -- si el cambio tiene impacto
    // (precio difiere mucho del precio base, hay clientes con precios
    // especiales o pedidos pendientes con el producto), muestra un modal
    // "Impacto de cambio de precio" que exige click en "Confirmar cambio"
    // para completar el guardado real. El click en OK/Enter de arriba solo
    // abre ese modal cuando hay impacto -- no persiste el precio por sí solo.
    // FIX 2: Locator.isVisible({timeout}) NO espera -- la opción está
    // deprecada y documentada como ignorada (node_modules/playwright-core/
    // types/types.d.ts: "does not wait for the element to become visible
    // and returns immediately"). Con eso, el chequeo corría antes de que
    // React renderizara el modal y siempre daba false. waitFor() sí hace
    // polling real.
    const confirmarBtn = page.getByRole('button', { name: 'Confirmar cambio' })
    try {
      await confirmarBtn.waitFor({ state: 'visible', timeout: 2000 })
      await confirmarBtn.click()
    } catch {
      // No hubo impacto significativo -- el precio ya se guardó directo.
    }
    await page.waitForTimeout(1500)

    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toContain('999')
  })

  // ─── 3. Agregar rango de volumen ────────────────────────────────────────────

  test('agregar rango de volumen', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/productos')

    // FIX: los selectores anteriores (button:has-text, input[placeholder=...],
    // button[type="submit"]) no matcheaban el componente real
    // (productos-client/index.tsx:461-462, 708-733). El modal usa
    // data-testid en vez de placeholders ("Desde"/"Hasta"/"Precio" no
    // existen en el DOM), y el botón "Guardar" es un <Button> sin
    // type="submit" explícito fuera de un <form> -- el atributo type no
    // está presente en el HTML renderizado, por lo que
    // button[type="submit"] matcheaba 0 elementos y el test colgaba hasta
    // el timeout de 30s esperando a que apareciera. Además, el fallback de
    // input[type="number"] buscaba en TODA la página, no solo en el modal,
    // pudiendo llenar "Sobrecosto domicilio"/"Precio base" de una card en
    // vez de los campos del modal.
    const addBtn = page.locator('[data-testid^="add-range-btn-"]').first()
    if (await addBtn.count() === 0) {
      test.skip()
      return
    }
    await addBtn.click()

    const minInput = page.locator('[data-testid="modal-cant-min"]')
    await expect(minInput).toBeVisible({ timeout: 3000 })
    await minInput.fill('9999')
    await page.locator('[data-testid="modal-cant-max"]').fill('99999')
    await page.locator('[data-testid="modal-precio"]').fill('5000')

    await page.locator('[data-testid="modal-save"]').click()
    await page.waitForTimeout(1500)

    await expect(page.locator('h1').first()).toBeVisible({ timeout: 5000 })
  })

  // ─── 4. Desactivar rango ──────────────────────────────────────────────────────

  test('desactivar rango', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/productos')

    const deleteBtn = page.locator('button:has-text("Desactivar")').first()
    if (await deleteBtn.count() === 0) {
      test.skip()
      return
    }

    const beforeCount = await page.locator('table tbody tr').count()
    await deleteBtn.click()
    await page.waitForTimeout(500)

    const confirmBtn = page.locator('button:has-text("Confirmar"), button:has-text("Sí")').first()
    if (await confirmBtn.count() > 0) {
      await confirmBtn.click()
      await page.waitForTimeout(1500)
    }

    await goto(page, '/productos')
    const afterCount = await page.locator('table tbody tr').count()
    expect(afterCount).toBeLessThanOrEqual(beforeCount)
  })

  // ─── 5. API tabla precios ───────────────────────────────────────────────────

  test('API tabla precios', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiGet(page, '/api/precios/tabla')
    expect(res.status()).toBe(200)
    const body = await res.json()
    // FIX: este test nunca se había ejecutado en CI real -- vive en el mismo
    // describe.configure({mode:'serial'}) que "editar precio inline", que
    // fallaba en cada run previo (Playwright auto-skipea el resto del bloque
    // serial tras el primer fallo). Al arreglarse ese test se expuso este:
    // getPriceTable() (src/lib/pricing.ts:325) devuelve
    // Record<ProductCode, Array<...>> -- un objeto keyed por código de
    // producto ({PACA_AGUA: [...], ...}), no un array. Array.isArray(body.tabla)
    // siempre daba false.
    expect(body).toHaveProperty('tabla')
    expect(typeof body.tabla).toBe('object')
    expect(Array.isArray(body.tabla)).toBe(false)
    expect(Object.keys(body.tabla).length).toBeGreaterThan(0)
  })

  // ─── 6. API resolver precios ────────────────────────────────────────────────

  test('API resolver precios', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiPost(page, '/api/precios/resolver', {
      codigo: 'PACA_AGUA',
      cantidad: 1,
      canal: 'PUNTO',
    })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('precio')
    expect(typeof Number(body.precio)).toBe('number')
    expect(Number(body.precio)).toBeGreaterThan(0)
  })

  test('API resolver precios batch', async ({ page }) => {
    await loginAs(page, 'admin')
    const res = await apiPost(page, '/api/precios/resolver', {
      items: [
        { codigo: 'PACA_AGUA', cantidad: 1 },
        { codigo: 'PACA_HIELO', cantidad: 2 },
      ],
      canal: 'DOMICILIO',
    })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('precios')
    expect(body.precios).toHaveProperty('PACA_AGUA')
    expect(body.precios).toHaveProperty('PACA_HIELO')
  })

  // ─── 7. API actualizar precio ───────────────────────────────────────────────

  test('API actualizar precio', async ({ page }) => {
    await loginAs(page, 'admin')

    const prodRes = await apiGet(page, '/api/productos')
    const prodBody = await prodRes.json()
    const producto = (prodBody.productos as Array<{ precios?: Array<{ id: string }> }> | undefined)?.find((p) => (p.precios?.length ?? 0) > 0)
    if (!producto) {
      test.skip()
      return
    }
    const precioVolumenId = producto.precios![0].id

    const res = await apiPost(page, '/api/precios', {
      precioVolumenId,
      precio: 9500,
    })
    expect(res.status()).toBe(200)
  })

  // ─── 8. API crear precio ────────────────────────────────────────────────────

  test('API crear precio', async ({ page }) => {
    await loginAs(page, 'admin')

    // #1119: se usa el producto aislado, no `productos[0]` del seed. Los del
    // seed ya tienen un rango abierto, así que cualquier alta cae dentro y el
    // 409 era correcto.
    const aislado = await prisma.producto.findUnique({
      where: { codigo: CODIGO_PRODUCTO_AISLADO },
      select: { id: true },
    })
    expect(aislado, 'el producto aislado debe existir (lo crea el beforeAll)').not.toBeNull()

    const cantMin = Date.now() % 10000 + 5000
    const res = await apiPost(page, '/api/precios', {
      productoId: aislado!.id,
      cantMin,
      cantMax: cantMin + 100,
      precio: 5000,
    })
    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.tier).toHaveProperty('id')
  })

  // ─── 9. Sobrecosto domicilio ────────────────────────────────────────────────

  test('sobrecosto domicilio', async ({ page }) => {
    await loginAs(page, 'admin')

    const prodRes = await apiGet(page, '/api/productos')
    const prodBody = await prodRes.json()
    const producto = prodBody.productos?.[0]
    if (!producto) {
      test.skip()
      return
    }

    const originalAplica = producto.aplicaDomicilio
    const originalSobrecosto = Number(producto.sobreCostoDomicilio || 0)

    const toggleRes = await page.request.put(`${BASE}/api/productos`, {
      data: {
        productoId: producto.id,
        aplicaDomicilio: !originalAplica,
        sobreCostoDomicilio: originalSobrecosto > 0 ? originalSobrecosto : 2500,
      },
    })
    expect(toggleRes.status()).toBe(200)

    const toggleBack = await page.request.put(`${BASE}/api/productos`, {
      data: {
        productoId: producto.id,
        aplicaDomicilio: originalAplica,
        sobreCostoDomicilio: originalSobrecosto,
      },
    })
    expect(toggleBack.status()).toBe(200)
  })

  // ─── 10. Precios especiales por cliente ─────────────────────────────────────

  test('precios especiales por cliente', async ({ page }) => {
    await loginAs(page, 'admin')

    const clientesRes = await apiGet(page, '/api/clientes')
    const clientesBody = await clientesRes.json()
    const cliente = clientesBody.clientes?.[0]
    if (!cliente) {
      test.skip()
      return
    }

    await goto(page, `/clientes/${cliente.id}`)

    const bodyText = await page.locator('body').innerText()
    const hasPreciosEspeciales = bodyText.includes('Precio Especial') || bodyText.includes('precios especiales')
    expect(hasPreciosEspeciales).toBe(true)
  })
})
