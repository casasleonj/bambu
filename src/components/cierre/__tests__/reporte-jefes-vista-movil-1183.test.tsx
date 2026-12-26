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
      {
        tipo: 'tabla',
        columnas: ['N.º', 'Cliente o negocio', 'Medio', 'Valor'],
        filas: [
          { celdas: ['1', 'Tienda La 15', 'Nequi', '$12.000'] },
          { celdas: ['', 'Total de abonos', '', '$12.000'], estilo: 'total' },
        ],
      },
    ],
  }],
}

function tablas() {
  render(<ReporteJefesVista reporte={reporte} />)
  const [dosColumnas, inventario, abonos] = screen.getAllByTestId('reporte-tabla')
  return { dosColumnas, inventario, abonos }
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

  it('en una fila de total las celdas vacías no se muestran en celular y el título es la primera con texto', () => {
    const { abonos } = tablas()
    const total = within(abonos).getAllByRole('row').at(-1)
    if (!total) throw new Error('falta la fila de total')
    const [num, nombre, medio, valor] = within(total).getAllByRole('cell')
    // Siguen las 4 celdas: en escritorio y en el PDF alinean el total bajo «Valor».
    expect(medio).toHaveTextContent('')
    expect(num.className).toContain('max-sm:hidden')
    expect(medio.className).toContain('max-sm:hidden')
    expect(medio).not.toHaveAttribute('data-label')
    expect(nombre).toHaveTextContent('Total de abonos')
    expect(nombre).not.toHaveAttribute('data-label')
    expect(nombre.className).toContain('max-sm:font-semibold')
    expect(valor).toHaveAttribute('data-label', 'Valor')
    expect(valor.className).not.toContain('max-sm:hidden')
  })

  it('una fila normal sigue mostrando todas sus celdas con su columna', () => {
    const { abonos } = tablas()
    const [num, nombre, medio, valor] = within(within(abonos).getAllByRole('row')[1]).getAllByRole('cell')
    expect(num).not.toHaveAttribute('data-label')
    expect([nombre, medio, valor].map((c) => c.getAttribute('data-label'))).toEqual(['Cliente o negocio', 'Medio', 'Valor'])
    for (const c of [num, nombre, medio, valor]) expect(c.className).not.toContain('max-sm:hidden')
  })
})

describe('#1183 resumen visual y detalle', () => {
  it('tarjetas y barras usan los valores del modelo; abre el detalle sin perder sus tablas', () => {
    const conResumen: ReporteJefes = {
      ...reporte,
      resumen: {
        tarjetas: ['Efectivo sin la base','Valor entregado','Pagos confirmados hoy','Fiados del día','Digital sin verificar','Gastos del día'].map(etiqueta => ({ etiqueta, valor: '$1.000' })),
        graficos: [{ titulo: 'Pagos confirmados', total: 100000, partes: [{ etiqueta: 'Efectivo', centavos: 75000, tono: 'ok' }, { etiqueta: 'Digital', centavos: 25000, tono: 'info' }] }],
      },
    }
    render(<ReporteJefesVista reporte={conResumen} />)
    expect(screen.getAllByTestId('reporte-kpi')).toHaveLength(6)
    expect(screen.getByTestId('reporte-grafico')).toHaveTextContent('$750')
    expect(screen.getByTestId('reporte-grafico')).toHaveTextContent('$250')
    const detalle = screen.getByText('Ver detalle de Operación e inventario').closest('details')!
    expect(detalle).not.toHaveAttribute('open')
    detalle.open = true
    expect(within(detalle).getByText('Tubulares de agua')).toBeInTheDocument()
    expect(within(detalle).getAllByTestId('reporte-tabla')).toHaveLength(3)
  })
  it('mantiene a la vista el efectivo por entregar después del cierre, sin otro clic', () => {
    render(<ReporteJefesVista reporte={{ ...reporte, resumen: { tarjetas: [], graficos: [] }, secciones: [...reporte.secciones, {
      numero: '04', titulo: 'Después del cierre', subtitulo: 'No cambia el cierre.',
      bloques: [{ tipo: 'destacado', etiqueta: 'Por entregar · Oficina', valor: '$5.000' },
        { tipo: 'tabla', columnas: ['Qué fue', 'Monto', 'Lo tiene', 'Entrega'], filas: [{ celdas: ['Cobro #2', '$5.000 efectivo', 'Oficina', 'Por entregar'] }] }],
    }] }} />)
    const post = screen.getByTestId('reporte-seccion-04')
    expect(post.querySelector('details')).toBeNull()
    expect(within(post).getByText('Por entregar · Oficina')).toBeVisible()
    expect(within(post).getByRole('table')).toBeVisible()
  })

})
