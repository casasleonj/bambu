// @tests #1205 — conexión del aviso de edición: el formulario clásico usa la regla compartida con las líneas
// guardadas del pedido, y la pantalla de pedidos no cierra la edición cuando el servidor responde 422
// PRECIO_BAJO_MINIMO (E8): le pasa al formulario el mínimo que devolvió el servidor.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const formulario = readFileSync(join(process.cwd(), 'src/components/pedido-form-unified/index.tsx'), 'utf-8')
const pantalla = readFileSync(join(process.cwd(), 'src/app/(app)/pedidos/pedidos-client/index.tsx'), 'utf-8')

describe('#1205 · conexión del aviso al editar', () => {
  it('el formulario evalúa con la regla compartida, las líneas guardadas y el rechazo del servidor', () => {
    const inicio = formulario.indexOf('const evaluacionMinimo = evaluarPrecioMinimoFormulario(')
    expect(inicio).toBeGreaterThan(-1)
    const bloque = formulario.slice(inicio, formulario.indexOf('})', formulario.indexOf('rechazoServidor:', inicio)))
    expect(bloque).toContain('precioManual: preciosManuales[codigo]')
    expect(bloque).toContain('iniciales: lineasInicialesMinimo')
    expect(bloque).toContain('rechazoServidor: rechazoServidorMinimo')
    expect(formulario).toMatch(/const lineasInicialesMinimo[^=]*= pedidoInicial\?\.id/)
  })

  it('el botón de guardar sigue apagado mientras haya precios que bloquean', () => {
    expect(formulario).toMatch(/disabled=\{[^}]*violacionesMinimo\.length > 0\}/)
  })

  it('la pantalla guarda el rechazo 422 y no cierra el formulario clásico', () => {
    const inicio = pantalla.indexOf("payload?.error?.code === 'PRECIO_BAJO_MINIMO'")
    expect(inicio).toBeGreaterThan(-1)
    const bloque = pantalla.slice(inicio, pantalla.indexOf('const campo =', inicio))
    expect(bloque).toContain('setRechazoMinimoEdicion(')
    expect(bloque).toContain('return false')
    expect(bloque).not.toContain('setPedidoEditando(null)')
    expect(pantalla).toContain('rechazoServidorMinimo={rechazoMinimoEdicion?.pedidoId === pedidoEditando.id ? rechazoMinimoEdicion.violaciones : undefined}')
  })
})
