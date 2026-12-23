/** #759: identidad telefónica de la ficha, no una clave basada en el nombre. */
export function claveTelefonoCliente(raw: string): string | null {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return null
  if (/^0057\d{10}$/.test(digits)) return digits.slice(2)
  if (digits.length >= 7 && digits.length <= 10 && !digits.startsWith('57')) return `57${digits}`
  return digits
}

export class TelefonoClienteOcupadoError extends Error {
  readonly code = 'CLIENTE_TELEFONO_DUPLICADO'
  constructor(readonly existente?: { id: string; nombre: string; activo: boolean }) {
    super('Ese teléfono ya está registrado. Corrígelo o consulta la ficha existente.')
    this.name = 'TelefonoClienteOcupadoError'
  }
}

export function esTelefonoClienteOcupado(error: unknown): boolean {
  if (error instanceof TelefonoClienteOcupadoError) return true
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; message?: unknown; meta?: { target?: unknown; message?: unknown } }
  // Prisma 6 pierde nombre y mensaje de un 23505 lanzado desde trigger
  // (P2002 target=null). SQLSTATE propio conserva el marcador sin confundir
  // colisiones de offlineId/PK con teléfonos ocupados.
  return e.code === 'P0759' || /CLIENTE_TELEFONO_DUPLICADO|Cliente_telefono_unico_759|ClienteTelefonoReserva/.test(
    `${String(e.message ?? '')} ${String(e.meta?.target ?? '')} ${String(e.meta?.message ?? '')}`,
  )
}
