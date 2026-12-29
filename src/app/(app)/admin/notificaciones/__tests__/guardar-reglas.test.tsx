import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotificationEventType } from '@prisma/client'
import { NotificationRulesUpdateSchema } from '@/lib/validators'
import { NOTIFICATION_EVENT_META } from '@/lib/notifications/event-types'
import AdminNotificacionesClient from '../admin-notificaciones-client'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
const usuarios = [
  { id: 'persona-a', username: 'persona-a', nombre: 'Persona A', apellido: '', rol: 'ADMIN', puedeAutorizarExcepcionCredito: true },
  { id: 'persona-b', username: 'persona-b', nombre: 'Persona B', apellido: '', rol: 'ASISTENTE', puedeAutorizarExcepcionCredito: false },
  { id: 'persona-c', username: 'persona-c', nombre: 'Persona C', apellido: '', rol: 'CONTADOR', puedeAutorizarExcepcionCredito: true },
  { id: 'persona-d', username: 'persona-d', nombre: 'Persona D', apellido: '', rol: 'REPARTIDOR', puedeAutorizarExcepcionCredito: true },
]

function renderForm() {
  render(<AdminNotificacionesClient initialRules={[]} usuarios={usuarios} eventMeta={NOTIFICATION_EVENT_META} />)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Guardar reglas de notificación', () => {
  it('toda la matriz de eventos visible y configurada debe pasar el contrato de API', async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const matrix = JSON.parse(String(init.body))
      const parsed = NotificationRulesUpdateSchema.safeParse(matrix)
      return new Response('{}', { status: parsed.success ? 200 : 400 })
    })
    vi.stubGlobal('fetch', fetch)
    renderForm()

    const regla = within(screen.getByTestId('notification-rule-PEDIDO_ENTREGADO'))
    fireEvent.click(regla.getByLabelText('Persona A'))
    fireEvent.click(regla.getByLabelText('Persona B'))
    fireEvent.click(within(screen.getByTestId('notification-rule-CASO_ALTA')).getByLabelText('Activo'))
    fireEvent.click(screen.getByTestId('btn-guardar-notificaciones'))

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/notification-rules')
    const { rules } = JSON.parse(String(init.body))
    const parsed = NotificationRulesUpdateSchema.safeParse({ rules })
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true)
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Reglas de notificación guardadas'))
    expect(rules).toHaveLength(Object.keys(NOTIFICATION_EVENT_META).length)
    for (const eventType of Object.keys(NOTIFICATION_EVENT_META)) {
      expect(screen.getByTestId(`notification-rule-${eventType}`)).toBeVisible()
    }
    expect(rules.find((r: { eventType: string }) => r.eventType === 'PEDIDO_ENTREGADO')).toMatchObject({
      targetUserIds: ['persona-a', 'persona-b'],
    })
    expect(rules.find((r: { eventType: string }) => r.eventType === 'CASO_ALTA')).toMatchObject({ enabled: false })
  })
  it('preserva configuración previa para excepciones de crédito y no habilita destinatarios por defecto', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    render(<AdminNotificacionesClient initialRules={[{
      eventType: 'EXCEPCION_CREDITO_SOLICITADA', enabled: false, roles: ['CONTADOR'],
      targetUsers: [{ userId: 'persona-b' }],
    }]} usuarios={usuarios} eventMeta={NOTIFICATION_EVENT_META} />)
    const regla = within(screen.getByTestId('notification-rule-EXCEPCION_CREDITO_SOLICITADA'))
    expect(regla.getByLabelText('Activo')).not.toBeChecked()
    expect(regla.queryByLabelText('Contador')).not.toBeInTheDocument()
    expect(regla.queryByLabelText('Persona B')).not.toBeInTheDocument()
    expect(regla.getByText(/Se conservan sus preferencias/)).toBeVisible()
    fireEvent.click(screen.getByTestId('btn-guardar-notificaciones'))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const p = NotificationRulesUpdateSchema.parse(JSON.parse(String(fetch.mock.calls[0][1].body)))
    expect(p.rules.find(r => r.eventType === 'EXCEPCION_CREDITO_SOLICITADA')).toMatchObject({
      enabled: false, roles: ['CONTADOR'], targetUserIds: ['persona-b'],
    })
    expect(p.rules.filter(r => r.eventType !== 'EXCEPCION_CREDITO_SOLICITADA').every(r => !r.roles.length && !r.targetUserIds.length)).toBe(true)
  })
  it('solo ofrece autorizadores de oficina en SOLICITADA; no restringe otros eventos', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    renderForm()
    const solicitud = within(screen.getByTestId('notification-rule-EXCEPCION_CREDITO_SOLICITADA'))
    expect(solicitud.getByLabelText('Admin')).toBeVisible()
    expect(solicitud.getByLabelText('Asistente')).toBeVisible()
    expect(solicitud.queryByLabelText('Contador')).not.toBeInTheDocument()
    expect(solicitud.getByLabelText('Persona A')).toBeVisible()
    for (const nombre of ['Persona B', 'Persona C', 'Persona D'])
      expect(solicitud.queryByLabelText(nombre)).not.toBeInTheDocument()
    fireEvent.click(solicitud.getByLabelText('Persona A'))
    fireEvent.click(solicitud.getByLabelText('Asistente'))
    const resuelta = within(screen.getByTestId('notification-rule-EXCEPCION_CREDITO_RESUELTA'))
    expect(resuelta.getByLabelText('Persona D')).toBeVisible()
    const entrega = within(screen.getByTestId('notification-rule-PEDIDO_ENTREGADO'))
    expect(entrega.getByLabelText('Persona D')).toBeVisible()
    fireEvent.click(screen.getByTestId('btn-guardar-notificaciones'))
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    const reglas = NotificationRulesUpdateSchema.parse(JSON.parse(String(fetch.mock.calls[0][1].body))).rules
    expect(reglas.find(r=>r.eventType==='EXCEPCION_CREDITO_SOLICITADA')).toMatchObject({
      roles: ['ASISTENTE'], targetUserIds: ['persona-a'],
    })
  })
  it('la matriz enum/metadata coincide en ambas direcciones, sin eventos invisibles', () => {
    expect(Object.keys(NOTIFICATION_EVENT_META).sort()).toEqual(Object.values(NotificationEventType).sort())
  })
  it('rechaza eventos y roles que no existen o no están permitidos', () => {
    expect(NotificationRulesUpdateSchema.safeParse({ rules: [{ eventType: 'EVENTO_INVENTADO', enabled: true, roles: [], targetUserIds: [] }] }).success).toBe(false)
    expect(NotificationRulesUpdateSchema.safeParse({ rules: [{ eventType: 'PEDIDO_ENTREGADO', enabled: true, roles: ['REPARTIDOR'], targetUserIds: [] }] }).success).toBe(false)
  })
  it('muestra la causa por permisos y mantiene los cambios para reintentar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })))
    renderForm()
    const persona = within(screen.getByTestId('notification-rule-PEDIDO_ENTREGADO')).getByLabelText('Persona A')
    fireEvent.click(persona)
    fireEvent.click(screen.getByTestId('btn-guardar-notificaciones'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No tienes permiso para guardar las reglas.'))
    expect(persona).toBeChecked()
    expect(screen.getByTestId('btn-guardar-notificaciones')).toBeEnabled()
  })

})
