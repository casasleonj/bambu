// @tests #1245 — el formulario de pedido detecta, con la misma regla del servidor, las líneas
// cobradas cuyo producto no tiene precio, y al editar ignora las líneas viejas que no cambian.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { lineasSinPrecioFormulario } from '../precio-no-resuelto-formulario'

describe('#1245 lineasSinPrecioFormulario', () => {
  it('marca la línea cobrada cuyo precio resuelto llegó en 0', () => {
    expect(lineasSinPrecioFormulario({
      lineas: [
        { codigo: 'PACA_AGUA', cantidad: 2, precioResuelto: 2500 },
        { codigo: 'BOLSA_HIELO', cantidad: 3, precioResuelto: 0 },
      ],
    })).toEqual(['BOLSA_HIELO'])
  })

  it('no marca mientras el precio no llegó, ni líneas sin cantidad, ni precio escrito a mano', () => {
    expect(lineasSinPrecioFormulario({
      lineas: [
        { codigo: 'BOLSA_HIELO', cantidad: 3 },
        { codigo: 'BOLSA_AGUA', cantidad: 0, precioResuelto: 0 },
        { codigo: 'PACA_HIELO', cantidad: 1, precioResuelto: 0, precioManual: 3000 },
      ],
    })).toEqual([])
  })

  it('al editar, una línea vieja que no cambia no se marca; si cambia la cantidad, sí', () => {
    const iniciales = { BOLSA_HIELO: { cantidad: 3 } }
    expect(lineasSinPrecioFormulario({ lineas: [{ codigo: 'BOLSA_HIELO', cantidad: 3, precioResuelto: 0 }], iniciales })).toEqual([])
    expect(lineasSinPrecioFormulario({ lineas: [{ codigo: 'BOLSA_HIELO', cantidad: 4, precioResuelto: 0 }], iniciales })).toEqual(['BOLSA_HIELO'])
  })

  it('al editar, un producto nuevo sin precio se marca', () => {
    expect(lineasSinPrecioFormulario({
      lineas: [{ codigo: 'BOLSA_HIELO', cantidad: 1, precioResuelto: 0 }],
      iniciales: { PACA_AGUA: { cantidad: 2 } },
    })).toEqual(['BOLSA_HIELO'])
  })
})

describe('#1245 · conexión en las pantallas', () => {
  const leer = (ruta: string) => readFileSync(join(process.cwd(), ruta), 'utf-8')

  it('el formulario clásico avisa y apaga «Guardar» con un producto sin precio', () => {
    const formulario = leer('src/components/pedido-form-unified/index.tsx')
    expect(formulario).toMatch(/disabled=\{[^}]*sinPrecio\.length > 0/)
    expect(formulario).toContain('data-testid="aviso-sin-precio"')
    expect(formulario).toContain('iniciales: lineasInicialesMinimo')
  })

  it('el formulario nuevo muestra el aviso del servidor y lo usa como motivo de bloqueo', () => {
    const workspace = leer('src/components/pedido-workspace/index.tsx')
    expect(workspace).toContain("w.code === 'PRECIO_NO_RESUELTO'")
    expect(workspace).toContain('data-testid="workspace-aviso-sin-precio"')
  })
})
