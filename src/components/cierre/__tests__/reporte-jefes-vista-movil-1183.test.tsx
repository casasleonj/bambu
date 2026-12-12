import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { ReporteJefesVista } from '../reporte-jefes-vista'
import type { ReporteJefes } from '@/lib/reporte-jefes'

// #1183 QA móvil (390 px): las tablas del reporte se cortaban. Con más de dos columnas cada fila pasa a
// tarjeta en celular (cada valor lleva el nombre de su columna); las de dos columnas ya no tienen ancho mínimo.

const reporte: ReporteJefes = {
  fecha: '2026-12-12',
  fechaLarga: 'sábado 12 de diciembre de 2026',
  horaCierre: '18:00',
  archivo: 'Reporte-Jefes-2026-12-12.pdf',
  conConteos: true,
  secciones: [{
    numero: '03',
    titulo: 'Operación e inventario',
    subtitulo: 'Producción, comisiones e inventario',
    bloques: [
      { tipo: 'tabla', filas: [{ celdas: ['Tubulares de agua', '38'] }, { celdas: ['Reempaques', '12'] }] },
      {
        tipo: 'tabla',
        columnas: ['Producto', 'Inicio', 'Produjo', 'Entregó', 'Esperado', 'Físico', 'Estado'],
        filas: [{ celdas: ['Agua', '10', '400', '380', '30', '28', 'No cuadra'] }],
      },
    ],
  }],
}

function tablas() {
  render(<ReporteJefesVista reporte={reporte} />)
  const [dosColumnas, inventario] = screen.getAllByTestId('reporte-tabla')
  return { dosColumnas, inventario }
}

describe('#1183 Reporte Jefes en celular', () => {
  it('una tabla de más de dos columnas se vuelve tarjetas en celular con el nombre de cada columna', () => {
    const { inventario } = tablas()
    expect(inventario).toHaveAttribute('data-tarjetas-movil', 'si')
    const tabla = within(inventario).getByRole('table')
    expect(tabla.className).toContain('max-sm:block')
    expect(tabla.className).not.toMatch(/(^|\s)min-w-/)
    expect(within(inventario).getByRole('columnheader', { name: 'Producto' }).closest('thead')?.className).toContain('max-sm:hidden')

    const celdas = within(inventario).getAllByRole('cell')
    expect(celdas[0]).toHaveTextContent('Agua')
    expect(celdas[0]).not.toHaveAttribute('data-label')
    expect(celdas.slice(1).map((c) => c.getAttribute('data-label'))).toEqual(['Inicio', 'Produjo', 'Entregó', 'Esperado', 'Físico', 'Estado'])
    expect(celdas[6]).toHaveTextContent('No cuadra')
    expect(celdas[6].className).toContain('max-sm:before:content-[attr(data-label)]')
    expect(celdas[6].className).toContain('max-sm:whitespace-normal')
  })

  it('una tabla de dos columnas sigue como tabla y sin ancho mínimo en celular', () => {
    const { dosColumnas } = tablas()
    expect(dosColumnas).toHaveAttribute('data-tarjetas-movil', 'no')
    const tabla = within(dosColumnas).getByRole('table')
    expect(tabla.className).toContain('sm:min-w-[18rem]')
    expect(tabla.className).not.toMatch(/(^|\s)min-w-/)
    expect(tabla.className).not.toContain('max-sm:block')
    for (const celda of within(dosColumnas).getAllByRole('cell')) expect(celda).not.toHaveAttribute('data-label')
    expect(within(dosColumnas).getByText('38')).toBeInTheDocument()
  })

  it('el texto de cada celda es el mismo que en escritorio (una sola tabla, sin duplicar)', () => {
    tablas()
    expect(screen.getAllByText('No cuadra')).toHaveLength(1)
    expect(screen.getAllByText('Tubulares de agua')).toHaveLength(1)
  })
})
