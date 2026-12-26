import { z } from 'zod'
import { esHoraValida } from '@/lib/pedidos-franja'

export const horaPreferidaHabitualSchema = z.string().refine(esHoraValida, 'Formato HH:mm (00:00–23:59)').optional().nullable()

export const RecurrenteCreateSchema = z.object({
  // Fase 8 (Q4): la recurrencia pertenece a UN contexto comercial concreto —
  // `clienteId` XOR `negocioId`. Regla determinista, sin fallback silencioso:
  // si el Pedido tiene negocio → contexto = Negocio; si no → Cliente.
  clienteId: z.string().min(1).optional(),
  negocioId: z.string().min(1).optional(),
  // `tipo` removido del contrato (G6, ADR-PEDIDO-ORIGEN-CANAL-001):
  // `canal` es el campo canónico. Antes el form aceptaba ambos como
  // controles independientes sin sincronizar, permitiendo combinaciones
  // contradictorias (p.ej. tipo=PUNTO + canal=DOMICILIO).
  canal: z.enum(['PUNTO', 'DOMICILIO']).default('DOMICILIO'),
  cadaNDias: z.coerce.number().int().min(1).default(7),
  proxGeneracion: z.string().datetime().optional(),
  horaPreferida: horaPreferidaHabitualSchema,
  productos: z.object({
    pacaAgua: z.coerce.number().int().min(0).optional(),
    pacaHielo: z.coerce.number().int().min(0).optional(),
    botellon: z.coerce.number().int().min(0).optional(),
    bolsaAgua: z.coerce.number().int().min(0).optional(),
    bolsaHielo: z.coerce.number().int().min(0).optional(),
  }).optional(),
  notas: z.string().max(500).optional(),
}).refine(
  // FIX MEDIUM (C-VAL-6): El cliente enforcea min 3 productos sumados,
  // pero el server aceptaba cualquier cosa. Un atacante podía crear
  // plantillas con 0 productos y nunca se generaban pedidos.
  (data) => {
    if (!data.productos) return false
    const total = (data.productos.pacaAgua || 0)
      + (data.productos.pacaHielo || 0)
      + (data.productos.botellon || 0)
      + (data.productos.bolsaAgua || 0)
      + (data.productos.bolsaHielo || 0)
    return total >= 3
  },
  { message: 'Mínimo 3 productos por entrega (suma de pacaAgua + pacaHielo + botellon + bolsaAgua + bolsaHielo)', path: ['productos'] }
).refine(
  // Q4: exactamente UNO de clienteId / negocioId.
  (data) => Boolean(data.clienteId) !== Boolean(data.negocioId),
  { message: 'Debe indicarse exactamente uno: clienteId o negocioId', path: ['clienteId'] },
)

