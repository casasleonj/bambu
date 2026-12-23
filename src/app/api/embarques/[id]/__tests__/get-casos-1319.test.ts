// @tests #1319 — el refresco del detalle (GET /api/embarques/[id]) trae los mismos casos que la
// página: abiertos y resueltos. Antes no traía ninguno, y tras un refresco en vivo el panel
// «Estado operativo» perdía los casos abiertos.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const route = readFileSync(join(process.cwd(), 'src/app/api/embarques/[id]/route.ts'), 'utf-8')
const page = readFileSync(join(process.cwd(), 'src/app/(app)/embarques/[id]/page.tsx'), 'utf-8')

describe('#1319 GET del detalle de embarque', () => {
  it('usa el mismo cargador de casos que la página', () => {
    expect(route).toContain('cargarCasosEmbarque(prisma, id)')
    expect(page).toContain('cargarCasosEmbarque(prisma, id)')
  })
  it('devuelve casos abiertos y resueltos', () => {
    expect(route).toMatch(/responsibilityCases:\s*casos\.responsibilityCases/)
    expect(route).toMatch(/casosResueltos:\s*casos\.casosResueltos/)
  })
})
