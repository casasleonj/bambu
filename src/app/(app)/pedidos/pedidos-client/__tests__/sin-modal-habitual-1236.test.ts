// @tests pedidos-client — #1236: crear un pedido ya no abre «Esto se repite».
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const source = readFileSync(join(process.cwd(), 'src/app/(app)/pedidos/pedidos-client/index.tsx'), 'utf-8')

describe('#1236 sin modal «Esto se repite» al crear un pedido', () => {
  it('pedidos-client ya no usa EstoSeRepite ni guarda la propuesta', () => {
    expect(source).not.toMatch(/EstoSeRepite/)
    expect(source).not.toMatch(/setProponerHabitual|proponerHabitual/)
  })
})
