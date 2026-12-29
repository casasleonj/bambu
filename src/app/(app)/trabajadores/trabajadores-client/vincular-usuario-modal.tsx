import { useEffect, useState } from 'react'
import { trabajadorAptoReparto } from '@/lib/trabajador-reparto'
import { Modal } from '@/components/modal'
import type { Trabajador } from './types'
import { rolLabels } from './types'
import type { AdminUser } from '@/app/(app)/admin/usuarios/admin-usuarios-client/types'
import { ROL_LABELS } from '@/app/(app)/admin/usuarios/admin-usuarios-client/types'
import { esUsuarioSistema } from '@/lib/usuario-sistema'
import { isLoginCapableRole } from '@/lib/session-limits'

export function VincularUsuarioModal({ trabajador, onClose, onSaved }: {
  trabajador: Trabajador; onClose: () => void; onSaved: () => void
}) {
  const [usuarios, setUsuarios] = useState<AdminUser[]>([])
  const [usuarioId, setUsuarioId] = useState('')
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'error'>('cargando')
  const [intento, setIntento] = useState(0)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')
  const [conflictoTrabajador, setConflictoTrabajador] = useState(false)
  function actualizar() { setEstado('cargando'); setUsuarioId(''); setIntento(i => i + 1) }

  useEffect(() => {
    const abort = new AbortController()
    void fetch('/api/users?activo=true', { cache: 'no-store', signal: abort.signal }).then(async res => {
      const data = await res.json()
      if (!res.ok || !Array.isArray(data.users)) throw new Error('Catálogo incompleto')
      if (!abort.signal.aborted) { setUsuarios(data.users); setEstado('listo') }
    }).catch(() => { if (!abort.signal.aborted) setEstado('error') })
    return () => abort.abort()
  }, [intento])

  const opciones = usuarios.filter(u => u.activo && isLoginCapableRole(u.rol) && !u.trabajador && !esUsuarioSistema(u.username) && (u.rol !== 'REPARTIDOR' || trabajadorAptoReparto(trabajador)))
  const seleccionado = opciones.find(u => u.id === usuarioId)
  async function guardar(e: React.FormEvent) {
    e.preventDefault()
    if (!seleccionado || guardando || estado !== 'listo' || conflictoTrabajador) return
    setGuardando(true); setError('')
    try {
      const res = await fetch(`/api/trabajadores/${trabajador.id}/vincular-usuario`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuarioId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error?.message ?? 'No se pudo vincular.')
        if (res.status === 409 || res.status === 404) {
          actualizar()
          if (['TRABAJADOR_OCUPADO', 'TRABAJADOR_INACTIVO', 'EMBARQUE_ACTIVO', 'VINCULO_CONFLICTO', 'TRABAJADOR_NO_ENCONTRADO', 'REPARTIDOR_NO_ELEGIBLE', 'REPARTIDOR_SIN_MOTO'].includes(data.error?.code)) {
            setConflictoTrabajador(true); onSaved()
          }
        }
        return
      }
      onSaved(); onClose()
    } catch { setError('Error de conexión. Vuelve a intentar.') }
    finally { setGuardando(false) }
  }
  return <Modal open onClose={guardando ? () => {} : onClose} className="bg-white rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
    <h2 className="text-xl font-bold mb-4">Vincular usuario</h2>
    <p className="font-semibold">{trabajador.nombre} · {rolLabels[trabajador.rol] ?? trabajador.rol}</p>
    <p className="text-sm text-gray-500 mb-4">Activo{trabajador.usaMoto ? ' · Usa moto' : ''}</p>
    {error && <p role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm mb-4">{error}</p>}
    <form onSubmit={guardar} className="space-y-4">
      <div>
        <label htmlFor="trabajador-usuario" className="block text-sm font-medium mb-1">Usuario existente</label>
        <select id="trabajador-usuario" className="min-h-11 w-full px-3 py-2 border border-gray-300 rounded-lg" value={usuarioId}
          disabled={estado !== 'listo' || guardando || conflictoTrabajador} onChange={e => setUsuarioId(e.target.value)}>
          <option value="">{estado === 'cargando' ? 'Cargando usuarios…' : 'Seleccionar usuario…'}</option>
          {opciones.map(u => <option key={u.id} value={u.id}>{u.username} · {ROL_LABELS[u.rol] ?? u.rol}</option>)}
        </select>
        {seleccionado && <p className="mt-1 text-xs text-gray-500">{[seleccionado.nombre, seleccionado.apellido].filter(Boolean).join(' ')} · Activo. Se vincula al guardar.</p>}
        {estado === 'listo' && opciones.length === 0 && <p className="mt-1 text-xs text-gray-500">No hay usuarios disponibles para vincular.</p>}
        {estado === 'error' && <p className="mt-1 text-xs text-red-700">No se pudo cargar la lista. <button type="button" onClick={actualizar} className="min-h-11 underline">Actualizar</button></p>}
      </div>
      <div className="flex gap-3 pt-4">
        <button type="button" onClick={onClose} disabled={guardando} className="flex-1 min-h-11 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50">Cancelar</button>
        <button type="submit" disabled={!seleccionado || guardando || estado !== 'listo' || conflictoTrabajador} className="flex-1 min-h-11 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">{guardando ? 'Guardando...' : 'Vincular'}</button>
      </div>
    </form>
  </Modal>
}
