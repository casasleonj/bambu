// #1362: el rol solo opera Mi Ruta y Mi Perfil. Esta lista de entrada no
// sustituye los controles de propiedad del handler. Rutas nuevas requieren
// una decisión, no acceso implícito por debajo de un prefijo administrativo.
const ID = '[A-Za-z0-9_-]+'
const DETALLE = new RegExp(`^/api/embarques/${ID}$`)
const BOTELLONES = new RegExp(`^/api/embarques/${ID}/botellones$`)
const OPTIMIZAR = new RegExp(`^/api/embarques/${ID}/optimizar-orden$`)
const ENTREGA = new RegExp(`^/api/pedidos/${ID}/entrega$`)
const DEUDAS = new RegExp(`^/api/pedidos/${ID}/entrega/deudas$`)
const EXTRA = new RegExp(`^/api/pedidos/${ID}/extra-ruta/preview$`)
// #566: Mi Perfil conserva la consulta de deudas propias. El handler valida
// el vínculo userId/trabajadorId y no devuelve el origen reservado a oficina.
const DEUDA_PROPIA = new RegExp(`^/api/trabajadores/${ID}/deudas-pendientes$`)

export function accesoApiRepartidor(pathname: string, method: string): boolean {
  const path = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  // La ruta estática tiene prioridad sobre [id]; nunca tratarla como misión.
  if (path === '/api/embarques/stats') return false
  if (method === 'GET' || method === 'HEAD') {
    return ['/api/embarques', '/api/realtime', '/api/push/vapid-public-key'].includes(path)
      || DETALLE.test(path) || BOTELLONES.test(path) || OPTIMIZAR.test(path) || DEUDAS.test(path)
      || DEUDA_PROPIA.test(path)
  }
  if (method === 'POST') {
    return ['/api/pedidos/venta-libre', '/api/gps-track', '/api/push/subscribe'].includes(path)
      || ENTREGA.test(path) || EXTRA.test(path) || BOTELLONES.test(path) || OPTIMIZAR.test(path)
  }
  return method === 'DELETE' && path === '/api/push/unsubscribe'
}
