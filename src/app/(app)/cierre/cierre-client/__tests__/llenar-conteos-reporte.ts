import { fireEvent, screen } from '@testing-library/react'

/** #1183: el cierre pide los tres conteos del Reporte Jefes; las pruebas que cierran por otros motivos escriben 0. */
export async function llenarConteosReporte(valor = '0') {
  for (const clave of ['tubularesAgua', 'tubularesHielo', 'reempaquesAgua']) {
    fireEvent.change(await screen.findByTestId(`conteo-${clave}`), { target: { value: valor } })
  }
}
