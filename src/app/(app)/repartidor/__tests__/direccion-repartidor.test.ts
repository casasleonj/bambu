// @tests Regresión: /repartidor nunca mostraba texto de dirección al
// conductor — el select de negocio solo pedía lat/lng (nunca direccion,
// barrio o linkUbicacion), y repartidor-client no renderizaba ningún
// texto de dirección (solo el teléfono + un botón de ruta completa basado
// en coords).

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const pageSource = readFileSync(
  join(process.cwd(), 'src/app/(app)/repartidor/page.tsx'),
  'utf-8',
)
const proyeccionSource = readFileSync(join(process.cwd(), 'src/lib/mi-ruta-servidor.ts'), 'utf-8')
const clientSource = readFileSync(
  join(process.cwd(), 'src/app/(app)/repartidor/repartidor-client.tsx'),
  'utf-8',
)

describe('FIX: /repartidor expone dirección de texto + linkUbicacion de respaldo', () => {
  it('el select de negocio ahora incluye direccion/barrio/linkUbicacion, no solo lat/lng', () => {
    const selectBlock = proyeccionSource.match(/negocio:\s*\{\s*select:\s*\{[^}]*\}/)?.[0] || ''
    expect(selectBlock).toMatch(/direccion:\s*true/)
    expect(selectBlock).toMatch(/barrio:\s*true/)
    expect(selectBlock).toMatch(/linkUbicacion:\s*true/)
  })

  it('usa pickDireccionTexto (regla única) alineado con pickCoords', () => {
    expect(proyeccionSource).toMatch(/pickDireccionTexto\(/)
    expect(proyeccionSource).toMatch(/from '@\/lib\/geo\/pedido-direccion'/)
  })

  it('expone direccionTexto/barrioTexto/linkUbicacionEfectivo por pedido', () => {
    expect(proyeccionSource).toMatch(/direccionTexto:\s*direccion\.direccion/)
    expect(proyeccionSource).toMatch(/barrioTexto:\s*direccion\.barrio/)
    expect(proyeccionSource).toMatch(/linkUbicacionEfectivo/)
    expect(pageSource).toMatch(/leerMiRuta\(/)
  })

  it('repartidor-client renderiza la dirección o usa DireccionIndicator como respaldo (no solo el teléfono)', () => {
    expect(clientSource).toMatch(/pedido\.direccionTexto/)
    expect(clientSource).toMatch(/pedido\.linkUbicacionEfectivo/)
    expect(clientSource).toMatch(/<DireccionIndicator/)
  })
})

describe('Step 7c: snapshot de dirección puntual del pedido (Pedido.direccionEntrega/barrioEntrega)', () => {
  it('pickDireccionTexto recibe el snapshot como override (máxima prioridad)', () => {
    const idx = proyeccionSource.indexOf('const direccion = pickDireccionTexto({')
    const block = proyeccionSource.slice(idx, proyeccionSource.indexOf('})', idx))
    expect(block).toMatch(/overrideDireccion:\s*p\.direccionEntrega/)
    expect(block).toMatch(/overrideBarrio:\s*p\.barrioEntrega/)
  })
})
