/**
 * #1056: deja el usuario que hace el cambio en la transacción (`app.user_id`) para que el
 * diario de versiones de tarifa (trigger de la base) lo registre. La función vive en
 * `usuario-transaccion` porque #1222 la reutiliza para «quién registró» cada cobro.
 */
export { fijarUsuarioDeCambio } from './usuario-transaccion'
