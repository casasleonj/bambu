import { Prisma } from '@prisma/client'
import { claveTelefonoCliente, TelefonoClienteOcupadoError } from './clientes-telefono'

type Lectura = Pick<Prisma.TransactionClient, '$queryRaw'>

/** Misma clave SQL que el guard de BD. Incluye inactivos y formatos legados. */
export async function buscarClientesPorTelefono(db: Lectura, telefono: string, excluirId?: string) {
  const clave = claveTelefonoCliente(telefono)
  if (!clave) return []
  return db.$queryRaw<Array<{ id: string; nombre: string; activo: boolean }>>(Prisma.sql`
    SELECT c.id, c.nombre, c.activo FROM "Cliente" c
    WHERE c.id <> 'CONSUMIDOR_FINAL'
      AND (${excluirId ?? null}::text IS NULL OR c.id <> ${excluirId ?? null})
      AND (public.cliente_telefono_clave_759(c.telefono) = ${clave}
        OR EXISTS (SELECT 1 FROM "ContactoCliente" cc WHERE cc."clienteId"=c.id
          AND public.cliente_telefono_clave_759(cc.telefono)=${clave}))
    ORDER BY c."createdAt", c.id LIMIT 2
  `)
}

export async function exigirTelefonoClienteDisponible(db: Lectura, telefono: string, excluirId?: string) {
  const encontrados = await buscarClientesPorTelefono(db, telefono, excluirId)
  if (encontrados.length) throw new TelefonoClienteOcupadoError(encontrados.length === 1 ? encontrados[0] : undefined)
}
