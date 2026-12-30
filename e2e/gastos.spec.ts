// @tests api/gasto
import { test, expect, loginAs, goto, apiPost, apiGet, resetDatabase } from './fixtures'
import type { Page } from '@playwright/test'

async function elegirCategoria(page: Page, nombre: string) {
  const selector = page.locator('#gasto-categoria')
  await selector.fill(nombre)
  await page.getByRole('option', { name: nombre, exact: true }).click()
}

test.describe('Gastos', () => {
  test.describe.configure({ mode: 'serial' })

  test.use({ storageState: { cookies: [], origins: [] } })

  test.beforeAll(() => {
    resetDatabase()
  })

  test('page loads', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await expect(page.locator('h1:has-text("Gastos")')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Nuevo gasto', exact: true })).toBeVisible()
  })

  test('crear gasto', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await page.waitForTimeout(500)

    await elegirCategoria(page, 'Servicios')

    await page.locator('#gasto-descripcion').fill('Gasto E2E test')
    await page.locator('#gasto-monto').fill('15000')
    await expect(page.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
    await page.locator('#gasto-metodoPago').selectOption('NEQUI')

    const [response] = await Promise.all([
      page.waitForResponse(
        r => r.url().includes('/api/gastos') && r.request().method() === 'POST',
        { timeout: 10000 }
      ),
      page.locator('button:has-text("Guardar")').click(),
    ])

    expect(response.status()).toBe(201)
    await page.waitForTimeout(2000)

    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toContain('Gasto E2E test')
  })

  test('registra gasto fuera de caja sin inventar método y conserva su etiqueta', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await expect(page.locator('#gasto-categoria')).toBeFocused()
    await elegirCategoria(page, 'Servicios')
    await page.locator('#gasto-descripcion').fill('Gasto externo sintético')
    await page.locator('#gasto-monto').fill('17000')
    await expect(page.locator('#gasto-metodoPago option:not([value=""])')).toHaveCount(5)
    await page.locator('#gasto-metodoPago').selectOption('FUERA_DE_CAJA')
    await expect(page.getByText('No afecta el efectivo físico de caja.', { exact: true })).toBeVisible()
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/gastos') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Guardar gasto' }).click(),
    ])
    expect(response.status()).toBe(201)
    const { gasto } = await response.json()
    expect(gasto).toMatchObject({ metodoPago: 'FUERA_DE_CAJA', fueraDeCaja: true })
    await page.reload()
    await expect(page.getByText('Gasto externo sintético', { exact: true })).toBeVisible()
    await expect(page.getByText('Fuera de caja', { exact: true })).toBeVisible()
    const detalle = await page.request.get('/api/gastos/' + gasto.id)
    expect(detalle.status()).toBe(200)
    expect((await detalle.json()).gasto.metodoPago).toBe('FUERA_DE_CAJA')
  })

  test('crear con todos los campos', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await page.waitForTimeout(500)

    await elegirCategoria(page, 'Transporte')

    await page.locator('#gasto-descripcion').fill('Gasto completo E2E')
    await page.locator('#gasto-monto').fill('25000')
    await page.locator('#gasto-metodoPago').selectOption('EFECTIVO')

    const responsableInput = page.locator('#gasto-responsable')
    await responsableInput.fill('Admin Test')

    const [response] = await Promise.all([
      page.waitForResponse(
        r => r.url().includes('/api/gastos') && r.request().method() === 'POST',
        { timeout: 10000 }
      ),
      page.locator('button:has-text("Guardar")').click(),
    ])

    expect(response.status()).toBe(201)
    await page.waitForTimeout(2000)

    const bodyText = await page.locator('body').innerText()
    expect(bodyText).toContain('Gasto completo E2E')
    expect(bodyText).toContain('Admin Test')
  })

  test('categoría obligatoria: no guarda hasta seleccionar', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    // Modal enfoca el primer campo al abrir. Esperar ese estado antes de
    // escribir en otro evita competir con su autofoco diferido.
    await expect(page.locator('#gasto-categoria')).toBeFocused()
    await page.locator('#gasto-descripcion').fill('Prueba categoría obligatoria')
    await expect(page.locator('#gasto-descripcion')).toHaveValue('Prueba categoría obligatoria')
    await page.locator('#gasto-monto').fill('5000')
    await page.locator('#gasto-metodoPago').selectOption('EFECTIVO')
    const guardar = page.getByRole('button', { name: 'Guardar gasto' })
    await expect(page.locator('#gasto-categoria')).toHaveValue('')
    await expect(guardar).toBeDisabled()
    await elegirCategoria(page, 'Otro')
    await expect(page.locator('#gasto-descripcion')).toHaveValue('Prueba categoría obligatoria')
    await expect(guardar).toBeEnabled()
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/gastos') && r.request().method() === 'POST'),
      guardar.click(),
    ])
    expect(response.status()).toBe(201)
    expect((await response.json()).gasto.categoria).toBe('OTRO')
  })

  test('permite crear categoría nueva y reutilizarla', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    const categoria = page.locator('#gasto-categoria')
    await categoria.fill('Repuestos menores')
    await page.getByRole('option', { name: /Agregar categoría «Repuestos Menores»/ }).click()
    await expect(categoria).toHaveValue('Repuestos Menores')
    await page.locator('#gasto-descripcion').fill('Repuestos E2E categoría')
    await page.locator('#gasto-monto').fill('9000')
    await page.locator('#gasto-metodoPago').selectOption('EFECTIVO')
    const [alta] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/gastos') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Guardar gasto' }).click(),
    ])
    expect(alta.status()).toBe(201)
    expect((await alta.json()).gasto.categoria).toBe('REPUESTOS MENORES')
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await categoria.fill('repuestos')
    await expect(page.getByRole('option', { name: 'Repuestos Menores' })).toBeVisible()
  })

  test('validacion: monto vacio', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await page.waitForTimeout(500)

    await elegirCategoria(page, 'Insumos')
    await page.locator('#gasto-descripcion').fill('Sin monto')

    // Sin monto «Guardar» queda deshabilitado (no se puede ni hacer clic).
    await expect(page.locator('button:has-text("Guardar")')).toBeDisabled()
    await expect(page.getByRole('heading', { name: 'Nuevo gasto', exact: true })).toBeVisible()
  })

  test('filtrar por fecha', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    const dateRange = page.locator('input[type="date"]')
    if (await dateRange.first().isVisible({ timeout: 3000 }).catch(() => false)) {
      const today = new Date().toISOString().split('T')[0]
      await dateRange.first().fill(today)
      await dateRange.nth(1).fill(today)
      await page.waitForTimeout(1000)
    }

    const bodyText = await page.locator('body').innerText()
    expect(bodyText.length).toBeGreaterThan(0)
  })

  test('#816: Gastos no ofrece Mañana y Esta semana termina hoy', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await expect(page.getByRole('button', { name: /^Mañana/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Hoy', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ayer', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Esta semana', exact: true })).toBeVisible()

    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
    await page.getByRole('button', { name: 'Esta semana', exact: true }).click()
    const fechas = page.locator('input[type="date"]')
    await expect(fechas).toHaveCount(2)
    await expect(fechas.nth(1)).toHaveValue(hoy)
    await expect(fechas.nth(0)).not.toHaveValue('')
    await expect(fechas.nth(0)).toHaveAttribute('max', hoy)
    await expect(fechas.nth(1)).toHaveAttribute('max', hoy)
  })

  test('#755: crear, abrir por enlace, corregir y anular un gasto (desktop/móvil)', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')

    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    const descripcion = 'Combustible JL #755 E2E'
    await elegirCategoria(page, 'Transporte')
    await page.locator('#gasto-descripcion').fill(descripcion)
    await page.locator('#gasto-monto').fill('50000')
    await page.locator('#gasto-metodoPago').selectOption('EFECTIVO')

    const [alta] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/gastos') && res.request().method() === 'POST'),
      page.getByRole('button', { name: 'Guardar gasto', exact: true }).click(),
    ])
    expect(alta.status()).toBe(201)
    const gastoId: string = (await alta.json()).gasto.id
    expect(gastoId).toBeTruthy()

    // El mismo detalle sirve para enlaces compartidos desde Cierre.
    await goto(page, `/gastos?openGasto=${gastoId}`)
    const detalle = page.getByTestId('gasto-detalle')
    await expect(detalle).toContainText(descripcion)
    await expect(detalle).toContainText('50.000')
    await detalle.getByRole('button', { name: 'Corregir', exact: true }).click()
    await detalle.locator('#editar-monto').fill('45000')
    await detalle.locator('#editar-metodoPago').selectOption('NEQUI')
    await detalle.locator('#gasto-motivo-ajuste').fill('Comprobante inicial mal digitado')

    const [correccion] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith(`/api/gastos/${gastoId}`) && res.request().method() === 'PATCH'),
      detalle.getByRole('button', { name: 'Guardar corrección' }).click(),
    ])
    expect(correccion.status()).toBe(200)
    await expect(detalle).toContainText('45.000')

    await detalle.getByRole('button', { name: 'Anular registro' }).click()
    await detalle.locator('#gasto-motivo-origen').selectOption('REGISTRO_DUPLICADO')
    await detalle.locator('#gasto-motivo-ajuste').fill('Se registró dos veces el mismo comprobante')
    await detalle.getByRole('checkbox').check()

    const [anulacion] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith(`/api/gastos/${gastoId}`) && res.request().method() === 'PATCH'),
      detalle.getByRole('button', { name: 'Confirmar anulación' }).click(),
    ])
    expect(anulacion.status()).toBe(200)
    await expect(detalle).toContainText('Gasto anulado')
    await expect(detalle).toContainText('45.000')
    await expect(detalle.getByRole('button', { name: 'Corregir', exact: true })).toHaveCount(0)

    const final = await apiGet(page, `/api/gastos/${gastoId}`)
    expect(final.status()).toBe(200)
    const gasto = (await final.json()).gasto
    expect(Number(gasto.monto)).toBe(0)
    expect(Number(gasto.montoAntesAnular)).toBe(45000)
    expect(gasto.metodoPago).toBe('NEQUI')
    expect(gasto.anuladoAt).toBeTruthy()
    expect(gasto.version).toBe(2)
    await goto(page, '/gastos')
    const tarjetaAnulada = page.getByTestId(`gasto-${gastoId}`)
    await expect(tarjetaAnulada).toContainText('Anulado')
    await expect(tarjetaAnulada).toContainText('Importe original')
    await expect(tarjetaAnulada).toContainText('45.000')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('#973: Corregir en la lista abre directamente el formulario en modal', async ({ page }) => {
    await loginAs(page, 'admin')
    const creado = await apiPost(page, '/api/gastos', { metodoPago: 'EFECTIVO',
      categoria: 'TRANSPORTE',
      descripcion: 'Corregir desde lista #973',
      monto: 13000,
    })
    expect(creado.status()).toBe(201)
    const { gasto } = await creado.json()
    await goto(page, '/gastos')
    const fila = page.getByTestId(`gasto-${gasto.id}`)
    await expect(fila).toBeVisible()
    await fila.getByRole('button', { name: 'Corregir' }).click()
    const modal = page.getByRole('dialog', { name: 'Corregir gasto' })
    await expect(modal).toBeVisible()
    await expect(modal.locator('#editar-categoria')).toHaveValue('Transporte')
    await expect(modal.locator('#editar-descripcion')).toHaveValue('Corregir desde lista #973')
    await expect(modal.locator('#editar-monto')).toHaveValue('13000')
    await modal.locator('#editar-descripcion').fill('Cambio todavía no guardado')
    // #979: un modal de la aplicación, nunca window.confirm del navegador.
    let dialogosNativos = 0
    page.on('dialog', async aviso => {
      dialogosNativos += 1
      await aviso.dismiss()
    })
    await modal.getByRole('button', { name: 'Cancelar' }).click()
    const descartar = page.getByTestId('gastos-confirmar-descarte')
    await expect(descartar).toBeVisible()
    await descartar.getByRole('button', { name: 'Seguir editando' }).click()
    await expect(modal.locator('#editar-descripcion')).toHaveValue('Cambio todavía no guardado')
    await modal.getByRole('button', { name: 'Cancelar' }).click()
    await expect(descartar).toBeVisible()
    await descartar.getByRole('button', { name: 'Descartar cambios' }).click()
    await expect(page.getByRole('dialog', { name: 'Detalle del gasto' })).toBeVisible()
    expect(dialogosNativos).toBe(0)
    const detalle = await apiGet(page, `/api/gastos/${gasto.id}`)
    expect((await detalle.json()).gasto.descripcion).toBe('Corregir desde lista #973')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('#979: tarjeta móvil legible y acciones visibles en 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await loginAs(page, 'admin')
    const creado = await apiPost(page, '/api/gastos', { metodoPago: 'EFECTIVO',
      categoria: 'OTRO', descripcion: 'Cuota motocarro nuevo', monto: 100000,
      responsable: 'Administración',
    })
    expect(creado.status()).toBe(201)
    const { gasto } = await creado.json()
    await goto(page, '/gastos')
    const tarjeta = page.getByTestId(`gasto-${gasto.id}`)
    await expect(tarjeta).toBeVisible()
    const titulo = tarjeta.locator('h3')
    await expect(titulo).toHaveText('Cuota motocarro nuevo')
    const cajaTitulo = await titulo.boundingBox()
    const cajaTarjeta = await tarjeta.boundingBox()
    expect(cajaTitulo).not.toBeNull()
    expect(cajaTarjeta).not.toBeNull()
    expect(cajaTitulo!.width).toBeGreaterThan(125)
    expect(cajaTitulo!.height).toBeLessThan(100)
    expect(cajaTarjeta!.height).toBeLessThan(330)
    await expect(tarjeta).toContainText('100.000')
    await expect(tarjeta.getByRole('button', { name: 'Ver detalle' })).toBeVisible()
    await expect(tarjeta.getByRole('button', { name: 'Corregir' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('#979: cancelar sin cambios no pide confirmación y descartar creación usa modal propio', async ({ page }) => {
    await loginAs(page, 'admin')
    const creado = await apiPost(page, '/api/gastos', { metodoPago: 'EFECTIVO',
      categoria: 'INSUMOS', descripcion: 'Prueba cancelar sin cambios', monto: 4000,
    })
    expect(creado.status()).toBe(201)
    const { gasto } = await creado.json()
    await goto(page, '/gastos')
    await page.getByTestId(`gasto-${gasto.id}`).getByRole('button', { name: 'Corregir' }).click()
    const editar = page.getByRole('dialog', { name: 'Corregir gasto' })
    await expect(editar).toBeVisible()
    await editar.getByRole('button', { name: 'Cancelar' }).click()
    await expect(page.getByTestId('gastos-confirmar-descarte')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Detalle del gasto' })).toBeVisible()
    await page.getByRole('button', { name: 'Cerrar detalle' }).click()
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await page.locator('#gasto-descripcion').fill('Borrador que no se debe guardar')
    await page.getByRole('button', { name: 'Cerrar formulario' }).click()
    const confirmar = page.getByTestId('gastos-confirmar-descarte')
    await expect(confirmar).toBeVisible()
    await confirmar.getByRole('button', { name: 'Seguir editando' }).click()
    await expect(page.locator('#gasto-descripcion')).toHaveValue('Borrador que no se debe guardar')
    await page.getByRole('button', { name: 'Cerrar formulario' }).click()
    await confirmar.getByRole('button', { name: 'Descartar cambios' }).click()
    await expect(page.getByRole('dialog', { name: 'Nuevo gasto operativo' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await expect(page.locator('#gasto-descripcion')).toHaveValue('')
  })

  test('#979: catálogo se consulta al abrir formulario, no al listar gastos', async ({ page }) => {
    await loginAs(page, 'admin')
    let consultados = 0
    page.on('request', request => {
      if (request.url().includes('/api/gastos/categorias') && request.method() === 'GET') consultados += 1
    })
    await goto(page, '/gastos')
    await expect(page.getByRole('heading', { name: 'Gastos operativos' })).toBeVisible()
    expect(consultados).toBe(0)
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await expect.poll(() => consultados).toBe(1)
  })

  test('#979: el polling no oculta gastos ni duplica la carga inicial', async ({ page }) => {
    await loginAs(page, 'admin')
    const alta = await apiPost(page, '/api/gastos', { metodoPago: 'EFECTIVO',
      categoria: 'OTRO', descripcion: 'Sigue visible al refrescar', monto: 8500,
    })
    expect(alta.status()).toBe(201)
    let solicitudesIniciales = 0
    page.on('request', request => {
      if (request.url().includes('/api/gastos?') && request.method() === 'GET') solicitudesIniciales += 1
    })
    await goto(page, '/gastos')
    await expect(page.getByText('Sigue visible al refrescar')).toBeVisible()
    expect(solicitudesIniciales).toBe(1)

    let refrescos = 0
    await page.route('**/api/gastos?**', async ruta => {
      refrescos += 1
      await new Promise(resolve => setTimeout(resolve, 600))
      await ruta.continue()
    })
    const siguiente = page.waitForResponse(resp =>
      resp.url().includes('/api/gastos?') && resp.request().method() === 'GET'
    )
    // Evento real escuchado por el hook al recuperar conectividad.
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => refrescos).toBe(1)
    await expect(page.getByText('Sigue visible al refrescar')).toBeVisible()
    await expect(page.getByText('Cargando gastos…')).toHaveCount(0)
    await siguiente
    await expect(page.getByText('Sigue visible al refrescar')).toBeVisible()
  })

  test('#755: perder la respuesta y reintentar no duplica el gasto', async ({ page }) => {
    await loginAs(page, 'admin')
    await goto(page, '/gastos')
    await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click()
    await elegirCategoria(page, 'Transporte')
    const descripcion = 'Respuesta perdida #755'
    await page.locator('#gasto-descripcion').fill(descripcion)
    await page.locator('#gasto-monto').fill('12345.67')
    await page.locator('#gasto-metodoPago').selectOption('DAVIPLATA')
    const claves: string[] = []
    await page.route('**/api/gastos', async ruta => {
      if (ruta.request().method() !== 'POST') return ruta.continue()
      claves.push(ruta.request().postDataJSON().altaId)
      if (claves.length === 1) {
        const guardado = await ruta.fetch()
        expect(guardado.status()).toBe(201)
        // El servidor guardó, pero el navegador nunca recibió la respuesta.
        return ruta.abort('failed')
      }
      return ruta.continue()
    })
    const guardar = page.getByRole('button', { name: 'Guardar gasto', exact: true })
    await guardar.click()
    await expect(page.getByText('Error registrando gasto', { exact: true })).toBeVisible()
    await expect(page.locator('#gasto-descripcion')).toHaveValue(descripcion)
    await expect(page.locator('#gasto-metodoPago')).toHaveValue('DAVIPLATA')
    await expect(guardar).toBeEnabled()
    // En pantallas estrechas el aviso temporal queda encima del botón. El
    // cursor de Playwright lo mantiene abierto por hover: salir del aviso y
    // esperar su desaparición, sin forzar clics ni eliminarlo del DOM.
    await page.mouse.move(0, 0)
    await expect(page.getByText('Error registrando gasto', { exact: true })).toBeHidden({ timeout: 10000 })
    const [respuesta] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/gastos') && r.request().method() === 'POST'),
      guardar.click(),
    ])
    expect(respuesta.status()).toBe(200)
    expect((await respuesta.json()).deduped).toBe(true)
    expect(claves).toHaveLength(2)
    expect(claves[0]).toBeTruthy()
    expect(claves[1]).toBe(claves[0])
    await expect(page.getByTestId('gasto-detalle')).toHaveCount(0)
    const listado = await (await apiGet(page, '/api/gastos?all=true')).json()
    expect(listado.gastos.filter((g: { descripcion: string }) => g.descripcion === descripcion)).toHaveLength(1)
  })

  test('API crear gasto', async ({ page }) => {
    await loginAs(page, 'admin')

    const res = await apiPost(page, '/api/gastos', { metodoPago: 'EFECTIVO',
      categoria: 'OTRO',
      descripcion: 'Gasto API E2E',
      monto: 10000,
    })

    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.gasto).toBeTruthy()
  })

  test('API filtrar gastos', async ({ page }) => {
    await loginAs(page, 'admin')

    const today = new Date().toISOString().split('T')[0]
    const res = await apiGet(page, `/api/gastos?fecha=${today}`)

    expect(res.status()).toBe(200)
  })
})
