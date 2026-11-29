import { describe, expect, it } from "vitest";
import { esGestionPendientePedido } from "../pedidos-gestion-pendiente";

describe("#1052 visibilidad operativa de Recorrido y Cercanía", () => {
  const base = {
    canal: "DOMICILIO",
    clienteId: "cliente-con-identidad",
    origen: "PEDIDO",
    estado: "PENDIENTE",
    estadoEntrega: "PENDIENTE",
    estadoPago: "PENDIENTE",
    saldo: 0,
  };

  it("conserva domicilios pendientes y parciales, aunque se hayan pagado anticipadamente", () => {
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "PENDIENTE", estadoPago: "PAGADO" })).toBe(true);
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "EN_RUTA", estadoPago: "PAGADO" })).toBe(true);
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "NO_ENTREGADO" })).toBe(true);
  });

  it("incluye #1608 ($6.900) y #1648 ($92.000) por cobro, sin mercancía por repartir", () => {
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "ENTREGADO", saldo: 6900, estadoPago: "PARCIAL" })).toBe(true);
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "ENTREGADO", saldo: 92000, estadoPago: "PENDIENTE" })).toBe(true);
  });

  it("excluye entregados y pagados y cualquier cancelado/anulado", () => {
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "ENTREGADO", estadoPago: "PAGADO", saldo: 0 })).toBe(false);
    expect(esGestionPendientePedido({ ...base, estado: "ANULADO", saldo: 10000 })).toBe(false);
    expect(esGestionPendientePedido({ ...base, estadoEntrega: "CANCELADO", saldo: 10000 })).toBe(false);
    expect(esGestionPendientePedido({ ...base, estadoPago: "ANULADO", saldo: 10000 })).toBe(false);
  });

  it("excluye las ventas anónimas en punto y en ruta, aunque tengan saldo", () => {
    expect(esGestionPendientePedido({
      ...base, clienteId: "CONSUMIDOR_FINAL", origen: "VENTA_RAPIDA",
      canal: "PUNTO", estadoEntrega: "ENTREGADO", saldo: 10000,
    })).toBe(false);
    expect(esGestionPendientePedido({
      ...base, clienteId: "CONSUMIDOR_FINAL", origen: "VENTA_LIBRE",
      canal: "PUNTO", estadoEntrega: "ENTREGADO", saldo: 10000,
    })).toBe(false);
  });

  it("excluye venta libre aun con cliente identificado y deuda: ya ocurrió en ruta", () => {
    expect(esGestionPendientePedido({
      ...base, clienteId: "cliente-registrado", origen: "VENTA_LIBRE",
      canal: "DOMICILIO", estadoEntrega: "ENTREGADO", saldo: 10000,
    })).toBe(false);
  });

  it("no crea una visita para pedido no entregado en PUNTO; conserva punto entregado con deuda", () => {
    expect(esGestionPendientePedido({ ...base, canal: "PUNTO", saldo: 5000 })).toBe(false);
    expect(esGestionPendientePedido({
      ...base, canal: "PUNTO", estadoEntrega: "ENTREGADO", saldo: 5000,
    })).toBe(true);
  });

  it("no confunde un domicilio de Consumidor Final con una venta anónima de mostrador", () => {
    expect(esGestionPendientePedido({ ...base, clienteId: "CONSUMIDOR_FINAL", origen: "PEDIDO" })).toBe(true);
  });
});
