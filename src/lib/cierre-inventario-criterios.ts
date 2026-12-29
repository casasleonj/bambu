// #1029: predicado puro compartido por Caja y registro del caso. No importa el lector de base de datos al cliente.
import type { InventarioUbicacion } from './cierre-inventario-ubicaciones'

export function ubicacionAfectada(u:InventarioUbicacion|undefined):u is InventarioUbicacion {
  return !!u && (u.enRuta!==0 || u.cargadasSinSalir!==0 || u.motivos.includes('ARRASTRE_ANTERIOR'))
}
