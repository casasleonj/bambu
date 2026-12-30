// @tests PR-1A — integridad del procesamiento de pedidos en el cierre de embarque
// (AB-ALS-EMB-2026-10-13 + Adenda v1.2): B-08, B-11, B-12, B-13.
//
// Origen: pruebas rojas del borrador PR-0 (#296), incorporadas aquí donde el
// fix las hace pasar. B-01 y B-09 NO están en este archivo: dependen de PR-1B/1C
// (evento físico vivo + conciliación por misión) y permanecen en PR-0.
// Datos 100% sintéticos; los montos del caso #331 (2 BOTELLON, $15.000) se
// reproducen anonimizados.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'

// Contrato HTTP del cierre: se invoca el handler REAL de la ruta con sesión ADMIN simulada.
const authUser = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: authUser })),
  requireRole: vi.fn(async () => ({ user: authUser })),
  requireOwnership: vi.fn(async () => true),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))

let adminId: string
let clienteId: string

type Producto = 'PACA_AGUA' | 'BOTELLON'

function buildUseCase() {
  return new CerrarEmbarqueUseCase(
    new PrismaEmbarqueRepository(),
    new PrismaGastoEmbarqueRepository(),
    new PrismaEmbarqueProductoRepository(),
    new PrismaTransactionManager(),
    adminId,
    'ADMIN',
  )
}

const SIN_ENTREGA = {
  cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0,
  cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
}

/** Embarque EN_RUTA con la carga legacy (`EmbarqueProducto.cargadas`) indicada. */
async function crearEmbarque(carga: Partial<Record<Producto, number>>) {
  const trabajador = await testPrisma.trabajador.create({
    data: { nombre: `PR0 ${Math.random().toString(36).slice(2, 8)}`, rol: 'REPARTIDOR', usaMoto: true },
  })
  const embarque = await testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0 },
  })
  for (const [producto, cargadas] of Object.entries(carga)) {
    await testPrisma.embarqueProducto.create({ data: { embarqueId: embarque.id, producto, cargadas } })
  }
  return embarque
}

/**
 * Pedido prepago (totalPagado = total) EN_RUTA en `embarqueId`, con `entAcum`
 * unidades ya entregadas en misiones anteriores (cumplimiento comercial
 * acumulado). Productos: PACA_AGUA a $1.000 o BOTELLON (fab) a $7.500.
 */
async function crearPedidoPrepago(opts: {
  embarqueId: string
  producto: Producto
  cantPedido: number
  entAcum?: number
  /** Solo BOTELLON: columna legacy Fab (PUNTO) o Dom (DOMICILIO). */
  botellonCanal?: 'FAB' | 'DOM'
}) {
  const { embarqueId, producto, cantPedido, entAcum = 0, botellonCanal = 'FAB' } = opts
  const precio = producto === 'PACA_AGUA' ? 1_000 : 7_500
  const total = precio * cantPedido
  const legacy =
    producto === 'PACA_AGUA'
      ? { cPacaAguaPed: cantPedido, cPacaAguaEnt: entAcum, precioPacaAgua: precio }
      : botellonCanal === 'FAB'
        ? { cBotellonFabPed: cantPedido, cBotellonFabEnt: entAcum, precioBotellonFab: precio }
        : { cBotellonDomPed: cantPedido, cBotellonDomEnt: entAcum, precioBotellonDom: precio }
  const pedido = await testPrisma.pedido.create({
    data: {
      clienteId,
      // Revisión de PR-1A: el canal debe ser coherente con la columna legacy del
      // botellón (`Pedido.toLegacyFields`: PUNTO -> Fab, DOMICILIO -> Dom).
      canal: producto === 'BOTELLON' && botellonCanal === 'FAB' ? 'PUNTO' : 'DOMICILIO',
      origen: 'PEDIDO',
      total,
      totalPagado: total,
      saldo: 0,
      estadoEntrega: 'EN_RUTA',
      estado: 'EN_RUTA',
      estadoPago: 'ANTICIPADO',
      embarqueId,
      ...legacy,
      items: { create: [{ producto, cantPedido, cantEntrega: entAcum, precio, subtotal: total }] },
    },
  })
  await testPrisma.pago.create({ data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: total, confirmacion: 'CONFIRMADO' } })
  const factura = await testPrisma.factura.create({
    data: {
      numero: `FAC-${Math.random().toString(36).slice(2, 9)}`,
      clienteId, pedidoId: pedido.id, subtotal: total, total, saldo: 0, montoPagado: total, estado: 'PAGADA',
    },
  })
  return { pedido, factura }
}

function entregaDe(producto: Producto, n: number) {
  return producto === 'PACA_AGUA'
    ? { ...SIN_ENTREGA, cPacaAguaEnt: n }
    : { ...SIN_ENTREGA, cBotellonFabEnt: n }
}


describe('PR-1A — integridad del procesamiento de pedidos en el cierre', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    authUser.id = adminId
    const c = await testPrisma.cliente.create({
      data: {
        nombre: 'PR0 Cli', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`,
        direccion: 'Calle 1', activo: true,
      },
    })
    clienteId = c.id
  })

  afterAll(async () => { await disconnect() })

  // ── B-08 (P0): NO_ENTREGADO borra cumplimiento histórico ────────────────
  describe('B-08 — NO_ENTREGADO no borra lo ya entregado', () => {
    it('prueba 4: pedido de 10 con 3 acumuladas, NO_ENTREGADO en E2 → el acumulado sigue en 3 (pedido e ítem)', async () => {
      const emb2 = await crearEmbarque({ PACA_AGUA: 7 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb2.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 3 })

      await buildUseCase().execute({
        id: emb2.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.cPacaAguaEnt).toBe(3)
      expect(p.items[0].cantEntrega).toBe(3)
      // 0 < acumulado < pedido → pendiente replanificable (adenda §4, B-08).
      expect(p.estadoEntrega).toBe('PENDIENTE')
    })
  })

  // ── B-12 (P0): COMPLETO sin completitud ─────────────────────────────────
  describe('B-12 — COMPLETO exige cantidad acumulada completa', () => {
    it.each([0, 2])(
      'prueba 5: pedido de 10 con 3 acumuladas, COMPLETO con delta %i → se rechaza y nada cambia (estado, factura, ledger)',
      async (delta) => {
        const emb2 = await crearEmbarque({ PACA_AGUA: 7 })
        const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb2.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 3 })

        const ejecutar = buildUseCase().execute({
          id: emb2.id,
          pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', delta), pagos: [] }],
          gastos: [],
          dineroEntregado: 0,
        })
        await expect(ejecutar).rejects.toThrow()

        const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
        expect(p.estadoEntrega).not.toBe('ENTREGADO')
        expect(p.cPacaAguaEnt).toBe(3)
        const f = await testPrisma.factura.findUniqueOrThrow({ where: { id: factura.id } })
        expect(f.fecha.getTime()).toBe(factura.fecha.getTime())
        expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb2.id } })).estado).toBe('EN_RUTA')
        expect(await testPrisma.embarqueMovimiento.count({ where: { embarqueId: emb2.id } })).toBe(0)
      },
    )
  })

  // ── B-11 (P1): auditoría de precio falsa ────────────────────────────────
  describe('B-11 — PRECIO_CIERRE solo si cambió el precio unitario', () => {
    it('prueba 7: precio congelado igual; COMPLETO del remanente (7 de 10) → 0 Historial.PRECIO_CIERRE', async () => {
      const emb2 = await crearEmbarque({ PACA_AGUA: 7 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb2.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 3 })

      await buildUseCase().execute({
        id: emb2.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 7), pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      })

      const h = await testPrisma.historial.count({ where: { entidad: 'Pedido', registroId: pedido.id, accion: 'PRECIO_CIERRE' } })
      expect(h).toBe(0)
    })
  })

  // ── B-13 (hallazgo nuevo de PR-0): ítems BOTELLON no se actualizan ──────
  describe('B-13 — la rama COMPLETO actualiza PedidoItem de BOTELLON', () => {
    it('pedido de 2 BOTELLON entregado COMPLETO → PedidoItem.cantEntrega = 2 (el ítem se llama BOTELLON)', async () => {
      const emb = await crearEmbarque({ BOTELLON: 2 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'BOTELLON', cantPedido: 2 })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('BOTELLON', 2), pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.cBotellonFabEnt).toBe(2)
      expect(p.items.find((i) => i.producto === 'BOTELLON')?.cantEntrega).toBe(2)
    })
  })

  // ── Casos adicionales del diseño de PR-1A ───────────────────────────────
  describe('B-08 — bordes', () => {
    it('sin nada entregado antes, NO_ENTREGADO sigue siendo NO_ENTREGADO y desasigna (comportamiento previo)', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      await buildUseCase().execute({
        id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }], gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.estadoEntrega).toBe('NO_ENTREGADO')
      expect(p.embarqueId).toBeNull()
      expect(p.cPacaAguaEnt).toBe(0)
    })

    it('pedido ya totalmente entregado (10/10): declarar NO_ENTREGADO no lo degrada ni borra su cumplimiento', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 0 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 10 })
      await testPrisma.pedido.update({
        where: { id: pedido.id },
        data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: 'PAGADO' },
      })

      await buildUseCase().execute({
        id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }], gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.estadoEntrega).toBe('ENTREGADO')
      expect(p.cPacaAguaEnt).toBe(10)
      expect(p.items[0].cantEntrega).toBe(10)
    })

    it('con acumulado 3 y reasignación a otro embarque: se conserva el acumulado y solo se mueve la referencia de planificación', async () => {
      const emb2 = await crearEmbarque({ PACA_AGUA: 7 })
      const destino = await crearEmbarque({})
      await testPrisma.embarque.update({ where: { id: destino.id }, data: { estado: 'ABIERTO' } })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb2.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 3 })

      await buildUseCase().execute({
        id: emb2.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', nuevoEmbarqueId: destino.id, pagos: [] }],
        gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.embarqueId).toBe(destino.id)
      expect(p.cPacaAguaEnt).toBe(3)
      expect(p.items[0].cantEntrega).toBe(3)
      expect(Number(p.totalPagado)).toBe(10_000) // dinero intacto
    })
  })

  describe('B-12 — bordes', () => {
    it('sobreentrega: 3 acumuladas + 8 en el cierre (11 > 10) → se rechaza y nada cambia', async () => {
      const emb2 = await crearEmbarque({ PACA_AGUA: 8 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb2.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 3 })

      await expect(
        buildUseCase().execute({
          id: emb2.id,
          pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 8), pagos: [] }],
          gastos: [], dineroEntregado: 0,
        }),
      ).rejects.toThrow(/ENTREGA_EXCEDE_PEDIDO/)

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.cPacaAguaEnt).toBe(3)
      expect(p.estadoEntrega).not.toBe('ENTREGADO')
    })

    it('COMPLETO sin productosEntregados sobre un pedido fresco → se rechaza (antes quedaba ENTREGADO con 0 entregadas)', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      await expect(
        buildUseCase().execute({
          id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', pagos: [] }], gastos: [], dineroEntregado: 0,
        }),
      ).rejects.toThrow(/ENTREGA_INCOMPLETA/)

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.estadoEntrega).not.toBe('ENTREGADO')
    })

    it('pedido ya completo (10/10) + COMPLETO con delta 0 → se acepta y NO se degrada ni se reescribe el cumplimiento', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 0 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 10 })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 0), pagos: [] }],
        gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.estadoEntrega).toBe('ENTREGADO')
      expect(p.cPacaAguaEnt).toBe(10)
      expect(p.items[0].cantEntrega).toBe(10)
    })
  })

  describe('B-11 — prueba 8 (#1057): el precio del cierre es de solo lectura', () => {
    it('ADMIN escribe $1.200 en el cierre → NO se aplica: el pedido conserva $1.000, no hay PRECIO_CIERRE y el cierre avisa', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      const resultado = await buildUseCase().execute({
        id: emb.id,
        pedidos: [{
          pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 10),
          preciosReales: { pacaAgua: 1_200 }, pagos: [],
        }],
        gastos: [], dineroEntregado: 0,
      })

      const filas = await testPrisma.historial.findMany({ where: { entidad: 'Pedido', registroId: pedido.id, accion: 'PRECIO_CIERRE' } })
      expect(filas).toHaveLength(0)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(Number(p.precioPacaAgua)).toBe(1_000)
      expect(Number(p.total)).toBe(10_000)
      expect(resultado.totalVentas).toBe(10_000) // se vende al precio del pedido, no a $1.200
      expect(resultado.senales?.map((sn) => sn.codigo)).toContain('PRECIO_CIERRE_IGNORADO')
    })
  })

  describe('B-13 — bordes', () => {
    it('pedido de 10 PACA_AGUA COMPLETO → PedidoItem.cantEntrega = 10 y precio conservado', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 10), pagos: [] }],
        gastos: [], dineroEntregado: 0,
      })

      const it0 = (await testPrisma.pedidoItem.findMany({ where: { pedidoId: pedido.id } }))[0]
      expect(it0.cantEntrega).toBe(10)
      expect(Number(it0.precio)).toBe(1_000)
    })

    it('botellón del canal DOMICILIO (columna Dom): el ítem BOTELLON recibe cantidad y precio de la columna Dom', async () => {
      const emb = await crearEmbarque({ BOTELLON: 2 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'BOTELLON', cantPedido: 2, botellonCanal: 'DOM' })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{
          pedidoId: pedido.id, entregado: 'COMPLETO', pagos: [],
          productosEntregados: { ...SIN_ENTREGA, cBotellonDomEnt: 2 },
        }],
        gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.cBotellonDomEnt).toBe(2)
      const item = p.items.find((i) => i.producto === 'BOTELLON')
      expect(item?.cantEntrega).toBe(2)
      expect(Number(item?.precio)).toBe(7_500)
    })
  })


  // ── Revisión de PR-1A: B-08 por producto, no por suma ───────────────────
  describe('B-08 — completitud por PRODUCTO (no por la suma total)', () => {
    async function pedidoDosProductos(embarqueId: string, ent: { paca: number; bolsa: number }) {
      const total = 10 * 1_000 + 5 * 500
      const pedido = await testPrisma.pedido.create({
        data: {
          clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: total, saldo: 0,
          estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'ANTICIPADO', embarqueId,
          cPacaAguaPed: 10, cPacaAguaEnt: ent.paca, precioPacaAgua: 1_000,
          cBolsaAguaPed: 5, cBolsaAguaEnt: ent.bolsa, precioBolsaAgua: 500,
          items: { create: [
            { producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: ent.paca, precio: 1_000, subtotal: 10_000 },
            { producto: 'BOLSA_AGUA', cantPedido: 5, cantEntrega: ent.bolsa, precio: 500, subtotal: 2_500 },
          ] },
        },
      })
      await testPrisma.pago.create({ data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: total, confirmacion: 'CONFIRMADO' } })
      return pedido
    }

    it('suma igual (15 = 10 + 5) pero líneas inconsistentes (15 paca / 0 bolsa): NO se da por completo; se rechaza con ENTREGA_INCONSISTENTE y nada cambia', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const pedido = await pedidoDosProductos(emb.id, { paca: 15, bolsa: 0 })

      await expect(
        buildUseCase().execute({
          id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }], gastos: [], dineroEntregado: 0,
        }),
      ).rejects.toThrow(/ENTREGA_INCONSISTENTE/)

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.cPacaAguaEnt).toBe(15)
      expect(p.cBolsaAguaEnt).toBe(0)
      expect(p.estadoEntrega).toBe('EN_RUTA')
    })

    it('un producto completo (10/10) y otro sin entregar (0/5): PENDIENTE y se conserva cada acumulado', async () => {
      const emb = await crearEmbarque({ BOLSA_AGUA: 5 } as never)
      const pedido = await pedidoDosProductos(emb.id, { paca: 10, bolsa: 0 })

      await buildUseCase().execute({
        id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }], gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { items: true } })
      expect(p.estadoEntrega).toBe('PENDIENTE')
      expect(p.cPacaAguaEnt).toBe(10)
      expect(p.cBolsaAguaEnt).toBe(0)
      expect(p.items.find((i) => i.producto === 'PACA_AGUA')?.cantEntrega).toBe(10)
      expect(p.items.find((i) => i.producto === 'BOLSA_AGUA')?.cantEntrega).toBe(0)
    })

    it('ambos productos completos (10/10 y 5/5): no se degrada', async () => {
      const emb = await crearEmbarque({})
      const pedido = await pedidoDosProductos(emb.id, { paca: 10, bolsa: 5 })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: 'PAGADO' } })

      await buildUseCase().execute({
        id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'NO_ENTREGADO', pagos: [] }], gastos: [], dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.estadoEntrega).toBe('ENTREGADO')
      expect(p.cPacaAguaEnt).toBe(10)
      expect(p.cBolsaAguaEnt).toBe(5)
    })
  })

  // ── Revisión de PR-1A: auditoría de precio también en PARCIAL ───────────
  describe('B-11 — auditoría de precio unitario en entrega PARCIAL', () => {
    it('#1057: ADMIN escribe $1.200 en una entrega PARCIAL (4 de 10) → no se aplica: 0 PRECIO_CIERRE; total, saldo, factura y precio NO cambian; el cierre avisa', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 4 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      const resultado = await buildUseCase().execute({
        id: emb.id,
        pedidos: [{
          pedidoId: pedido.id, entregado: 'PARCIAL', productosEntregados: entregaDe('PACA_AGUA', 4),
          preciosReales: { pacaAgua: 1_200 }, pagos: [],
        }],
        gastos: [], dineroEntregado: 0,
      })

      const filas = await testPrisma.historial.findMany({ where: { entidad: 'Pedido', registroId: pedido.id, accion: 'PRECIO_CIERRE' } })
      expect(filas).toHaveLength(0)
      expect(resultado.totalVentas).toBe(4_000) // 4 unidades al precio del pedido ($1.000)
      expect(resultado.senales?.map((sn) => sn.codigo)).toContain('PRECIO_CIERRE_IGNORADO')

      // Contrato aprobado: la obligación económica NO se toca por la entrega parcial.
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(Number(p.precioPacaAgua)).toBe(1_000)
      expect(Number(p.total)).toBe(10_000)
      expect(Number(p.totalPagado)).toBe(10_000)
      expect(Number(p.saldo)).toBe(0)
      const f = await testPrisma.factura.findUniqueOrThrow({ where: { id: factura.id } })
      expect(Number(f.total)).toBe(10_000)
      expect(Number(f.saldo)).toBe(0)
    })

    it('PARCIAL sin cambio de precio: 0 PRECIO_CIERRE', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 4 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'PARCIAL', productosEntregados: entregaDe('PACA_AGUA', 4), pagos: [] }],
        gastos: [], dineroEntregado: 0,
      })

      expect(await testPrisma.historial.count({ where: { entidad: 'Pedido', registroId: pedido.id, accion: 'PRECIO_CIERRE' } })).toBe(0)
    })
  })

  // ── Contrato HTTP: mismos payloads de los 2 E2E que cambian de COMPLETO a PARCIAL ──
  describe('Contrato HTTP de POST /api/embarques/[id]/cerrar (payloads de e2e/embarques.spec.ts)', () => {
    async function pedidoSinPago(embarqueId: string, cantidad: number, precio: number) {
      const total = cantidad * precio
      return testPrisma.pedido.create({
        data: {
          clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: 0, saldo: total,
          estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE', embarqueId,
          cPacaAguaPed: cantidad, precioPacaAgua: precio,
          items: { create: [{ producto: 'PACA_AGUA', cantPedido: cantidad, cantEntrega: 0, precio, subtotal: total }] },
        },
      })
    }
    const cuerpo = (pedidoId: string, entregado: 'COMPLETO' | 'PARCIAL', entregadas: number, pago: number) => ({
      pedidos: [{
        pedidoId, entregado,
        productosEntregados: { cPacaAguaEnt: entregadas, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
        preciosReales: { pacaAgua: 2600, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 },
        pagado: 'COMPLETO', pagos: [{ metodo: 'EFECTIVO', monto: pago }],
      }],
      ventasLibres: [],
      productos: [{ producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 }],
    })
    async function llamarCierre(embarqueId: string, body: unknown) {
      const { POST } = await import('@/app/api/embarques/[id]/cerrar/route')
      const req = { json: async () => body } as unknown as import('next/server').NextRequest
      const res = await POST(req, { params: Promise.resolve({ id: embarqueId }) })
      return { status: res.status, json: (await res.json()) as Record<string, unknown> }
    }

    it('COMPLETO con faltante (3 de 5) -> 400 accionable; el pedido, el pago y el embarque quedan intactos', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5 })
      const pedido = await pedidoSinPago(emb.id, 5, 2_600)

      const r = await llamarCierre(emb.id, cuerpo(pedido.id, 'COMPLETO', 3, 7_800))

      expect(r.status).toBe(400)
      expect(r.json.success).not.toBe(true)
      expect(JSON.stringify(r.json)).toMatch(/no está completo/)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(p.estadoEntrega).not.toBe('ENTREGADO')
      expect(p.cPacaAguaEnt).toBe(0)
      expect(await testPrisma.pago.count({ where: { pedidoId: pedido.id } })).toBe(0)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('EN_RUTA')
    })

    it('el mismo cierre como PARCIAL (3 de 5) -> 200, pedido PENDIENTE con 3 entregadas, pago de misión registrado y embarque CERRADO', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5 })
      const pedido = await pedidoSinPago(emb.id, 5, 2_600)
      const fechaFactura = new Date(Date.now() - 3600000)
      await testPrisma.factura.create({ data: { pedidoId: pedido.id, clienteId, numero: `FAC-660-${pedido.id}`,
        fecha: fechaFactura, subtotal: 13000, total: 13000, saldo: 13000, montoPagado: 0, estado: 'EMITIDA' } })

      const r = await llamarCierre(emb.id, cuerpo(pedido.id, 'PARCIAL', 3, 7_800))

      expect(r.status).toBe(200)
      expect(r.json.success).toBe(true)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { pagos: true, factura: true } })
      expect(p.estadoEntrega).toBe('PENDIENTE')
      expect(p.cPacaAguaEnt).toBe(3)
      expect(p.pagos).toHaveLength(1)
      expect(p.pagos[0].embarqueId).toBe(emb.id)
      expect(Number(p.totalPagado)).toBe(7_800)
      expect(Number(p.factura!.montoPagado)).toBe(7800)
      expect(Number(p.factura!.saldo)).toBe(5200)
      expect(p.factura!.estado).toBe('PARCIAL')
      expect(p.factura!.fecha).toEqual(fechaFactura)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('CERRADO')
    })
  })


  describe('#1241: conciliación en fecha de entrega, no de creación', () => {
    it('consulta por jornada conserva parcial de oficina de ayer y delta de misión de hoy', async () => {
      const { startOfDayInBogota, dayInBogota }=await import('@/lib/date-helpers')
      const { detalleUnidadesEntregadasDelDia }=await import('@/lib/unidades-entregadas-dia')
      const { leerEntregasConsulta }=await import('@/lib/entregas-consulta')
      const hoy=startOfDayInBogota(dayInBogota(new Date())),ayer=new Date(+hoy-86400000),manana=new Date(+hoy+86400000)
      const rA={desde:ayer,hasta:hoy},rH={desde:hoy,hasta:manana}
      const antesA=(await detalleUnidadesEntregadasDelDia(testPrisma,rA)).unidades.agua
      const antesH=(await detalleUnidadesEntregadasDelDia(testPrisma,rH)).unidades.agua
      const m=await crearEmbarque({PACA_AGUA:10})
      const {pedido}=await crearPedidoPrepago({embarqueId:m.id,producto:'PACA_AGUA',cantPedido:15,entAcum:5})
      const fecha=new Date(+ayer+3600000)
      await testPrisma.pedido.update({where:{id:pedido.id},data:{fecha,entregadoAt:fecha}})
      await testPrisma.historial.create({data:{entidad:'Pedido',registroId:pedido.id,accion:'UPDATE',fecha,
        datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:'INSTANTE',
          eventoEntregaId:null,embarqueSalidaId:null,repartidorId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}})}})
      await buildUseCase().execute({id:m.id,pedidos:[{pedidoId:pedido.id,entregado:'COMPLETO',productosEntregados:entregaDe('PACA_AGUA',10),pagos:[]}],gastos:[],dineroEntregado:0})
      const a=await detalleUnidadesEntregadasDelDia(testPrisma,rA),b=await detalleUnidadesEntregadasDelDia(testPrisma,rH)
      expect(a.unidades.agua-antesA).toBe(5)
      expect(b.unidades.agua-antesH).toBe(10)
      expect(a.unidades.aproximados.some(p=>p.pedidoId===pedido.id)).toBe(false)
      expect(b.unidades.aproximados.some(p=>p.pedidoId===pedido.id)).toBe(false)
      const hechos=(await leerEntregasConsulta(testPrisma,{rango:rH})).filter(h=>h.pedidoId===pedido.id)
      expect(hechos).toHaveLength(1);expect(hechos[0]).toMatchObject({fuente:'EXIGIBLE_CIERRE',cantidades:[{producto:'PACA_AGUA',cantidad:10,cantidadRegalo:0}]})
      expect(hechos[0].incompleto).not.toBe(true)
    })
    it.each(['true','false'])('el hecho físico sobrevive con exigibles %s, sin duplicar comisión o recaudo', async (flag) => {
      const { startOfDayInBogota, dayInBogota } = await import('@/lib/date-helpers')
      const { detalleUnidadesEntregadasDelDia } = await import('@/lib/unidades-entregadas-dia')
      const { leerEntregasConsulta } = await import('@/lib/entregas-consulta')
      const hoy = startOfDayInBogota(dayInBogota(new Date()))
      const ayer = new Date(+hoy - 86400000), manana = new Date(+hoy + 86400000)
      const rA = { desde: ayer, hasta: hoy }, rH = { desde: hoy, hasta: manana }
      const anteriorA = (await detalleUnidadesEntregadasDelDia(testPrisma,rA)).unidades.agua
      const anteriorH = (await detalleUnidadesEntregadasDelDia(testPrisma,rH)).unidades.agua
      // Caso control del día D: una venta real de 12 no desaparece.
      const fechaDirecta=new Date(+ayer+1000)
      const directa=await testPrisma.pedido.create({data:{clienteId,canal:'PUNTO',origen:'VENTA_RAPIDA',fecha:fechaDirecta,entregadoAt:fechaDirecta,
        estado:'ENTREGADO',estadoEntrega:'ENTREGADO',estadoPago:'PAGADO',cPacaAguaPed:12,cPacaAguaEnt:12,precioPacaAgua:1000,
        total:12000,totalPagado:12000,saldo:0,items:{create:{producto:'PACA_AGUA',cantPedido:12,cantEntrega:12,precio:1000,subtotal:12000}}}})
      await testPrisma.historial.create({data:{entidad:'Pedido',registroId:directa.id,accion:'UPDATE',fecha:fechaDirecta,datos:JSON.stringify({
        accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fechaDirecta.toISOString(),eventoEntregaId:null,embarqueSalidaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:12}]}})}})
      const emb = await crearEmbarque({ PACA_AGUA: 60 })
      const pedidos = []
      for (const cant of [10,30,20]) {
        const { pedido, factura } = await crearPedidoPrepago({ embarqueId:emb.id,producto:'PACA_AGUA',cantPedido:cant })
        await testPrisma.pedido.update({where:{id:pedido.id}, data:{fecha:new Date(+ayer+3600000)}})
        if(cant===10){
          await testPrisma.pago.deleteMany({where:{pedidoId:pedido.id}})
          await testPrisma.pedido.update({where:{id:pedido.id},data:{totalPagado:0,saldo:10000,estadoPago:'PENDIENTE'}})
          await testPrisma.factura.update({where:{id:factura.id},data:{montoPagado:0,saldo:10000,estado:'EMITIDA'}})
        }
        pedidos.push({pedidoId:pedido.id, entregado:'COMPLETO' as const, productosEntregados:entregaDe('PACA_AGUA',cant),
          pagos:cant===10?[{metodo:'EFECTIVO' as const,monto:10000}]:[]})
      }
      const anterior = process.env.FIADO_ENTREGA_PARCIAL
      process.env.FIADO_ENTREGA_PARCIAL = flag
      try {
        await buildUseCase().execute({id:emb.id,offlineId:`qa1241-${emb.id}`,pedidos,gastos:[],dineroEntregado:10000})
        await buildUseCase().execute({id:emb.id,offlineId:`qa1241-${emb.id}`,pedidos,gastos:[],dineroEntregado:10000})
        const ids=pedidos.map(p=>p.pedidoId)
        const hechos=await leerEntregasConsulta(testPrisma,{ids})
        expect(hechos).toHaveLength(3)
        expect(hechos.every(h=>h.fuente==='EXIGIBLE_CIERRE'&&!h.incompleto&&h.embarqueSalidaId===emb.id&&h.embarqueId===emb.id)).toBe(true)
        const a=await detalleUnidadesEntregadasDelDia(testPrisma,rA), b=await detalleUnidadesEntregadasDelDia(testPrisma,rH)
        expect(a.unidades.agua-anteriorA).toBe(12)
        expect(84-(a.unidades.agua-anteriorA)).toBe(72)
        expect(b.unidades.agua-anteriorH).toBe(60)
        expect(a.unidades.agua+b.unidades.agua-anteriorA-anteriorH).toBe(72)
        expect(await testPrisma.entregaExigible.count({where:{pedidoId:{in:ids}}})).toBe(3)
        expect(await testPrisma.pago.count({where:{pedidoId:{in:ids}}})).toBe(3)
        const cobrado=await testPrisma.pedido.findUniqueOrThrow({where:{id:ids[0]},include:{pagos:true,factura:true}})
        expect(cobrado.pagos).toHaveLength(1)
        expect(Number(cobrado.pagos[0].monto)).toBe(10000)
        expect(Number(cobrado.totalPagado)).toBe(10000);expect(Number(cobrado.saldo)).toBe(0)
        expect(Number(cobrado.factura!.montoPagado)).toBe(10000);expect(Number(cobrado.factura!.saldo)).toBe(0)
        const { leerFuentesComisionRepartidor }=await import('@/lib/comision-repartidor')
        const com=await leerFuentesComisionRepartidor(testPrisma,emb.trabajadorId,ayer,new Date(+manana-1))
        expect(com.fuentes.filter(f=>f.origen==='SIN_EMBARQUE')).toHaveLength(0)
        expect(com.fuentes.reduce((n,f)=>n+f.unidades.agua,0)).toBe(60)
      } finally { if(anterior===undefined) delete process.env.FIADO_ENTREGA_PARCIAL; else process.env.FIADO_ENTREGA_PARCIAL=anterior }
    })
  })

  describe('#1335 — entrega canónica desde el cierre', () => {
    it('fecha y hecho exactos al completar desde oficina, sin duplicar prepago ni entrega', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })
      const antes = new Date()
      await buildUseCase().execute({
        id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 10), pagos: [] }], gastos: [], dineroEntregado: 0,
      })
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })
      expect(p.entregadoAt).not.toBeNull()
      expect(p.entregadoAt!.getTime()).toBeGreaterThanOrEqual(antes.getTime())
      expect(p.factura!.fecha).toEqual(p.entregadoAt)
      expect(p.entregasExigibles).toHaveLength(1)
      expect(p.entregasExigibles[0]).toMatchObject({ eventoId: `cierre:${emb.id}:${pedido.id}`, entregadoAt: p.entregadoAt,
        lineas: [{ producto: 'PACA_AGUA', cantidad: 10, precioCents: 100000, precioUnitario: 1000, cantidadPrevia: 0 }] })
      expect(Number(p.entregasExigibles[0].valorEntregado)).toBe(10000)
      expect(p.pagos).toHaveLength(1)
      expect(Number(p.saldo)).toBe(0)
    })

    it('cierre con delta cero conserva la fecha comprobada y no inventa otro hecho', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 0 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 10 })
      const fecha = new Date(Date.now() - 86400000)
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO', entregadoAt: fecha } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { fecha } })
      await testPrisma.entregaExigible.create({ data: { pedidoId: pedido.id, eventoId: `entrega-viva:${pedido.id}`, entregadoAt: fecha, valorEntregado: 10000,
        lineas: [{ producto: 'PACA_AGUA', cantidad: 10, precioCents: 100000, precioUnitario: 1000, cantidadPrevia: 0 }] } })
      await buildUseCase().execute({ id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 0), pagos: [] }], gastos: [], dineroEntregado: 0 })
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })
      expect(p.entregadoAt).toEqual(fecha)
      expect(p.factura!.fecha).toEqual(fecha)
      expect(p.entregasExigibles).toHaveLength(1)
      expect(p.pagos).toHaveLength(1)
    })

    it('arrastre parcial anterior: completa solo las unidades nuevas y no reescribe el hecho anterior', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 6 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 4 })
      const fechaAnterior = new Date(Date.now() - 86400000)
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { entregadoAt: fechaAnterior } })
      const primero = await testPrisma.entregaExigible.create({ data: { pedidoId: pedido.id, eventoId: 'primera-entrega', entregadoAt: fechaAnterior, valorEntregado: 4000,
        lineas: [{ producto: 'PACA_AGUA', cantidad: 4, precioCents: 100000, precioUnitario: 1000, cantidadPrevia: 0 }] } })
      await buildUseCase().execute({ id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA',6), pagos: [] }], gastos: [], dineroEntregado: 0 })
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: { orderBy:{entregadoAt:'asc'} }, pagos: true } })
      expect(p.entregadoAt!.getTime()).toBeGreaterThan(fechaAnterior.getTime())
      expect(p.factura!.fecha).toEqual(p.entregadoAt)
      expect(p.entregasExigibles).toHaveLength(2)
      expect(p.entregasExigibles[0]).toEqual(primero)
      expect(p.entregasExigibles[1].lineas).toEqual([{producto:'PACA_AGUA',cantidad:6,precioCents:100000,precioUnitario:1000,cantidadPrevia:4}])
      expect(p.entregasExigibles.reduce((a,e)=>a+Number(e.valorEntregado),0)).toBe(10000)
      expect(p.pagos).toHaveLength(1)
    })

    it('parcial nueva: fecha y hecho coherentes, no cambia fecha de factura pendiente', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido,factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })
      await buildUseCase().execute({ id:emb.id,pedidos:[{pedidoId:pedido.id,entregado:'PARCIAL',productosEntregados:entregaDe('PACA_AGUA',4),pagos:[]}],gastos:[],dineroEntregado:0 })
      const p=await testPrisma.pedido.findUniqueOrThrow({where:{id:pedido.id},include:{factura:true,entregasExigibles:true}})
      expect(p.estadoEntrega).toBe('PENDIENTE'); expect(p.entregadoAt).not.toBeNull()
      expect(p.factura!.fecha).toEqual(factura.fecha)
      expect(p.entregasExigibles).toHaveLength(1); expect(p.entregasExigibles[0].entregadoAt).toEqual(p.entregadoAt)
      expect(Number(p.entregasExigibles[0].valorEntregado)).toBe(4000)
    })

    it('dos productos y pago mixto: hecho de 20.000, caja 10.000 físico y replay sin duplicación', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5, BOTELLON: 2 })
      const { pedido,factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 5 })
      await testPrisma.pago.deleteMany({where:{pedidoId:pedido.id}})
      await testPrisma.pedido.update({where:{id:pedido.id},data:{cBotellonDomPed:2,precioBotellonDom:7500,total:20000,totalPagado:0,saldo:20000,estadoPago:'PENDIENTE',items:{create:{producto:'BOTELLON',cantPedido:2,precio:7500,subtotal:15000}}}})
      await testPrisma.factura.update({where:{id:factura.id},data:{subtotal:20000,total:20000,montoPagado:0,saldo:20000,estado:'EMITIDA'}})
      const input={id:emb.id,offlineId:`qa1335-mixto-${emb.id}`,pedidos:[{pedidoId:pedido.id,entregado:'COMPLETO' as const,productosEntregados:{...SIN_ENTREGA,cPacaAguaEnt:5,cBotellonDomEnt:2},pagos:[{metodo:'EFECTIVO' as const,monto:10000},{metodo:'NEQUI' as const,monto:10000}]}],gastos:[],dineroEntregado:10000}
      await buildUseCase().execute(input)
      await buildUseCase().execute(input)
      const p=await testPrisma.pedido.findUniqueOrThrow({where:{id:pedido.id},include:{entregasExigibles:true,pagos:true,factura:true}})
      expect(p.entregasExigibles).toHaveLength(1); expect(Number(p.entregasExigibles[0].valorEntregado)).toBe(20000)
      expect(p.entregasExigibles[0].lineas).toHaveLength(2)
      expect(p.entregasExigibles[0].lineas).toEqual(expect.arrayContaining([{producto:'PACA_AGUA',cantidad:5,precioCents:100000,precioUnitario:1000,cantidadPrevia:0},{producto:'BOTELLON',cantidad:2,precioCents:750000,precioUnitario:7500,cantidadPrevia:0}]))
      expect(p.pagos).toHaveLength(2); expect(p.pagos.reduce((a,r)=>a+Number(r.monto),0)).toBe(20000)
      expect(p.pagos.every(r=>r.embarqueId===emb.id)).toBe(true); expect(Number(p.saldo)).toBe(0)
      expect(p.factura!.fecha).toEqual(p.entregadoAt); expect(Number((await testPrisma.embarque.findUniqueOrThrow({where:{id:emb.id}})).dineroEntregado)).toBe(10000)
    })

    it('impago: preview no persiste, cierre registra entrega y saldo sin inventar cobro ni efectivo', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 5 })
      await testPrisma.pago.deleteMany({ where: { pedidoId: pedido.id } })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { totalPagado: 0, saldo: 5000, estadoPago: 'PENDIENTE' } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { estado: 'EMITIDA', montoPagado: 0, saldo: 5000 } })
      const input = { id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO' as const,
        productosEntregados: entregaDe('PACA_AGUA', 5), pagos: [] }], gastos: [], dineroEntregado: 0 }
      const previo = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })
      const preview = await buildUseCase().execute({ ...input, dryRun: true })
      expect(preview.totalVentas).toBe(5000)
      expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })).toEqual(previo)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('EN_RUTA')
      const resultado = await buildUseCase().execute(input)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })
      expect(resultado.totalVentas).toBe(5000)
      expect(p.estadoEntrega).toBe('ENTREGADO')
      expect(Number(p.saldo)).toBe(5000)
      expect(Number(p.factura!.saldo)).toBe(5000)
      expect(p.pagos).toHaveLength(0)
      expect(p.entregasExigibles).toHaveLength(1)
      expect(Number(p.entregasExigibles[0].valorEntregado)).toBe(5000)
      expect(Number((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).dineroEntregado)).toBe(0)
    })

    it('dos confirmaciones concurrentes con el mismo offlineId: un hecho, un cobro', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 5 })
      const comprador = await testPrisma.cliente.create({ data: { nombre: 'QA1335 concurrencia', telefono: '3000001335', direccion: 'Calle sintética', activo: true } })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { clienteId: comprador.id } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { clienteId: comprador.id } })
      await testPrisma.pago.deleteMany({ where: { pedidoId: pedido.id } })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { totalPagado: 0, saldo: 5000, estadoPago: 'PENDIENTE' } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { estado: 'EMITIDA', montoPagado: 0, saldo: 5000 } })
      const input = { id: emb.id, offlineId: `qa1335-concurrente-${emb.id}`, pedidos: [{ pedidoId: pedido.id,
        entregado: 'COMPLETO' as const, productosEntregados: entregaDe('PACA_AGUA', 5),
        pagos: [{ metodo: 'EFECTIVO' as const, monto: 5000 }] }], gastos: [], dineroEntregado: 5000 }
      await Promise.all([buildUseCase().execute(input), buildUseCase().execute(input)])
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, entregasExigibles: true, pagos: true } })
      expect(p.entregasExigibles).toHaveLength(1)
      expect(p.pagos).toHaveLength(1)
      expect(Number(p.pagos[0].monto)).toBe(5000)
      expect(Number(p.saldo)).toBe(0)
      expect(p.cPacaAguaEnt).toBe(5)
      expect(p.factura!.fecha).toEqual(p.entregadoAt)
      expect(Number((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).dineroEntregado)).toBe(5000)
    })

    it('dos columnas históricas de botellón: hecho exacto, exigible completo acotado al saldo', async () => {
      const emb = await crearEmbarque({ BOTELLON: 4 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'BOTELLON', cantPedido: 2 })
      await testPrisma.pago.deleteMany({ where: { pedidoId: pedido.id } })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: {
        cBotellonFabPed: 2, precioBotellonFab: 7500, cBotellonDomPed: 2, precioBotellonDom: 8000,
        total: 31000, totalPagado: 0, saldo: 31000, estadoPago: 'PENDIENTE',
      } })
      await testPrisma.pedidoItem.updateMany({ where: { pedidoId: pedido.id }, data: { cantPedido: 4, subtotal: 31000 } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { subtotal: 31000, total: 31000, montoPagado: 0, saldo: 31000, estado: 'EMITIDA' } })
      const r = await buildUseCase().execute({ id: emb.id, pedidos: [{ pedidoId: pedido.id,
        entregado: 'COMPLETO', productosEntregados: { ...SIN_ENTREGA, cBotellonFabEnt: 2, cBotellonDomEnt: 2 }, pagos: [] }], gastos: [], dineroEntregado: 0 })
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { entregasExigibles: true, items: true } })
      expect(r.totalVentas).toBe(31000)
      expect(p.entregasExigibles).toHaveLength(1)
      expect(Number(p.entregasExigibles[0].valorEntregado)).toBe(31000)
      expect(p.entregasExigibles[0].lineas).toEqual([
        { producto: 'BOTELLON', cantidad: 2, precioCents: 750000, precioUnitario: 7500, cantidadPrevia: 0 },
        { producto: 'BOTELLON', cantidad: 2, precioCents: 800000, precioUnitario: 8000, cantidadPrevia: 0 },
      ])
      const { leerExigibles } = await import('@/lib/entregas-exigibles-db')
      expect((await leerExigibles(testPrisma, { id: pedido.id })).get(pedido.id)).toBe(31000)
      expect(p.items[0].cantEntrega).toBe(4)
    })

    it('segundo parcial de otro día: conserva primera fecha conocida y solo registra las unidades nuevas', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 3 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10, entAcum: 4 })
      const ayer = new Date(Date.now() - 86400000)
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { entregadoAt: ayer } })
      const previo = await testPrisma.entregaExigible.create({ data: { pedidoId: pedido.id, eventoId: 'parcial-dia-previo',
        entregadoAt: ayer, valorEntregado: 4000, lineas: [{ producto: 'PACA_AGUA', cantidad: 4, precioCents: 100000, precioUnitario: 1000, cantidadPrevia: 0 }] } })
      const flagAnterior = process.env.EMBARQUE_ENTREGA_VIVA_DESDE
      process.env.EMBARQUE_ENTREGA_VIVA_DESDE = '2000-01-01T00:00:00Z'
      try {
        await buildUseCase().execute({ id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'PARCIAL',
          productosEntregados: entregaDe('PACA_AGUA', 3), pagos: [] }], gastos: [], dineroEntregado: 0 })
      } finally {
        if (flagAnterior === undefined) delete process.env.EMBARQUE_ENTREGA_VIVA_DESDE
        else process.env.EMBARQUE_ENTREGA_VIVA_DESDE = flagAnterior
      }
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { entregasExigibles: { orderBy: { entregadoAt: 'asc' } } } })
      expect(p.entregadoAt).toEqual(ayer)
      expect(p.estadoEntrega).toBe('PENDIENTE')
      expect(p.cPacaAguaEnt).toBe(7)
      expect(p.entregasExigibles).toHaveLength(2)
      expect(p.entregasExigibles[0]).toEqual(previo)
      expect(p.entregasExigibles[1].entregadoAt.getTime()).toBeGreaterThan(ayer.getTime())
      expect(Number(p.entregasExigibles[1].valorEntregado)).toBe(3000)
      const { leerFuentesComisionRepartidor } = await import('@/lib/comision-repartidor')
      const com = await leerFuentesComisionRepartidor(testPrisma, emb.trabajadorId, ayer, new Date(Date.now() + 1000))
      expect(com.fuentes.filter(f => f.origen === 'SIN_EMBARQUE')).toHaveLength(0)
      expect(com.fuentes.reduce((n, f) => n + f.unidades.agua, 0)).toBe(3)
    })

    it('rechazo posterior del cobro excedido revierte también el hecho nuevo', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 5 })
      const { pedido, factura } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 5 })
      const comprador = await testPrisma.cliente.create({ data: { nombre: 'QA1335 rollback', telefono: '3000001336', direccion: 'Calle sintética', activo: true } })
      await testPrisma.pedido.update({ where: { id: pedido.id }, data: { clienteId: comprador.id } })
      await testPrisma.factura.update({ where: { id: factura.id }, data: { clienteId: comprador.id } })
      const previo = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, pagos: true, entregasExigibles: true } })
      await expect(buildUseCase().execute({ id: emb.id, pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO',
        productosEntregados: entregaDe('PACA_AGUA', 5), pagos: [{ metodo: 'EFECTIVO', monto: 1 }] }], gastos: [], dineroEntregado: 1 })).rejects.toThrow(/PAGOS_EXCEDIDOS/)
      expect(await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id }, include: { factura: true, pagos: true, entregasExigibles: true } })).toEqual(previo)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('EN_RUTA')
    })

    it('flag OFF: conserva hecho físico, sin activar la proyección financiera', async () => {
      const prior=process.env.FIADO_ENTREGA_PARCIAL
      try {
        process.env.FIADO_ENTREGA_PARCIAL='false'
        const emb=await crearEmbarque({PACA_AGUA:5})
        const {pedido}=await crearPedidoPrepago({embarqueId:emb.id,producto:'PACA_AGUA',cantPedido:5})
        await buildUseCase().execute({id:emb.id,pedidos:[{pedidoId:pedido.id,entregado:'COMPLETO',productosEntregados:entregaDe('PACA_AGUA',5),pagos:[]}],gastos:[],dineroEntregado:0})
        const p=await testPrisma.pedido.findUniqueOrThrow({where:{id:pedido.id},include:{factura:true,entregasExigibles:true}})
        expect(p.entregadoAt).not.toBeNull(); expect(p.factura!.fecha).toEqual(p.entregadoAt)
        // #1241: persistir evidencia física no activa el comportamiento financiero.
        expect(p.entregasExigibles).toHaveLength(1)
        expect(p.entregasExigibles[0]).toMatchObject({eventoId:`cierre:${emb.id}:${pedido.id}`,entregadoAt:p.entregadoAt})
        const { leerExigibles } = await import('@/lib/entregas-exigibles-db')
        expect((await leerExigibles(testPrisma,{id:pedido.id})).get(pedido.id)).toBe(0)
        const emb2=await crearEmbarque({PACA_AGUA:4})
        const {pedido:pendiente,factura}=await crearPedidoPrepago({embarqueId:emb2.id,producto:'PACA_AGUA',cantPedido:10})
        await testPrisma.pago.deleteMany({where:{pedidoId:pendiente.id}})
        await testPrisma.pedido.update({where:{id:pendiente.id},data:{totalPagado:0,saldo:10000,estadoPago:'PENDIENTE'}})
        await testPrisma.factura.update({where:{id:factura.id},data:{montoPagado:0,saldo:10000,estado:'EMITIDA'}})
        await buildUseCase().execute({id:emb2.id,pedidos:[{pedidoId:pendiente.id,entregado:'PARCIAL',productosEntregados:entregaDe('PACA_AGUA',4),pagos:[]}],gastos:[],dineroEntregado:0})
        expect(await testPrisma.entregaExigible.count({where:{pedidoId:pendiente.id}})).toBe(1)
        expect((await leerExigibles(testPrisma,{id:pendiente.id})).get(pendiente.id)).toBe(0)
        const parcial=await testPrisma.pedido.findUniqueOrThrow({where:{id:pendiente.id},include:{factura:true,pagos:true}})
        expect(parcial.estadoEntrega).toBe('PENDIENTE')
        expect(parcial.estadoPago).toBe('PENDIENTE')
        expect(Number(parcial.totalPagado)).toBe(0);expect(Number(parcial.saldo)).toBe(10000)
        expect(Number(parcial.factura!.montoPagado)).toBe(0);expect(Number(parcial.factura!.saldo)).toBe(10000)
        expect(parcial.pagos).toHaveLength(0)

      } finally { if(prior===undefined) delete process.env.FIADO_ENTREGA_PARCIAL; else process.env.FIADO_ENTREGA_PARCIAL=prior }
    })
  })

  // ── Guardas: pasan hoy y deben seguir pasando tras el fix ───────────────
  describe('Guardas (verdes hoy)', () => {
    it('[GUARDA] prueba 6: cobro previo 100% y entrega física ahora → sin Pago nuevo, saldo 0, sin fiado', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })

      await buildUseCase().execute({
        id: emb.id,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO', productosEntregados: entregaDe('PACA_AGUA', 10), pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      })

      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedido.id } })
      expect(Number(p.total)).toBe(10_000)
      expect(Number(p.totalPagado)).toBe(10_000)
      expect(Number(p.saldo)).toBe(0)
      expect(p.estadoEntrega).toBe('ENTREGADO')
      expect(await testPrisma.pago.count({ where: { pedidoId: pedido.id } })).toBe(1)
      expect(await testPrisma.pago.count({ where: { embarqueId: emb.id } })).toBe(0)
    })

    it('[GUARDA] prueba 10 (replay): el mismo cierre con el mismo offlineId no duplica pedidos, pagos ni movimientos', async () => {
      const emb = await crearEmbarque({ PACA_AGUA: 10 })
      const { pedido } = await crearPedidoPrepago({ embarqueId: emb.id, producto: 'PACA_AGUA', cantPedido: 10 })
      const input = {
        id: emb.id,
        offlineId: `pr0-replay-${emb.id}`,
        pedidos: [{ pedidoId: pedido.id, entregado: 'COMPLETO' as const, productosEntregados: entregaDe('PACA_AGUA', 10), pagos: [] }],
        gastos: [],
        dineroEntregado: 0,
      }

      await buildUseCase().execute(input)
      const movs1 = await testPrisma.embarqueMovimiento.count({ where: { embarqueId: emb.id } })
      const pagos1 = await testPrisma.pago.count({ where: { pedidoId: pedido.id } })
      await buildUseCase().execute(input)

      expect(await testPrisma.embarqueMovimiento.count({ where: { embarqueId: emb.id } })).toBe(movs1)
      expect(await testPrisma.pago.count({ where: { pedidoId: pedido.id } })).toBe(pagos1)
    })
  })
})
