import { expect, type Page } from '@playwright/test'
import { fullLogin, prisma, apiCall, BASE } from '../../fixtures-paranoid'

// FIX: apuntaba a una ruta absoluta ('/tmp/opencode/1x1.jpg') que nunca se
// genera en ningún setup del repo -- ENOENT garantizado en cualquier entorno
// fresco (sandbox local o CI), no solo el sandbox donde se escribió
// originalmente. page.setInputFiles() acepta un FilePayload inline (name +
// mimeType + buffer), así que no hace falta tocar el filesystem: un PNG
// transparente de 1x1 embebido en base64.
const TEST_PHOTO_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
export const TEST_PHOTO = {
  name: '1x1.png',
  mimeType: 'image/png',
  buffer: Buffer.from(TEST_PHOTO_1X1_PNG_BASE64, 'base64'),
}

export async function getRepartidorTrabajadorId() {
  const repartidorUser = await prisma.user.findUnique({ where: { username: 'repartidor' } })
  const trabajador = await prisma.trabajador.findFirst({ where: { userId: repartidorUser?.id } })
  if (!trabajador) throw new Error('No se encontró trabajador para el usuario repartidor')
  return trabajador.id
}

export async function setupEmbarque(page: Page) {
  // Nunca limpiar o crear fixtures fuera de un servidor/base locales.
  const hosts=['127.0.0.1','localhost']
  if(!process.env.DATABASE_URL || !hosts.includes(new URL(process.env.DATABASE_URL).hostname) || !hosts.includes(new URL(BASE).hostname))throw new Error('Laboratorio local requerido')
  await fullLogin(page, 'admin', 'admin123')
  const trabajadorId = await getRepartidorTrabajadorId()
  // Limpiar embarques abiertos previos del repartidor para evitar datos acumulados.
  // Dos relaciones hijas bloquean el borrado (onDelete Restrict, explícito o por
  // defecto de una relación obligatoria): Pedido.embarqueOrigenId y
  // GpsTrack.embarqueId. Si otro spec dejó pedidos hijo (p. ej. de una entrega
  // parcial) o puntos GPS ligados a esos embarques, un deleteMany directo falla con
  // `Foreign key constraint violated: Pedido_embarqueOrigenId_fkey` (#360). Se
  // sueltan primero, en la misma transacción. Los pedidos no se borran: solo
  // pierden la referencia al embarque de origen.
  const abiertos = await prisma.embarque.findMany({
    where: { trabajadorId, estado: { in: ['ABIERTO', 'EN_RUTA'] } },
    select: { id: true },
  })
  const ids = abiertos.map((e) => e.id)
  if (ids.length > 0) {
    await prisma.$transaction([
      prisma.pedido.updateMany({
        where: { embarqueOrigenId: { in: ids } },
        data: { embarqueOrigenId: null },
      }),
      prisma.gpsTrack.deleteMany({ where: { embarqueId: { in: ids } } }),
      prisma.embarque.deleteMany({ where: { id: { in: ids } } }),
    ])
  }
  // Las pruebas venden hasta dos unidades, el vehículo debe salir con carga real.
  const lectura=await apiCall(page,'/api/stock-estimado')
  expect(lectura.ok(),await lectura.text()).toBe(true)
  const anterior=(await lectura.json()).estimado
  const establecer=await apiCall(page,'/api/stock-estimado',{method:'POST',body:{agua:10000,hielo:1000,botellon:100}})
  expect(establecer.ok(),await establecer.text()).toBe(true)
  try {
    const creado=await apiCall(page,'/api/embarques',{method:'POST',body:{trabajadorId,horaSalida:'08:00',carga:[{producto:'PACA_AGUA',cargadas:10}]}})
    expect(creado.status(),await creado.text()).toBe(201)
    const id=(await creado.json()).embarque?.id
    expect(id).toBeTruthy()
    const despacho=await apiCall(page,'/api/embarques/'+id+'/enviar',{method:'POST',body:{}})
    expect(despacho.ok(),await despacho.text()).toBe(true)
  } finally {
    const restaurado=anterior
      ? await apiCall(page,'/api/stock-estimado',{method:'POST',body:{agua:anterior.agua,hielo:anterior.hielo,botellon:anterior.botellon??0}})
      : await apiCall(page,'/api/stock-estimado',{method:'DELETE'})
    expect(restaurado.ok(),await restaurado.text()).toBe(true)
  }
}

export async function clearOfflineDb(page: Page) {
  await page.evaluate(async () => {
    const req = indexedDB.deleteDatabase('BambuOfflineDB')
    await new Promise<void>((resolve, reject) => {
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
      req.onblocked = () => resolve()
    })
  })
}

export async function mockGeolocation(page: Page) {
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (success) => {
      success({
        coords: { latitude: 4.711, longitude: -74.0721, accuracy: 10 },
        timestamp: Date.now(),
      } as GeolocationPosition)
    }
  })
}

export async function loginRepartidor(page: Page) {
  const { loginAs } = await import('../../fixtures-paranoid')
  await loginAs(page, 'repartidor')
}

async function esperarMisionActiva(page: Page) {
  // Next puede conservar temporalmente un árbol anterior oculto fuera de main.
  // La única misión visible debe estar en main y ser la que comprobamos.
  const selector = '[data-testid="estado-viaje-activo"]:visible'
  await expect(page.locator(selector)).toHaveCount(1)
  const estado = page.locator('main').locator(selector)
  await expect(estado).toHaveCount(1)
  await expect(estado).toHaveText('EN RUTA')
}

export async function abrirRepartidor(page: Page) {
  await mockGeolocation(page)
  await loginRepartidor(page)
  await page.goto('/repartidor')
  await esperarMisionActiva(page)
  await expect(page.getByTestId('btn-venta-libre').first()).toBeEnabled()
}

export async function guardarVentaLibreOffline(page: Page, monto = '2800') {
  await esperarMisionActiva(page)
  await expect(page.getByTestId('btn-venta-libre').first()).toBeEnabled()
  await page.context().setOffline(true)
  // Esperar a que el estado de red se propague y el DOM se estabilice
  await page.waitForTimeout(300)

  await page.getByTestId('btn-venta-libre').first().click()
  await page.getByTestId('producto-PACA_AGUA-mas').click()

  await page.getByRole('button', { name: '+ EFECTIVO' }).click()
  await page.fill('#pago-monto', monto)
  await page.getByRole('button', { name: 'Agregar' }).click()

  await page.setInputFiles('input[type="file"][accept="image/*"]', TEST_PHOTO)
  await page.getByRole('button', { name: 'Capturar GPS' }).click()
  await page.waitForSelector('text=/\\-74\\.07/', { state: 'visible' })

  await page.getByTestId('btn-guardar-venta-libre').click()
  await page.waitForSelector('text=Venta guardada offline', { state: 'visible' })
}

export async function sincronizar(page: Page) {
  await page.context().setOffline(false)
  await page.waitForTimeout(300)
  await page.getByTestId('btn-sync-repartidor').first().click()
  await page.waitForSelector('text=Sincronizado:', { state: 'visible' })
}
