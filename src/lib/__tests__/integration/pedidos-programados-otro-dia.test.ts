// Regla del PO (dic. 23): la pestaña «Pedidos» de Hoy muestra lo de hoy y lo
// anterior aún abierto, pero NO lo programado para mañana o después, aunque se
// haya creado hoy: eso cuenta en su día. Antes, solo los pedidos antiguos
// reprogramados salían (#927); los creados hoy para mañana seguían contando hoy.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from "./setup";
import { consultarPedidos } from "@/lib/pedidos-consulta.repository";
import { leerFiltrosConsulta } from "@/lib/pedidos-consulta";
import { todayStringBogota } from "@/lib/dates";

const HOY = todayStringBogota();
const en = (dia: string, hh: string) => new Date(`${dia}T${hh}:00-05:00`);
const dia = (n: number) => new Date(+en(HOY, "12:00") + n * 86400000)
  .toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
const MANANA = dia(1), AYER = dia(-1);
const PRODUCTO = "PACA_HIELO";
type Estado = "PENDIENTE" | "EN_RUTA" | "NO_ENTREGADO" | "ENTREGADO";

let adminId: string;
const ids: Record<string, string> = {};

async function pedido(o: {
  creado: string; entrega?: Date | null; estado?: Estado; demanda?: number; entregadoHoy?: number;
}) {
  const estado = o.estado ?? "PENDIENTE";
  const demanda = o.demanda ?? 3;
  const entregado = estado === "ENTREGADO" ? demanda : (o.entregadoHoy ?? 0);
  const cliente = await testPrisma.cliente.create({ data: { nombre: `prog ${randomUUID()}`, telefono: randomUUID() } });
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente.id, createdById: adminId, canal: "DOMICILIO",
      fecha: en(o.creado, "08:00"), createdAt: en(o.creado, "08:00"),
      ...(o.entrega ? { fechaEntrega: o.entrega } : {}),
      estado: estado === "ENTREGADO" ? "ENTREGADO" : "PENDIENTE", estadoEntrega: estado, estadoPago: "PENDIENTE",
      entregadoAt: estado === "ENTREGADO" ? en(HOY, "09:00") : null,
      total: 1000 * demanda, totalPagado: 0, saldo: 1000 * demanda,
      items: { create: { producto: PRODUCTO, cantPedido: demanda, cantEntrega: entregado, precio: 1000, subtotal: 1000 * demanda } },
    },
  });
  if (entregado > 0)
    await testPrisma.historial.create({
      data: {
        entidad: "Pedido", registroId: p.id, accion: "UPDATE", fecha: en(HOY, "09:00"),
        datos: JSON.stringify({
          accion: "ENTREGA_OFICINA",
          consultaEntrega: {
            version: 1, precisionFecha: "INSTANTE", fecha: en(HOY, "09:00").toISOString(),
            repartidorId: null, cantidades: [{ producto: PRODUCTO, cantidad: entregado }],
          },
        }),
      },
    });
  return p.id;
}

const consulta = (extra: Record<string, string> = {}) => consultarPedidos(
  leerFiltrosConsulta(new URLSearchParams({ desde: HOY, hasta: HOY, agrupar: "", pageSize: "100", ...extra }), HOY),
  "ADMIN", testPrisma,
);
const lista = async (extra: Record<string, string> = {}) => {
  const r = await consulta(extra);
  return { r, ids: r.pedidos.map((p) => p.id) };
};

describe("Pedidos de Hoy: lo programado para otro día cuenta en su día (Postgres real)", () => {
  beforeAll(async () => {
    await resetAndSeed();
    adminId = (await getAdminUser()).id;
    ids.hoySinFecha = await pedido({ creado: HOY });
    ids.hoyParaHoy = await pedido({ creado: HOY, entrega: en(HOY, "12:00") });
    ids.hoyParaManana = await pedido({ creado: HOY, entrega: en(MANANA, "12:00") });
    ids.hoyParaMananaMedianoche = await pedido({ creado: HOY, entrega: en(MANANA, "00:00") });
    ids.hoyParaEnTresDias = await pedido({ creado: HOY, entrega: en(dia(3), "12:00") });
    ids.hoyParaMananaEnRuta = await pedido({ creado: HOY, entrega: en(MANANA, "12:00"), estado: "EN_RUTA" });
    ids.hoyParaMananaNoEntregado = await pedido({ creado: HOY, entrega: en(MANANA, "12:00"), estado: "NO_ENTREGADO" });
    ids.hoyParaMananaEntregadoHoy = await pedido({ creado: HOY, entrega: en(MANANA, "12:00"), estado: "ENTREGADO" });
    ids.hoyParaMananaParcialHoy = await pedido({ creado: HOY, entrega: en(MANANA, "12:00"), entregadoHoy: 1 });
    ids.ayerNoEntregado = await pedido({ creado: AYER, entrega: en(AYER, "12:00"), estado: "NO_ENTREGADO" });
    ids.ayerParaHoy = await pedido({ creado: AYER, entrega: en(HOY, "15:00") });
    ids.ayerParaManana = await pedido({ creado: AYER, entrega: en(MANANA, "12:00") });
  }, 120000);
  afterAll(disconnect);

  const programados = () => [
    ids.hoyParaManana, ids.hoyParaMananaMedianoche, ids.hoyParaEnTresDias,
    ids.hoyParaMananaEnRuta, ids.hoyParaMananaNoEntregado,
  ];

  it("la lista de Hoy deja fuera lo creado hoy para mañana o después, y su total también", async () => {
    const { r, ids: lista1 } = await lista();
    expect(r.actividadIntegrada).toBe(true);
    for (const id of programados()) expect(lista1).not.toContain(id);
    expect(lista1).not.toContain(ids.ayerParaManana); // #927 se conserva
    expect(lista1.sort()).toEqual([
      ids.hoySinFecha, ids.hoyParaHoy, ids.hoyParaMananaEntregadoHoy, ids.hoyParaMananaParcialHoy,
      ids.ayerNoEntregado, ids.ayerParaHoy,
    ].sort());
    expect(r.total).toBe(6);
  });

  it("lo entregado hoy (completo o en parte) sigue siendo actividad de hoy aunque estuviera para mañana", async () => {
    const { ids: l } = await lista();
    expect(l).toContain(ids.hoyParaMananaEntregadoHoy);
    expect(l).toContain(ids.hoyParaMananaParcialHoy);
  });

  it("no se pierde: el foco «Programados» los muestra", async () => {
    const { ids: l } = await lista({ foco: "programados" });
    for (const id of programados()) expect(l).toContain(id);
    expect(l).toContain(ids.ayerParaManana);
    expect(l).not.toContain(ids.hoySinFecha);
  });

  it("otras consultas no cambian: un rango de varios días sigue listando por fecha del pedido", async () => {
    const { ids: l } = await lista({ desde: AYER, hasta: HOY });
    for (const id of programados()) expect(l).toContain(id);
  });

  it("el resumen comercial del día sigue por fecha del pedido (no cambia)", async () => {
    const { r } = await lista({ resumen: "1" });
    // Todos los creados hoy (9 pedidos) con sus importes: 9 × 3.000.
    expect(r.resumen!.importe).toBe(27000);
  });

  it("«Operación de hoy» solo cuenta la entrega anticipada, no los remanentes futuros", async () => {
    const { r } = await lista({ resumen: "1" });
    const b = r.resumen!.balanceOperativo!;
    const fila = b.productos.find((p) => p.producto === PRODUCTO)!;
    // De hoy: sin fecha 3 + para hoy 3 + entrega anticipada 3 + parcial anticipada 1 = 10.
    expect(fila.grupos.pedidosHoy.porGestionar).toBe(10);
    expect(fila.grupos.pedidosHoy.faltan).toBe(6);
    expect(fila.anticipadas).toEqual({ entregadasHoy: 4, faltanFuturas: 2 });
    expect(fila.grupos.pedidosHoy.entregadasHoy).toBe(4);
    // Anteriores: no entregado ayer 3 + ayer para hoy 3 (ayer para mañana queda fuera, #927).
    expect(fila.grupos.pendientesAnteriores.porGestionar).toBe(6);
    expect(b.pedidosUnicos.total).toBe(6);
    expect(fila.total.faltan).toBe(12);
    expect(r.resumen!.operacionDia!.productos.find(p => p.producto === PRODUCTO)?.entregadasHoy).toBe(4);

    const agrupada = await consulta({ resumen: "1", agrupar: "barrio" });
    expect(agrupada.resumen!.balanceOperativo).toEqual(b);
    expect(agrupada.resumen!.importe).toBe(r.resumen!.importe);

    // #836 es el foco por fecha prometida explícita, no toda la actividad de Hoy.
    const prevista = await lista({ foco: "paraHoy", resumen: "1" });
    expect(prevista.ids).not.toContain(ids.hoyParaMananaParcialHoy);
    expect(prevista.r.resumen?.balanceOperativo).toBeUndefined();
  });

  it("reprogramar tras una entrega y reducir demanda preserva la actividad física y aplaza el remanente", async () => {
    const id = await pedido({ creado: AYER, entrega: en(HOY, "11:00"), demanda: 25, entregadoHoy: 3 });
    const antes = (await consulta({ resumen: "1" })).resumen!.balanceOperativo!.productos.find(p => p.producto === PRODUCTO)!;
    expect(antes.total.faltan).toBe(34); // 12 existentes + 22 de este pedido.
    await testPrisma.pedido.update({ where: { id }, data: { fechaEntrega: en(MANANA, "12:00") } });
    await testPrisma.pedidoItem.updateMany({ where: { pedidoId: id }, data: { cantPedido: 20 } });
    await testPrisma.historial.create({ data: {
      entidad: "Pedido", registroId: id, accion: "UPDATE", fecha: en(HOY, "10:00"),
      datos: JSON.stringify({ consultaDemanda: { version: 1, tipo: "EDICION",
        antes: [{ producto: PRODUCTO, cantidad: 25 }], despues: [{ producto: PRODUCTO, cantidad: 20 }],
      } }),
    } });
    const r = (await consulta({ resumen: "1" })).resumen!;
    const fila = r.balanceOperativo!.productos.find(p => p.producto === PRODUCTO)!;
    expect(fila.total.faltan).toBe(12);
    expect(fila.total.ajustes).toBe(0);
    expect(fila.total.entregadasHoy).toBe(7);
    expect(fila.anticipadas).toEqual({ entregadasHoy: 7, faltanFuturas: 19 });
    expect(r.operacionDia!.productos.find(p => p.producto === PRODUCTO)?.entregadasHoy).toBe(7);
  });

  it("cancelado futuro sin entregas no aumenta cola; cancelado parcial sin desglose queda por conciliar", async () => {
    const vacio = await pedido({ creado: AYER, entrega: en(MANANA, "12:00"), demanda: 20 });
    const parcial = await pedido({ creado: AYER, entrega: en(MANANA, "12:00"), demanda: 20, entregadoHoy: 3 });
    for (const [id, entregado] of [[vacio, 0], [parcial, 3]] as const) {
      await testPrisma.pedido.update({ where: { id }, data: { estado: "CANCELADO", estadoEntrega: "CANCELADO", estadoPago: "ANULADO", total: 0, totalPagado: 0, saldo: 0 } });
      await testPrisma.historial.create({ data: {
        entidad: "Pedido", registroId: id, accion: "UPDATE", fecha: en(HOY, "10:00"),
        datos: JSON.stringify({ consultaDemanda: { version: 1, tipo: "CANCELACION",
          antes: [{ producto: PRODUCTO, cantidad: 20 }], despues: [{ producto: PRODUCTO, cantidad: entregado }],
        } }),
      } });
    }
    const b = (await consulta({ resumen: "1" })).resumen!.balanceOperativo!;
    expect(b.productos.find(p => p.producto === PRODUCTO)!.total.faltan).toBe(12);
    expect(b.porConciliar.pedidosSinDesglose).toBe(1);
  });

});
