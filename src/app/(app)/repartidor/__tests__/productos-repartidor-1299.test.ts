// @tests #1299 — la pantalla del repartidor no pide /api/productos/configs (que le responde 403 por #1074 y la dejaba
// ofreciendo todos los productos en la venta libre): recibe del servidor qué productos aplican a domicilio, sin precios.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'src/app/(app)/repartidor')
const cliente = readFileSync(join(dir, 'repartidor-client.tsx'), 'utf8')
const pagina = readFileSync(join(dir, 'page.tsx'), 'utf8')

describe('#1299 · productos de domicilio en la pantalla del repartidor', () => {
  it('el cliente no llama /api/productos/configs', () => {
    expect(cliente).not.toMatch(/\/api\/productos\/configs/)
  })
  it('la página le pasa los productos de domicilio leídos en el servidor', () => {
    expect(pagina).toMatch(/productosParaRepartidor\(/)
    expect(pagina).toMatch(/productosConfig=\{/)
  })
})
