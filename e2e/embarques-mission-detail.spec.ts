// @tests Mission Detail (Fase 5) — menú por click (no hover), acordeón mobile y
// panel de estado operativo (excepciones abiertas).
import { test, expect } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { loginAs, apiPost, createTrabajador, createEmbarque, BASE, appMain } from './fixtures'

const prisma = new PrismaClient()

async function seedEmbarqueAbierto(page: import('@playwright/test').Page) {
  const t = await createTrabajador(page, { rol: 'REPARTIDOR' })
  const trabajadorId = t.trabajador?.id || t.data?.id
  expect(trabajadorId).toBeTruthy()
  const e = await createEmbarque(page, trabajadorId)
  const embarqueId = e.embarque?.id || e.data?.id
  expect(embarqueId).toBeTruthy()
  return embarqueId as string
}

test.describe('Mission Detail — menú de acciones (click, no hover)', () => {
  test('el menú se abre con click y expone "Asignar pedidos" en touch', async ({ page }) => {
    await loginAs(page, 'admin')
    const embarqueId = await seedEmbarqueAbierto(page)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    // Locators scopeados a <main> (ver appMain en fixtures.ts): el streaming
    // de React 19 deja una copia oculta transitoria del árbol fuera de <main>
    // (#506). Dentro de <main> hay un solo embarque-actions-menu y, según el
    // estado (ABIERTO o EN_RUTA), una sola rama con sus botones.
    const main = appMain(page)
    // El menú ya no depende de hover: un click lo abre.
    await main.getByTestId('embarque-actions-menu').click()
    await expect(main.getByTestId('asignar-pedidos-button')).toBeVisible()
    await expect(main.getByTestId('editar-embarque-button')).toBeVisible()
  })
})

test.describe('Mission Detail — panel estado operativo', () => {
  test('muestra una excepción FALTANTE (recovery) con su CTA', async ({ page }) => {
    await loginAs(page, 'admin')
    const embarqueId = await seedEmbarqueAbierto(page)

    // Siembra un faltante real vía el endpoint de recovery (FALTANTE no exige
    // evento físico de origen).
    const recRes = await apiPost(page, `/api/embarques/${embarqueId}/recovery`, {
      tipo: 'FALTANTE',
      producto: 'BOTELLON',
      cantidad: 3,
      cantidadAplicada: 3,
      reason: 'Faltante detectado (E2E mission detail)',
    })
    expect(recRes.status()).toBeLessThan(500)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')

    // El panel aparece cuando el componente cliente termina de pedir recovery:
    // la espera la marca la propia aserción reintentable, no un timeout fijo.
    // Scope a <main> (appMain): dentro de <main> hay un único panel real; el
    // duplicado transitorio de streaming vive fuera (#506).
    const main = appMain(page)
    const panel = main.getByTestId('estado-operativo')
    await expect(panel).toBeVisible({ timeout: 8000 })
    await expect(panel).toHaveCount(1)
    await expect(panel).toContainText('Faltante: Botellón')
    await expect(main.getByTestId('estado-operativo-cta-fisico')).toBeVisible()
  })

  test('muestra un ResponsibilityCase FALTANTE_CAJA pendiente y enlaza exclusivamente sus casos por revisar (contrato §13)', async ({ page }) => {
    await loginAs(page, 'admin')
    const embarqueId = await seedEmbarqueAbierto(page)

    const otroEmbarqueId = await seedEmbarqueAbierto(page)
    const descripcion = 'Faltaron $8.000 en la caja al cierre (E2E)'
    const descripcionAjena = 'Faltante de otro embarque (E2E)'
    const embarque = await prisma.embarque.findUniqueOrThrow({
      where: { id: embarqueId }, select: { trabajadorId: true },
    })
    await prisma.responsibilityCase.create({
      data: {
        embarqueId: otroEmbarqueId,
        tipo: 'FALTANTE_CAJA',
        descripcion: descripcionAjena,
        montoEstimado: 9000,
        estado: 'ABIERTA',
      },
    })

    // El cierre con faltante deja un ResponsibilityCase PENDIENTE (nunca deuda
    // automática). Se siembra directo para no depender del payload de cierre.
    await prisma.responsibilityCase.create({
      data: {
        embarqueId,
        tipo: 'FALTANTE_CAJA',
        trabajadorId: embarque.trabajadorId,
        descripcion,
        montoEstimado: 8000,
        estado: 'ABIERTA',
      },
    })

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')

    // Scope a <main> (appMain): descarta la copia oculta del streaming SSR
    // (#506) y deja el panel real, único dentro de <main>.
    const main = appMain(page)
    const panel = main.getByTestId('estado-operativo')
    await expect(panel).toBeVisible({ timeout: 8000 })
    await expect(panel).toHaveCount(1)
    await expect(panel).toContainText('Faltante de caja')
    await expect(panel).toContainText('pendiente de resolución autorizada')
    // #1332: un caso pendiente va al flujo de resolución autorizada, no
    // a la ficha del trabajador como si ya existiera una deuda.
    await expect(panel.getByTestId('estado-operativo-cta-trabajador')).toHaveCount(0)
    expect(await prisma.deudaTrabajador.count({ where: { embarqueId } })).toBe(0)
    const href = `/embarques/revisar?embarqueId=${encodeURIComponent(embarqueId)}`
    const revisar = panel.getByTestId('estado-operativo-cta-revisar')
    await expect(revisar).toBeVisible()
    await expect(revisar).toHaveAttribute('href', href)
    await revisar.click()
    await expect(page).toHaveURL(BASE + href)
    const casos = appMain(page).getByTestId('caso-por-revisar')
    await expect(casos).toHaveCount(1)
    await expect(casos.first()).toContainText(descripcion)
    await expect(casos.first()).not.toContainText(descripcionAjena)
    expect(await prisma.deudaTrabajador.count({ where: { embarqueId } })).toBe(0)
  })

  test('una deuda atribuida real conserva el CTA a su trabajador', async ({ page }) => {
    await loginAs(page, 'admin')
    const embarqueId = await seedEmbarqueAbierto(page)
    const { trabajadorId } = await prisma.embarque.findUniqueOrThrow({
      where: { id: embarqueId }, select: { trabajadorId: true },
    })
    await prisma.deudaTrabajador.create({
      data: {
        embarqueId, trabajadorId, tipo: 'DEFICIT_EFECTIVO',
        montoOriginal: 8000, montoPendiente: 8000,
        descripcion: 'Deuda atribuida histórica (E2E)',
      },
    })
    await page.goto(`${BASE}/embarques/${embarqueId}`)
    const panel = appMain(page).getByTestId('estado-operativo')
    await expect(panel).toContainText('Deuda del trabajador')
    const trabajador = panel.getByTestId('estado-operativo-cta-trabajador')
    await expect(trabajador).toBeVisible()
    await expect(trabajador).toHaveAttribute('href', `/trabajadores/${trabajadorId}`)
    await expect(panel.getByTestId('estado-operativo-cta-revisar')).toHaveCount(0)
  })
})

test.describe('Mission Detail — acordeón/segmented en mobile', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  })

  test('las tres secciones son alcanzables por tap y "Físico" abre el ledger', async ({ page }) => {
    await loginAs(page, 'admin')
    const embarqueId = await seedEmbarqueAbierto(page)

    await page.goto(`${BASE}/embarques/${embarqueId}`)
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1000)

    // En mobile las tabs se apilan (una sección abierta a la vez) y son
    // tap-ables; el ledger físico sigue accesible con el mismo data-testid.
    // Scope a <main> (appMain): descarta la copia oculta transitoria del
    // streaming SSR (#506) en un viewport lento.
    const main = appMain(page)
    await main.getByTestId('tab-fisico').click()
    await expect(main.getByTestId('tab-fisico-panel')).toBeVisible({ timeout: 8000 })
  })
})
