import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    notificationRule: { findUnique: vi.fn() },
    user: { findMany: vi.fn() },
  },
}))

import { prisma } from '@/lib/prisma'
import { resolveRecipients } from '../resolve-recipients'

const mockPrisma = prisma as unknown as {
  notificationRule: { findUnique: ReturnType<typeof vi.fn> }
  user: { findMany: ReturnType<typeof vi.fn> }
}

describe('resolveRecipients', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('retorna [] si no hay regla configurada', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce(null)
    const result = await resolveRecipients('CLIENTE_CREADO')
    expect(result).toEqual([])
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
  })

  it('retorna [] si la regla existe pero está deshabilitada', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: false,
      roles: ['ADMIN'],
      targetUsers: [],
    })
    const result = await resolveRecipients('CLIENTE_CREADO')
    expect(result).toEqual([])
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
  })

  it('retorna [] si la regla está habilitada pero sin roles ni usuarios', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true,
      roles: [],
      targetUsers: [],
    })
    const result = await resolveRecipients('CLIENTE_CREADO')
    expect(result).toEqual([])
  })

  it('resuelve destinatarios por rol', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true,
      roles: ['ADMIN', 'ASISTENTE'],
      targetUsers: [],
    })
    mockPrisma.user.findMany.mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }])

    const result = await resolveRecipients('PEDIDO_CREADO')

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { rol: { in: ['ADMIN', 'ASISTENTE'] }, activo: true },
      select: { id: true },
    })
    expect(result.sort()).toEqual(['u1', 'u2'])
  })

  it('resuelve destinatarios por usuario específico, excluyendo inactivos', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true,
      roles: [],
      targetUsers: [
        { user: { id: 'u3', activo: true } },
        { user: { id: 'u4', activo: false } },
      ],
    })

    const result = await resolveRecipients('FIADO_GENERADO')

    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    expect(result).toEqual(['u3'])
  })

  it('une roles + usuarios específicos, dedupeando', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true,
      roles: ['ADMIN'],
      targetUsers: [{ user: { id: 'u1', activo: true } }, { user: { id: 'u5', activo: true } }],
    })
    mockPrisma.user.findMany.mockResolvedValueOnce([{ id: 'u1' }])

    const result = await resolveRecipients('ABONO_APLICADO')

    expect(result.sort()).toEqual(['u1', 'u5'])
  })
  it('SOLICITADA aplica el permiso actual a roles e IDs explícitos ya guardados', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true, roles: ['ADMIN','ASISTENTE','CONTADOR'],
      targetUsers: [
        { user: { id: 'autorizado', activo: true } },
        { user: { id: 'repartidor', activo: true } },
        { user: { id: 'revocado', activo: true } },
        { user: { id: 'inactivo', activo: false } },
      ],
    })
    mockPrisma.user.findMany.mockResolvedValueOnce([{ id: 'autorizado' }, { id: 'asistente-autorizado' }])
    expect(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA')).toEqual(['autorizado','asistente-autorizado'])
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: {
        activo: true, rol: { in: ['ADMIN','ASISTENTE'] }, puedeAutorizarExcepcionCredito: true,
        OR: [
          { rol: { in: ['ADMIN','ASISTENTE'] } },
          { id: { in: ['autorizado','repartidor','revocado','inactivo'] } },
        ],
      },
      select: { id: true },
    })
  })

  it('SOLICITADA sin destinatarios elegibles no envía ni amplía un rol legado', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true, roles: ['CONTADOR'], targetUsers: [],
    })
    expect(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA')).toEqual([])
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true, roles: [], targetUsers: [{ user: { id: 'repartidor', activo: true } }],
    })
    mockPrisma.user.findMany.mockResolvedValueOnce([])
    expect(await resolveRecipients('EXCEPCION_CREDITO_SOLICITADA')).toEqual([])
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { activo: true, rol: { in:['ADMIN','ASISTENTE'] }, puedeAutorizarExcepcionCredito: true,
        OR: [{ id: { in:['repartidor'] } }] },
      select: { id:true },
    })
  })

  it('RESUELTA conserva su tratamiento genérico y el destinatario explícito existente', async () => {
    mockPrisma.notificationRule.findUnique.mockResolvedValueOnce({
      enabled: true, roles: [], targetUsers: [{ user: { id: 'solicitante', activo: true } }],
    })
    expect(await resolveRecipients('EXCEPCION_CREDITO_RESUELTA')).toEqual(['solicitante'])
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
  })

})
