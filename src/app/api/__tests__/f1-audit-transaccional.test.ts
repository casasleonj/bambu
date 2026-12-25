// @tests F1 — auditoría transaccional en rutas financieras críticas
//
// Hallazgo (docs/pedidos/INVENTARIO_PEDIDOS_OPERACION_COMERCIAL.md §F1):
// `pagar-fiado`, `abonos` y `cierre` llamaban `logAudit(...)` DESPUÉS del
// commit, sin `await` y tragando el error (`.catch(() => {})` /
// `.catch(console.error)`). Un fallo de auditoría dejaba el hecho financiero
// commiteado sin evidencia.
//
// FIX: `logAudit(entry, tx)` corre DENTRO de la transacción/lock. Si la
// auditoría falla, `logAudit` re-lanza (src/lib/audit.ts) y el hecho de
// negocio hace rollback atómico (ADR-CONCURRENCIA-001 / contrato §51).
//
// Estos tests son de inspección de fuente (mismo patrón que los otros
// route tests del proyecto): verifican el ORDEN estructural, no ejecutan DB.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import ts from 'typescript'

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf-8')
}

// Inspeccionar las llamadas reales, no abarcar otras promesas posteriores
// con una regex: una notificación post-commit puede manejar su propio error.
function auditoriasTransaccionales(source: string) {
  const file = ts.createSourceFile('route.ts', source, ts.ScriptTarget.Latest, true)
  const llamadas: ts.CallExpression[] = []
  function visitar(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'logAudit') {
      llamadas.push(node)
    }
    ts.forEachChild(node, visitar)
  }
  visitar(file)
  return llamadas.length > 0 && llamadas.every(call =>
    ts.isAwaitExpression(call.parent) && call.parent.expression === call &&
    call.arguments.length === 2 && ts.isIdentifier(call.arguments[1]) && call.arguments[1].text === 'tx'
  )
}

describe('F1: detector de auditoría transaccional', () => {
  it('no confunde la captura de una notificación posterior con la auditoría', () => {
    expect(auditoriasTransaccionales('await logAudit({}, tx); void publishRealtimeEvent().catch(() => {})')).toBe(true)
  })
  it.each([
    'await logAudit({}, tx).catch(() => {})',
    'logAudit({}, tx)',
    'await logAudit({})',
    'await logAudit({}, otroTx)',
    'await logAudit({}, tx); logAudit({}, tx).catch(() => {})',
    'void publishRealtimeEvent().catch(() => {})',
  ])('rechaza auditoría ausente, no esperada, sin tx o con catch: %s', (source) => {
    expect(auditoriasTransaccionales(source)).toBe(false)
  })
})


describe('F1: pagar-fiado audita dentro del lock CARTERA', () => {
  const source = read('src/app/api/pedidos/pagar-fiado/route.ts')

  it('logAudit se llama con `tx` como segundo argumento', () => {
    expect(source).toMatch(/logAudit\(\{[\s\S]*?\},\s*tx\)/)
  })

  it('logAudit está DENTRO de withAdvisoryLock (antes del cierre del callback)', () => {
    const lockOpen = source.indexOf("withAdvisoryLock('CARTERA'")
    const auditCall = source.indexOf('await logAudit({')
    // el `return { resultado, culminados }` marca el fin
    // del trabajo dentro del lock
    const lockReturn = source.indexOf('return { resultado, culminados }')

    expect(lockOpen).toBeGreaterThan(-1)
    expect(auditCall).toBeGreaterThan(lockOpen)
    expect(auditCall).toBeLessThan(lockReturn)
  })

  it('CADA auditoría (cobro y procedencia BONO) se espera y escribe dentro de CARTERA', () => {
    // #772 añade evidencia del consumo de BONO; F1 protege la transacción,
    // no el número arbitrario de registros de auditoría.
    // #1203: el reparto (y su auditoría de BONO) vive en `cobro-fifo-aplicar`, compartido con la entrega de la
    // oficina. Se verifica en dos pasos: la ruta lo llama con `tx` dentro de CARTERA, y el módulo audita con `tx`.
    const llamadas = [...source.matchAll(/await logAudit\(\{/g)].map((m) => m.index)
    const todas = source.match(/logAudit\(\{/g) ?? []
    expect(llamadas.length).toBeGreaterThanOrEqual(1)
    expect(todas).toHaveLength(llamadas.length) // ninguna auditoría sin await
    const lockOpen = source.indexOf("withAdvisoryLock('CARTERA'")
    const lockReturn = source.indexOf('return { resultado, culminados }')
    expect(lockOpen).toBeGreaterThan(-1)
    expect(lockReturn).toBeGreaterThan(lockOpen)
    for (const [i, inicio] of llamadas.entries()) {
      const fin = source.indexOf('}, tx)', inicio)
      expect(inicio).toBeGreaterThan(lockOpen)
      expect(fin).toBeGreaterThan(inicio)
      expect(fin).toBeLessThan(lockReturn)
      if (i + 1 < llamadas.length) expect(fin).toBeLessThan(llamadas[i + 1])
    }
    for (const helper of ['await aplicarFondosAPedidos(tx,', 'await acreditarSobranteSaldoFavor(tx,']) {
      const at = source.indexOf(helper)
      expect(at).toBeGreaterThan(lockOpen)
      expect(at).toBeLessThan(lockReturn)
    }
    const modulo = read('src/lib/cobro-fifo-aplicar.ts')
    const enModulo = [...modulo.matchAll(/await logAudit\(\{/g)].map((m) => m.index)
    expect(enModulo.length).toBeGreaterThanOrEqual(2) // procedencia BONO: pedido y factura
    expect(modulo.match(/logAudit\(\{/g) ?? []).toHaveLength(enModulo.length)
    for (const inicio of enModulo) {
      const fin = modulo.indexOf('}, tx)', inicio)
      expect(fin).toBeGreaterThan(inicio)
      expect(modulo.slice(inicio, fin)).not.toMatch(/logAudit\(\{[\s\S]*logAudit\(\{/)
    }
  })
})

describe('F1: abonos audita dentro del lock CARTERA', () => {
  const source = read('src/app/api/abonos/route.ts')

  it('logAudit se llama con `tx` y sin `.catch(() => {})`', () => {
    expect(source).toMatch(/await logAudit\(\{[\s\S]*?\},\s*tx\)/)
    expect(auditoriasTransaccionales(source)).toBe(true)
  })

  it('logAudit corre DESPUÉS de crear el abono y ANTES de cerrar el callback', () => {
    const abonoCreate = source.indexOf('tx.abono.create')
    const auditCall = source.indexOf('await logAudit({')
    const lockReturn = source.indexOf('return { abono, deduped: false as const }')

    expect(abonoCreate).toBeGreaterThan(-1)
    expect(lockReturn).toBeGreaterThan(-1)
    expect(auditCall).toBeGreaterThan(abonoCreate)
    expect(auditCall).toBeLessThan(lockReturn)
  })
})

describe('F1: cierre audita dentro de $transaction', () => {
  const source = read('src/app/api/cierre/route.ts')

  it('logAudit se llama con `tx` y sin `.catch(console.error)`', () => {
    expect(source).toMatch(/await logAudit\(\{[\s\S]*?\},\s*tx\)/)
    expect(auditoriasTransaccionales(source)).toBe(true)
  })

  it('logAudit corre después de cierreDia.create y antes de cerrar la $transaction', () => {
    const cierreCreate = source.indexOf('tx.cierreDia.create')
    const auditCall = source.indexOf('await logAudit({')
    const txClose = source.indexOf('isolationLevel: Prisma.TransactionIsolationLevel.Serializable')

    expect(cierreCreate).toBeGreaterThan(-1)
    expect(auditCall).toBeGreaterThan(cierreCreate)
    expect(auditCall).toBeLessThan(txClose)
  })

  it('notifyEvent (side effect) permanece FUERA de la transacción', () => {
    const txClose = source.indexOf('timeout: 15000')
    const notify = source.indexOf('notifyEvent(NotificationEventType.CIERRE_DIA_COMPLETADO')
    expect(notify).toBeGreaterThan(txClose)
  })
})
