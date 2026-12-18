import { pickCoords } from './geo/pedido-coords'
import { pickDireccionTexto } from './geo/pedido-direccion'
/** #759. Mantenimiento explícito; sin endpoint ni ejecución automática. */
import { createHash } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { claveTelefonoCliente } from './clientes-telefono'

export const ManifestoUnificacionSchema = z.object({
  operacionId: z.string().uuid(),
  autorId: z.string().min(1),
  motivo: z.string().trim().min(12).max(450),
  pares: z.array(z.object({
    origenId: z.string().min(1), destinoId: z.string().min(1),
    huella: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    conservarDestino: z.array(z.string()).default([]),
  }).strict()).min(1).max(30),
}).strict()
export type ManifestoUnificacion = z.infer<typeof ManifestoUnificacionSchema>
type Tx = Prisma.TransactionClient
const tablas = ['Abono', 'Caso', 'ContactoCliente', 'DevolucionSaldoFavor', 'Factura', 'IngresoSaldoFavor', 'Negocio',
  'ObligacionPendiente', 'Pedido', 'PedidoExcepcionCredito', 'PlantillaRecurrente', 'ReceivableEntry', 'ResponsibilityCase', 'Sustitucion',
  'PedidoSaldoFavorMovimiento', 'PlanParada'] as const
const camposPerfil = ['direccion', 'barrio', 'barrioId', 'referencia', 'linkUbicacion', 'lat', 'lng', 'preciosEspeciales',
  'rutaId', 'frecuencia', 'cadaNDias', 'habAgua', 'habHielo', 'habBotellon', 'habBolsaAgua', 'habBolsaHielo',
  'negocioDefaultId', 'limitePedidosFiados', 'bloqueado', 'verificado'] as const
function sqlTabla(nombre: string) {
  if (![...tablas, 'Cliente', 'Pago', 'PedidoItem', 'Historial', 'ClienteUnificacion', 'ClienteTelefonoReserva', 'User'].includes(nombre)) throw new Error('Tabla no contemplada: reabrir inventario #759')
  return Prisma.raw(`public."${nombre}"`)
}
async function corte(tx: Tx, ids: string[]) {
  const perfiles = await tx.cliente.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } })
  const relaciones: Record<string, string> = {}
  for (const tabla of tablas) {
    const [r] = await tx.$queryRaw<Array<{ datos: string }>>(Prisma.sql`
      SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb)::text AS datos
      FROM ${sqlTabla(tabla)} t WHERE t."clienteId" IN (${Prisma.join(ids)})`)
    relaciones[tabla] = r.datos
  }
  for (const tabla of ['Pago', 'PedidoItem']) {
    const [r] = await tx.$queryRaw<Array<{ datos: string }>>(Prisma.sql`
      SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb)::text AS datos
      FROM ${sqlTabla(tabla)} t JOIN public."Pedido" p ON p.id=t."pedidoId"
      WHERE p."clienteId" IN (${Prisma.join(ids)})`)
    relaciones[tabla] = r.datos
  }
  const huella = createHash('sha256').update(JSON.stringify({ perfiles, relaciones })).digest('hex')
  return { perfiles, relaciones, huella }
}
async function verificarCatalogo(tx: Tx) {
  const refs = await tx.$queryRaw<Array<{ tabla: string; columna: string }>>`
    SELECT t.relname AS tabla,a.attname AS columna FROM pg_constraint fk
    JOIN pg_class t ON t.oid=fk.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=ANY(fk.conkey)
    WHERE fk.contype='f' AND fk.confrelid='public."Cliente"'::regclass AND n.nspname='public'`
  if (refs.some(r => r.tabla !== 'ClienteUnificacion' && (!tablas.includes(r.tabla as typeof tablas[number]) || r.columna !== 'clienteId'))) {
    throw new Error('Hay relaciones nuevas sin revisar. Se abortó la unificación.')
  }
}

/**
 * Simula por defecto. Aplicar exige el corte aprobado de CADA par. Ningún ID
 * se elige por antigüedad/volumen/nombre. El resultado de simulación es privado.
 * El origen se retira sin DELETE: conserva perfil, offlineId y prueba histórica.
 */
export async function unificarClientesAdmin(db: PrismaClient, entrada: ManifestoUnificacion, aplicar = false) {
  const m = ManifestoUnificacionSchema.parse(entrada)
  const origenes = m.pares.map(p => p.origenId), destinos = m.pares.map(p => p.destinoId)
  if (new Set(origenes).size !== origenes.length || origenes.some(id => destinos.includes(id)) || [...origenes, ...destinos].includes('CONSUMIDOR_FINAL')) {
    throw new Error('No se permiten ciclos, cadenas, orígenes repetidos ni Consumidor Final.')
  }
  // Un destino por operación simplifica la aprobación y el corte: cada grupo
  // completo se trata en una operación distinta, sin superponer fotografías.
  if (new Set(destinos).size !== destinos.length) throw new Error('Unifica un par por destino y vuelve a obtener el corte antes del siguiente.')
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='3000ms'")
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout='20000ms'")
    if (aplicar) {
      // Ventana administrativa corta. Los locks de tabla bloquean también
      // pagos a un Pedido existente, que FOR UPDATE de Cliente NO protege.
      // Orden único y timeout: ante contención se revierte, no se fuerza.
      for (const tabla of ['Cliente', ...tablas, 'Pago', 'PedidoItem', 'Historial', 'ClienteUnificacion', 'ClienteTelefonoReserva', 'User'].sort()) {
        await tx.$executeRaw(Prisma.sql`LOCK TABLE ${sqlTabla(tabla)} IN SHARE ROW EXCLUSIVE MODE`)
      }
    }
    const autor = await tx.user.findUnique({ where: { id: m.autorId }, select: { rol: true, activo: true } })
    if (!autor?.activo || autor.rol !== 'ADMIN') throw new Error('Se requiere un administrador activo verificado en la base.')
    await verificarCatalogo(tx)
    const resultados = []
    for (const par of m.pares) {
      const anterior = await tx.clienteUnificacion.findUnique({ where: { origenId: par.origenId } })
      if (anterior) {
        if (anterior.operacionId !== m.operacionId || anterior.destinoId !== par.destinoId || anterior.autorId !== m.autorId || anterior.motivo !== m.motivo) throw new Error('El origen ya pertenece a otra operación.')
        resultados.push({ origenId: par.origenId, destinoId: par.destinoId, estado: 'YA_APLICADO' as const, huella: null, conflictos: [] as string[] })
        continue
      }
      if (await tx.clienteUnificacion.count({ where: { OR: [{ destinoId: par.origenId }, { origenId: par.destinoId }] } })) throw new Error('La operación formaría una cadena de equivalencias no admitida.')
      const c = await corte(tx, [par.origenId, par.destinoId])
      const origen = c.perfiles.find(p => p.id === par.origenId), destino = c.perfiles.find(p => p.id === par.destinoId)
      if (!origen || !destino?.activo) throw new Error('Falta una ficha o el destino está inactivo.')
      const clave = claveTelefonoCliente(origen.telefono)
      if (!clave || clave !== claveTelefonoCliente(destino.telefono)) throw new Error('Los teléfonos principales no corresponden al mismo grupo.')
      const conflictos = camposPerfil.filter(k => String(origen[k] ?? '') !== String(destino[k] ?? ''))
      if (par.conservarDestino.some(k => !camposPerfil.includes(k as typeof camposPerfil[number]))) throw new Error('Campo de perfil no admitido.')
      const faltantes = conflictos.filter(k => !par.conservarDestino.includes(k))
      const plantillas = await tx.plantillaRecurrente.count({ where: { clienteId: { in: [origen.id, destino.id] } } })
      if (plantillas > 1) throw new Error('Existen dos plantillas recurrentes. Resolverlas explícitamente antes de unificar.')
      if (!aplicar) {
        resultados.push({ origenId: origen.id, destinoId: destino.id, estado: 'SIMULADO' as const, huella: c.huella, conflictos: faltantes })
        continue
      }
      if (!par.huella || par.huella !== c.huella) throw new Error('El corte cambió o no fue aprobado. Genera y revisa otra simulación.')
      if (faltantes.length) throw new Error('Hay decisiones de perfil sin aprobar. Se revierte toda la operación.')
      // No inventar un destino cuando la falta de datos del origen haría que
      // el fallback pasara a la ubicación del titular conservado.
      const pedidos = await tx.pedido.findMany({ where: { clienteId: origen.id }, include: { negocio: true } })
      for (const p of pedidos) {
        const direccion = pickDireccionTexto({ overrideDireccion: p.direccionEntrega, overrideBarrio: p.barrioEntrega, negocio: p.negocio, cliente: origen })
        const futura = pickDireccionTexto({ overrideDireccion: p.direccionEntrega, overrideBarrio: p.barrioEntrega, negocio: p.negocio, cliente: destino })
        const posicion = { lat: p.entregaLat, lng: p.entregaLng }
        const coords = pickCoords({ pedido: posicion, negocio: p.negocio, cliente: origen })
        const despues = pickCoords({ pedido: posicion, negocio: p.negocio, cliente: destino })
        const cambiaTexto = direccion.direccion !== futura.direccion || direccion.barrio !== futura.barrio
        const cambiaCoords = coords?.lat !== despues?.lat || coords?.lng !== despues?.lng
        if (cambiaTexto && !direccion.direccion && !direccion.barrio) throw new Error('Un destino sin texto requiere conciliación previa; no se inventará dirección.')
        if (cambiaCoords && !coords) throw new Error('Un destino sin coordenadas requiere conciliación previa; no se inventará ubicación.')
        if (cambiaCoords && !p.negocio && origen.linkUbicacion) throw new Error('Conciliar el enlace del destino antes de sustituirlo por un pin; no se supondrá equivalencia.')
        if (!p.negocio && !coords && origen.linkUbicacion !== destino.linkUbicacion) throw new Error('Un enlace de destino distinto requiere conciliación previa.')
        if (cambiaTexto || cambiaCoords) await tx.pedido.update({ where: { id: p.id }, data: {
          ...(cambiaTexto ? { direccionEntrega: direccion.direccion || null, barrioEntrega: direccion.barrio || null } : {}),
          ...(cambiaCoords ? { entregaLat: coords?.lat, entregaLng: coords?.lng } : {}),
        } })
      }
      // Conservar el fallback efectivo del negocio como una pareja coherente:
      // nunca mezclar una latitud suelta con la longitud de otra fuente.
      const negocios = await tx.negocio.findMany({ where: { clienteId: origen.id } })
      for (const n of negocios) {
        const direccion = pickDireccionTexto({ negocio: n, cliente: origen })
        const futura = pickDireccionTexto({ negocio: n, cliente: destino })
        const coords = pickCoords({ negocio: n, cliente: origen })
        const despues = pickCoords({ negocio: n, cliente: destino })
        const cambiaTexto = direccion.direccion !== futura.direccion || direccion.barrio !== futura.barrio
        const cambiaCoords = coords?.lat !== despues?.lat || coords?.lng !== despues?.lng
        if (cambiaTexto && !direccion.direccion && !direccion.barrio) throw new Error('Un negocio sin dirección requiere conciliación previa.')
        if (cambiaCoords && !coords) throw new Error('Un negocio sin ubicación requiere conciliación previa.')
        if (n.preciosEspeciales === null && origen.preciosEspeciales !== destino.preciosEspeciales) throw new Error('Conciliar la herencia de precios del negocio antes de unificar; no se fijará un override silencioso.')
        if (cambiaTexto || cambiaCoords) await tx.negocio.update({ where: { id: n.id }, data: {
          ...(cambiaTexto ? { direccion: direccion.direccion || null, barrio: direccion.barrio || null,
            barrioId: direccion.fuente === 'cliente' ? origen.barrioId : n.barrioId } : {}),
          ...(cambiaCoords ? { lat: coords?.lat, lng: coords?.lng } : {}),
        } })
      }
      // Nunca desactivar triggers ni descartar un contacto en conflicto.
      // Toda constraint desconocida provoca rollback, también en tablas de dinero.
      for (const tabla of tablas) {
        await tx.$executeRaw(Prisma.sql`UPDATE ${sqlTabla(tabla)} SET "clienteId"=${destino.id} WHERE "clienteId"=${origen.id}`)
      }
      for (const tabla of tablas) {
        const [r] = await tx.$queryRaw<Array<{ cantidad: bigint }>>(Prisma.sql`SELECT count(*) AS cantidad FROM ${sqlTabla(tabla)} WHERE "clienteId"=${origen.id}`)
        if (r.cantidad !== BigInt(0)) throw new Error('Quedaron referencias sin transferir. Se revierte todo.')
      }
      const credito = origen.saldoFavor.add(destino.saldoFavor)
      if (credito.isNegative()) throw new Error('Saldo a favor inválido: conciliar antes de unificar.')
      await tx.cliente.update({ where: { id: destino.id }, data: { saldoFavor: credito, reclamaciones: { increment: origen.reclamaciones } } })
      await tx.cliente.update({ where: { id: origen.id }, data: { activo: false, telefono: '', saldoFavor: 0, negocioDefaultId: null } })
      await tx.clienteUnificacion.create({ data: { origenId: origen.id, destinoId: destino.id, offlineIdOrigen: origen.offlineId,
        operacionId: m.operacionId, motivo: m.motivo, autorId: m.autorId,
        perfilOrigen: JSON.parse(JSON.stringify(origen)) as Prisma.InputJsonValue, relaciones: c.relaciones } })
      resultados.push({ origenId: origen.id, destinoId: destino.id, estado: 'APLICADO' as const, huella: c.huella, conflictos: [] as string[] })
    }
    return resultados
  }, { isolationLevel: aplicar ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 })
}

/** Contract final explícito: nunca ejecutar mientras quede un grupo legado. */
export async function finalizarTelefonoUnicoAdmin(db: PrismaClient, autorId: string) {
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='3000ms'")
    await tx.$executeRaw`LOCK TABLE public."Cliente" IN SHARE ROW EXCLUSIVE MODE`
    const autor = await tx.user.findUnique({ where: { id: autorId }, select: { rol: true, activo: true } })
    if (!autor?.activo || autor.rol !== 'ADMIN') throw new Error('Se requiere un administrador activo.')
    const duplicados = await tx.$queryRaw<Array<{ cantidad: bigint }>>`
      SELECT count(*) AS cantidad FROM public."Cliente"
      WHERE id<>'CONSUMIDOR_FINAL' AND public.cliente_telefono_clave_759(telefono) IS NOT NULL
      GROUP BY public.cliente_telefono_clave_759(telefono) HAVING count(*)>1 LIMIT 1`
    if (duplicados.length) throw new Error('Todavía hay teléfonos duplicados; no se puede finalizar #759.')
    await tx.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Cliente_telefono_unico_759" ON public."Cliente"(public.cliente_telefono_clave_759(telefono)) WHERE id<>\'CONSUMIDOR_FINAL\' AND public.cliente_telefono_clave_759(telefono) IS NOT NULL')
    const [indice] = await tx.$queryRaw<Array<{ indisunique: boolean; indisvalid: boolean; columnas: number; expresion: string | null; predicado: string | null }>>`
      SELECT i.indisunique,i.indisvalid,i.indnkeyatts AS columnas,
        pg_get_expr(i.indexprs,i.indrelid) AS expresion,pg_get_expr(i.indpred,i.indrelid) AS predicado
      FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
      WHERE c.oid=to_regclass('public."Cliente_telefono_unico_759"') AND i.indrelid='public."Cliente"'::regclass`
    const expresion = indice?.expresion?.replaceAll('public.', '')
    const predicado = indice?.predicado?.replaceAll('public.', '')
    if (!indice?.indisunique || !indice.indisvalid || indice.columnas !== 1 || expresion !== 'cliente_telefono_clave_759(telefono)'
      || predicado !== "((id <> 'CONSUMIDOR_FINAL'::text) AND (cliente_telefono_clave_759(telefono) IS NOT NULL))") {
      throw new Error('El índice final no protege exactamente el teléfono normalizado. Revisa el DDL antes de continuar.')
    }
    return { estado: 'INDICE_UNICO_VERIFICADO' as const }
  }, { timeout: 30000 })
}
