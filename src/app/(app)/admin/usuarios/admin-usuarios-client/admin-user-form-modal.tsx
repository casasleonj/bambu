import { useState } from 'react'
import { trabajadorAptoReparto } from '@/lib/trabajador-reparto'
import { Modal } from '@/components/modal'
import type { AdminUser, CatalogoVinculo } from './types'
import { rolLabels } from '@/app/(app)/trabajadores/trabajadores-client/types'
import { rolPuedeAutorizar, MENSAJES_AUTORIZADOR } from '@/lib/autorizador-credito'
import { rolPuedeConfirmarPagos } from '@/lib/confirmador-roles'
import { useConfirm } from '@/components/confirm-modal'
import { usePuedeModificarPrecios } from '@/hooks/use-puede-modificar-precios'

const ROL_OPTIONS = ['ADMIN', 'ASISTENTE', 'CONTADOR', 'REPARTIDOR', 'SELLADOR']
const ROL_LABELS: Record<string, string> = {
  ADMIN: 'Admin',
  ASISTENTE: 'Asistente',
  CONTADOR: 'Contador',
  REPARTIDOR: 'Repartidor',
  SELLADOR: 'Sellador',
}

export function AdminUserFormModal({
  open,
  onClose,
  onSaved,
  user,
  otrosAutorizadores,
  catalogoVinculo,
  onActualizarCatalogo,
}: {
  open: boolean
  onClose: () => void
  onSaved: () => void
  user: AdminUser | null
  /** otras personas activas con el permiso de autorizar excepciones de crédito (sin contar a esta). */
  otrosAutorizadores: number
  catalogoVinculo?: CatalogoVinculo
  onActualizarCatalogo?: () => void
}) {
  const [isCreate, setIsCreate] = useState(false)
  const [nombre, setNombre] = useState('')
  const [apellido, setApellido] = useState('')
  const [username, setUsername] = useState('')
  const [rol, setRol] = useState('ASISTENTE')
  const [activo, setActivo] = useState(true)
  const [puedeAutorizar, setPuedeAutorizar] = useState(false)
  const [puedeAutorizarReduccion, setPuedeAutorizarReduccion] = useState(false)
  const [puedeConfirmar, setPuedeConfirmar] = useState(false)
  const [puedeModificarPrecios, setPuedeModificarPrecios] = useState(false)
  // #1057: solo quien ya tiene el permiso de precios puede darlo o quitarlo (el servidor lo vuelve a exigir).
  const quienMiraPuede = usePuedeModificarPrecios()
  const { confirm, modal: confirmModal } = useConfirm()
  const [password, setPassword] = useState('')
  const [trabajadorId, setTrabajadorId] = useState('')
  const [vinculoBloqueado, setVinculoBloqueado] = useState(false)
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [prevUser, setPrevUser] = useState(user)
  const [prevOpen, setPrevOpen] = useState(open)

  // Reinicia el form cuando cambia el usuario a editar o se reabre el modal.
  // Se hace durante el render (no en un efecto) para evitar setState
  // síncrono en efecto — ver https://react.dev/learn/you-might-not-need-an-effect
  if (user !== prevUser || open !== prevOpen) {
    setPrevUser(user)
    setPrevOpen(open)
    if (!user) {
      setIsCreate(true)
      setNombre('')
      setApellido('')
      setUsername('')
      setRol('ASISTENTE')
      setActivo(true)
      setPuedeAutorizar(false)
      setPuedeAutorizarReduccion(false)
      setPuedeConfirmar(false)
      setPuedeModificarPrecios(false)
      setPassword('')
    } else {
      setIsCreate(false)
      setNombre(user.nombre)
      setApellido(user.apellido)
      setUsername(user.username)
      setRol(user.rol)
      setActivo(user.activo)
      setPuedeAutorizar(user.puedeAutorizarExcepcionCredito === true)
      setPuedeAutorizarReduccion(user.puedeAutorizarReduccionComercial === true)
      setPuedeConfirmar(user.puedeConfirmarPagos === true)
      setPuedeModificarPrecios(user.puedeModificarPrecios === true)
      setPassword('')
    }
    setFormError('')
    setTrabajadorId('')
    setVinculoBloqueado(false)
  }

  const cuentaEstable = isCreate || Boolean(user?.activo && activo && rol === user.rol)
  const opcionesVinculo = (catalogoVinculo?.datos ?? []).filter(t => t.activo && t.userId === null && (rol !== 'REPARTIDOR' || trabajadorAptoReparto(t)))
  const seleccionado = opcionesVinculo.find(t => t.id === trabajadorId)
  const vinculoInvalido = Boolean(trabajadorId && (!seleccionado || !activo || !cuentaEstable))

  function tratarErrorVinculo(code: string | undefined) {
    if (code && ['TRABAJADOR_OCUPADO', 'USUARIO_OCUPADO', 'TRABAJADOR_INACTIVO', 'VINCULO_CONFLICTO', 'TRABAJADOR_NO_ENCONTRADO', 'EMBARQUE_ACTIVO', 'REPARTIDOR_SIN_MOTO', 'REPARTIDOR_NO_ELEGIBLE', 'USUARIO_NO_ELEGIBLE', 'USUARIO_NO_ENCONTRADO', 'VINCULO_REQUIERE_CUENTA_ESTABLE'].includes(code)) {
      setTrabajadorId('')
      if (code === 'USUARIO_OCUPADO') setVinculoBloqueado(true)
      onActualizarCatalogo?.()
    }
  }

  const esUltimoAutorizador =
    !!user &&
    user.activo &&
    user.puedeAutorizarExcepcionCredito === true &&
    rolPuedeAutorizar(user.rol) &&
    otrosAutorizadores === 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (vinculoInvalido || submitting) return
    setFormError('')
    setSubmitting(true)

    try {
      if (isCreate) {
        if (!password) {
          setFormError('Contraseña requerida para crear usuario')
          setSubmitting(false)
          return
        }
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, rol, password, nombre, apellido, ...(trabajadorId ? { trabajadorId } : {}) }),
        })
        if (res.ok) {
          onSaved()
          onClose()
        } else {
          const data = await res.json().catch(() => ({}))
          setFormError(data.error?.formErrors?.[0] || data.error?.message || 'Error al crear usuario')
          tratarErrorVinculo(data.error?.code)
        }
      } else {
        const body: Record<string, unknown> = {}
        if (nombre !== user!.nombre) body.nombre = nombre
        if (apellido !== user!.apellido) body.apellido = apellido
        if (username !== user!.username) body.username = username
        if (rol !== user!.rol) body.rol = rol
        if (activo !== user!.activo) body.activo = activo
        const puedeFinal = rolPuedeAutorizar(rol) && puedeAutorizar
        if (puedeFinal !== (user!.puedeAutorizarExcepcionCredito === true) && rolPuedeAutorizar(rol)) {
          body.puedeAutorizarExcepcionCredito = puedeFinal
        }
        const reduccionFinal = rolPuedeAutorizar(rol) && puedeAutorizarReduccion
        if (reduccionFinal !== (user!.puedeAutorizarReduccionComercial === true) && rolPuedeAutorizar(rol)) {
          body.puedeAutorizarReduccionComercial = reduccionFinal
        }
        const confirmarFinal = rolPuedeConfirmarPagos(rol) && puedeConfirmar
        if (confirmarFinal !== (user!.puedeConfirmarPagos === true) && rolPuedeConfirmarPagos(rol)) {
          body.puedeConfirmarPagos = confirmarFinal
        }
        const rolRecibePrecios = rol === 'ADMIN' || rol === 'ASISTENTE'
        const preciosFinal = rolRecibePrecios && puedeModificarPrecios
        if (preciosFinal !== (user!.puedeModificarPrecios === true)) {
          const ok = await confirm({
            title: preciosFinal ? '¿Dar el permiso de modificar precios?' : '¿Quitar el permiso de modificar precios?',
            message: preciosFinal
              ? 'Esta persona podrá poner y corregir precios a mano. Queda registrado quién lo dio y cuándo.'
              : 'Esta persona ya no podrá poner ni corregir precios a mano. Queda registrado quién lo quitó y cuándo.',
            confirmLabel: preciosFinal ? 'Dar permiso' : 'Quitar permiso',
          })
          if (!ok) {
            setSubmitting(false)
            return
          }
          body.puedeModificarPrecios = preciosFinal
        }
        if (password) body.password = password
        if (trabajadorId && !user?.trabajador) body.trabajadorId = trabajadorId

        if (Object.keys(body).length === 0) {
          setFormError('No hay cambios para guardar')
          setSubmitting(false)
          return
        }

        const res = await fetch(`/api/users/${user!.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (res.ok) {
          onSaved()
          onClose()
        } else {
          const data = await res.json().catch(() => ({}))
          setFormError(data.error?.formErrors?.[0] || data.error?.message || 'Error al actualizar usuario')
          tratarErrorVinculo(data.error?.code)
        }
      }
    } catch {
      setFormError('Error de conexión al guardar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
    <Modal open={open} onClose={onClose} className="bg-white rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
      <h2 className="text-xl font-bold mb-4">{isCreate ? 'Nuevo Usuario' : 'Editar Usuario'}</h2>
      {formError && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm mb-4">
          {formError}
        </div>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="user-nombre" className="block text-sm font-medium mb-1">Nombre *</label>
            <input
              id="user-nombre"
              type="text"
              required
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="user-apellido" className="block text-sm font-medium mb-1">Apellido</label>
            <input
              id="user-apellido"
              type="text"
              value={apellido}
              onChange={(e) => setApellido(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            />
          </div>
        </div>

        <div>
          <label htmlFor="user-username" className="block text-sm font-medium mb-1">Usuario (login) *</label>
          <input
            id="user-username"
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          />
        </div>

        <div>
          <label htmlFor="user-rol" className="block text-sm font-medium mb-1">Rol</label>
          <select
            id="user-rol"
            required
            value={rol}
            onChange={(e) => { setRol(e.target.value); setTrabajadorId('') }}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          >
            {ROL_OPTIONS.map(r => (
              <option key={r} value={r}>{ROL_LABELS[r]}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1" data-testid="vinculo-trabajador-usuario">
          {user?.trabajador ? (
            <>
              <p className="text-sm font-medium">Trabajador vinculado</p>
              <p className="text-sm font-semibold">{user.trabajador.nombre} · {rolLabels[user.trabajador.rol] ?? user.trabajador.rol}</p>
              <p className="text-xs text-gray-500">{user.trabajador.activo ? 'Activo' : 'Inactivo'}{user.trabajador.usaMoto ? ' · Usa moto' : ''} · Vinculado</p>
              <p className="text-xs text-gray-500">Este vínculo no se puede cambiar desde aquí.</p>
              {rol === 'REPARTIDOR' && !trabajadorAptoReparto(user.trabajador) && <p className="text-xs text-amber-700">El trabajador no está habilitado para reparto.</p>}
            </>
          ) : (
            <>
              <label htmlFor="user-trabajador" className="block text-sm font-medium">Trabajador vinculado</label>
              <select id="user-trabajador" className="min-h-11 w-full px-3 py-2 border border-gray-300 rounded-lg"
                value={trabajadorId} disabled={!activo || !cuentaEstable || catalogoVinculo?.estado !== 'listo' || submitting || vinculoBloqueado}
                onChange={(e) => setTrabajadorId(e.target.value)}>
                <option value="">{catalogoVinculo?.estado === 'cargando' ? 'Cargando trabajadores…' : 'Seleccionar trabajador…'}</option>
                {opcionesVinculo.map(t => <option key={t.id} value={t.id}>{t.nombre} · {rolLabels[t.rol] ?? t.rol}</option>)}
              </select>
              {seleccionado && <p className="text-xs text-gray-500">Activo{seleccionado.usaMoto ? ' · Usa moto' : ''}. Se vincula al guardar.</p>}
              {!seleccionado && !vinculoBloqueado && rol === 'REPARTIDOR' && <p className="text-xs text-amber-700">Sin vínculo: no podrá acceder a Mi Ruta.</p>}
              {!activo && <p className="text-xs text-gray-500">Solo se vinculan cuentas activas.</p>}
              {activo && !cuentaEstable && <p className="text-xs text-gray-500">Guarda primero el estado y rol del usuario; después vincula el trabajador.</p>}
              {catalogoVinculo?.estado === 'listo' && opcionesVinculo.length === 0 && <p className="text-xs text-gray-500">No hay trabajadores disponibles para vincular.</p>}
              {catalogoVinculo?.estado === 'error' && <p className="text-xs text-red-700">No se pudo cargar la lista. <button type="button" onClick={onActualizarCatalogo} className="min-h-11 underline">Actualizar</button></p>}
            </>
          )}
        </div>

        {!isCreate && rolPuedeAutorizar(rol) && (
          <div data-testid="bloque-autoriza-credito" className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                id="user-autoriza-credito"
                data-testid="check-autoriza-credito"
                type="checkbox"
                checked={puedeAutorizar}
                disabled={esUltimoAutorizador}
                onChange={(e) => setPuedeAutorizar(e.target.checked)}
                className="h-4 w-4 text-blue-600 border-gray-300 rounded"
              />
              <label htmlFor="user-autoriza-credito" className="text-sm font-medium text-gray-700">
                Puede autorizar excepciones de crédito
              </label>
            </div>
            <p className="text-xs text-gray-500">
              Podrá aprobar o rechazar solicitudes de clientes sobre el límite de fiados.
            </p>
            {esUltimoAutorizador && (
              <p data-testid="aviso-ultimo-autorizador" className="text-xs text-amber-700">
                {MENSAJES_AUTORIZADOR.ULTIMO_AUTORIZADOR}
              </p>
            )}
          </div>
        )}
        {!isCreate && rolPuedeAutorizar(rol) && (
          <div data-testid="bloque-autoriza-reduccion" className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                id="user-autoriza-reduccion"
                data-testid="check-autoriza-reduccion"
                type="checkbox"
                checked={puedeAutorizarReduccion}
                onChange={(e) => setPuedeAutorizarReduccion(e.target.checked)}
                className="h-4 w-4 text-blue-600 border-gray-300 rounded"
              />
              <label htmlFor="user-autoriza-reduccion" className="text-sm font-medium text-gray-700">
                Puede autorizar reducciones de pedido
              </label>
            </div>
            <p className="text-xs text-gray-500">
              Podrá aplicar o rechazar que un cliente ya no reciba parte de lo pedido (baja el total y emite una nota de crédito).
            </p>
          </div>
        )}
        {!isCreate && (
          <div data-testid="bloque-confirma-pagos" className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                id="user-confirma-pagos"
                data-testid="check-confirma-pagos"
                type="checkbox"
                checked={rolPuedeConfirmarPagos(rol) && puedeConfirmar}
                disabled={!rolPuedeConfirmarPagos(rol)}
                onChange={(e) => setPuedeConfirmar(e.target.checked)}
                className="h-4 w-4 text-blue-600 border-gray-300 rounded"
              />
              <label htmlFor="user-confirma-pagos" className="text-sm font-medium text-gray-700">
                Puede confirmar pagos
              </label>
            </div>
            <p className="text-xs text-gray-500">
              Verá «Pagos por confirmar» y podrá confirmar los pagos de Nequi, transferencia y Daviplata.
            </p>
            {!rolPuedeConfirmarPagos(rol) && (
              <p data-testid="aviso-confirma-rol" className="text-xs text-amber-700">
                Con este rol no puede confirmar pagos: confirmaría lo que él mismo cobra.
              </p>
            )}
          </div>
        )}
        {!isCreate && (
          <div data-testid="bloque-modifica-precios" className="space-y-1">
            <div className="flex items-center gap-2">
              <input
                id="user-modifica-precios"
                data-testid="check-modifica-precios"
                type="checkbox"
                checked={(rol === 'ADMIN' || rol === 'ASISTENTE') && puedeModificarPrecios}
                disabled={!quienMiraPuede || !(rol === 'ADMIN' || rol === 'ASISTENTE')}
                onChange={(e) => setPuedeModificarPrecios(e.target.checked)}
                className="h-4 w-4 text-blue-600 border-gray-300 rounded"
              />
              <label htmlFor="user-modifica-precios" className="text-sm font-medium text-gray-700">
                Puede modificar precios
              </label>
            </div>
            <p className="text-xs text-gray-500">
              {rol === 'ADMIN' || rol === 'ASISTENTE'
                ? 'Pone o corrige precios a mano. Solo quien ya lo tiene puede darlo o quitarlo.'
                : 'Solo un Admin o un Asistente puede recibirlo.'}
            </p>
          </div>
        )}
        {!isCreate && !rolPuedeAutorizar(rol) && user?.puedeAutorizarExcepcionCredito && (
          <p data-testid="aviso-quita-permiso" className="text-xs text-amber-700">
            Con este rol se quita el permiso de autorizar excepciones de crédito.
          </p>
        )}

        {!isCreate && (
          <div className="flex items-center gap-2">
            <input
              id="user-activo"
              type="checkbox"
              checked={activo}
              onChange={(e) => { setActivo(e.target.checked); if (!e.target.checked) setTrabajadorId('') }}
              className="h-4 w-4 text-blue-600 border-gray-300 rounded"
            />
            <label htmlFor="user-activo" className="text-sm font-medium text-gray-700">
              Usuario activo
            </label>
          </div>
        )}

        <hr className="border-gray-200" />

        <div>
          <label htmlFor="user-password" className="block text-sm font-medium mb-1">
            {isCreate ? 'Contraseña *' : 'Nueva contraseña'}
            {!isCreate && <span className="text-xs text-gray-500"> (dejar vacio para mantener actual)</span>}
          </label>
          <input
            id="user-password"
            type="password"
            required={isCreate}
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          />
        </div>

        <div className="flex gap-3 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting || vinculoInvalido}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting ? 'Guardando...' : (isCreate ? 'Crear Usuario' : 'Guardar')}
          </button>
        </div>
      </form>
    </Modal>
    {confirmModal}
    </>
  )
}
