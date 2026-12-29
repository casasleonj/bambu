import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ResumenConsulta } from "../resumen-consulta";
import type {
  FiltrosConsultaPedidos,
  ResumenConsultaPedidos,
} from "@/lib/pedidos-consulta";

const resumen = {
  importe: 95500,
  pagado: 20000,
  saldo: 75500,
  fiado: 0,
  pendienteEntrega: 0,
  productos: [],
  entregasPorConciliar: 0,
  cobros: null,
} as unknown as ResumenConsultaPedidos;
const filtros = {
  all: true,
  canal: ["PUNTO", "DOMICILIO"],
  repartidorId: [],
  fechaBase: "pedido",
} as unknown as FiltrosConsultaPedidos;

function movil(esMovil: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (q: string) => ({
      matches: esMovil && q.includes("max-width"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
}

describe("ResumenConsulta colapsable", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("#836 separa faltante de hoy y remanente futuro en resumen cerrado y abierto", () => {
    movil(true);
    const c = (porGestionar: number, entregadasHoy: number, faltan: number) => ({ porGestionar, ajustes: 0, entregadasHoy, faltan });
    const r = { ...resumen,
      operacionDia: { total: 3, productos: [] },
      balanceOperativo: {
        productos: [{ producto: "PACA_AGUA", grupos: { pedidosHoy: c(13, 3, 10), pendientesAnteriores: c(5, 0, 5), parcialesAnteriores: c(0, 0, 0) },
          total: c(18, 3, 15), anticipadas: { entregadasHoy: 3, faltanFuturas: 17 } }],
        pedidosUnicos: { pedidosHoy: 2, pendientesAnteriores: 1, parcialesAnteriores: 0, total: 3 },
        porConciliar: { pedidosSinDesglose: 0, pedidosInconsistentes: 0, edicionesSinCantidades: 0 },
      }
    } as ResumenConsultaPedidos;
    const hoy = { ...filtros, all: false, desde: "2026-11-22", hasta: "2026-11-22", canal: [] } as FiltrosConsultaPedidos;
    render(<ResumenConsulta resumen={r} filtros={hoy} />);
    const linea = screen.getByTestId("consulta-faltan-hoy-PACA_AGUA");
    expect(linea).toHaveTextContent("faltan hoy 15");
    expect(linea).toHaveTextContent("17 previstos después de hoy");
    expect(screen.getByTestId("consulta-resumen-linea")).toHaveTextContent("Importe por fecha del pedido");
    fireEvent.click(screen.getByTestId("consulta-resumen-alternar"));
    expect(screen.getByTestId("faltan-PACA_AGUA")).toHaveTextContent("15");
    expect(screen.getByTestId("anticipadas-PACA_AGUA")).toHaveTextContent("3 entregadas antes de la fecha prevista");
    expect(screen.getByTestId("anticipadas-PACA_AGUA")).toHaveTextContent("17 quedan para después de hoy");
  });

  it("en móvil empieza cerrado, con la línea corta", () => {
    movil(true);
    render(<ResumenConsulta resumen={resumen} filtros={filtros} />);
    const boton = screen.getByTestId("consulta-resumen-alternar");
    expect(boton).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("consulta-resumen-linea")).toHaveTextContent("Por cobrar de lo entregado");
    expect(document.getElementById("consulta-resumen-detalle")).toHaveAttribute("hidden");
  });

  it("en escritorio empieza abierto", () => {
    movil(false);
    render(<ResumenConsulta resumen={resumen} filtros={filtros} />);
    expect(screen.getByTestId("consulta-resumen-alternar")).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByTestId("consulta-resumen-linea")).toBeNull();
  });

  it("al abrirlo en móvil se recuerda en este dispositivo", () => {
    movil(true);
    const { unmount } = render(<ResumenConsulta resumen={resumen} filtros={filtros} />);
    fireEvent.click(screen.getByTestId("consulta-resumen-alternar"));
    expect(screen.getByTestId("consulta-resumen-alternar")).toHaveAttribute("aria-expanded", "true");
    unmount();
    render(<ResumenConsulta resumen={resumen} filtros={filtros} />);
    expect(screen.getByTestId("consulta-resumen-alternar")).toHaveAttribute("aria-expanded", "true");
  });
  it("muestra 581 entregadas hoy y explica por qué no son las 571 de pedidos fechados hoy", () => {
    movil(true);
    const conOperacion = {
      ...resumen,
      productos: [{ producto: "PACA_AGUA", pedidas: 571, entregadas: 571 }],
      operacionDia: {
        total: 581,
        productos: [{
          producto: "PACA_AGUA",
          entregadasHoy: 581,
          dePedidosFecha: 571,
          dePedidosAnteriores: 10,
          porConciliarOrigen: 0,
        }],
      },
    };
    const historicos = { ...filtros, all: false, desde: "2026-11-21", hasta: "2026-11-21", canal: [] } as FiltrosConsultaPedidos;
    render(<ResumenConsulta resumen={conOperacion} filtros={historicos} />);
    expect(screen.getByTestId("consulta-total-fisico-hoy")).toHaveTextContent("581");
    fireEvent.click(screen.getByTestId("consulta-resumen-alternar"));
    expect(screen.getByTestId("consulta-resumen-operacion-hoy")).toHaveTextContent("2026-11-21: 581 productos");
    expect(screen.getByTestId("consulta-resumen-operacion-hoy")).toHaveTextContent("571 de pedidos fechados ese día");
    expect(screen.getByTestId("consulta-resumen-operacion-hoy")).toHaveTextContent("10 de pedidos anteriores");
    // #853 Fase 2: los acumulados de pedidos fechados ese día ya no se muestran en esta vista.
    expect(screen.queryByTestId("consulta-cohorte-fecha-pedido")).toBeNull();
    expect(screen.queryByTestId("consulta-productos-resumen")).toBeNull();
    expect(screen.queryByText(/Ver acumulados de pedidos fechados/)).toBeNull();
    expect(screen.queryByText(/571 pedidas/)).toBeNull();
  });

  it("nunca muestra un origen en cero: «0 de pedidos anteriores» no aparece", () => {
    movil(true);
    const conOperacion = {
      ...resumen,
      operacionDia: {
        total: 581,
        productos: [
          { producto: "BOTELLON", entregadasHoy: 1, dePedidosFecha: 1, dePedidosAnteriores: 0, porConciliarOrigen: 0 },
          { producto: "PACA_AGUA", entregadasHoy: 578, dePedidosFecha: 568, dePedidosAnteriores: 10, porConciliarOrigen: 0 },
          { producto: "PACA_HIELO", entregadasHoy: 2, dePedidosFecha: 2, dePedidosAnteriores: 0, porConciliarOrigen: 0 },
        ],
      },
    };
    const historicos = { ...filtros, all: false, desde: "2026-11-21", hasta: "2026-11-21", canal: [] } as FiltrosConsultaPedidos;
    render(<ResumenConsulta resumen={conOperacion} filtros={historicos} />);
    fireEvent.click(screen.getByTestId("consulta-resumen-alternar"));
    const bloque = screen.getByTestId("consulta-resumen-operacion-hoy");
    expect(bloque).not.toHaveTextContent(/\b0 de /);
    expect(bloque.querySelector('[data-producto-hoy="BOTELLON"]')).toHaveTextContent("1 de pedidos fechados ese día");
    expect(bloque.querySelector('[data-producto-hoy="PACA_HIELO"]')).toHaveTextContent("2 de pedidos fechados ese día");
    expect(bloque.querySelector('[data-producto-hoy="PACA_AGUA"]')).toHaveTextContent(
      "568 de pedidos fechados ese día · 10 de pedidos anteriores",
    );
    // Un día pasado no muestra «por gestionar» ni «faltan».
    expect(bloque).not.toHaveTextContent(/faltan|por gestionar/);
  });

  it("cuando falla la lectura física no muestra un cero ficticio", () => {
    movil(true);
    render(<ResumenConsulta resumen={{ ...resumen, operacionDiaError: true }} filtros={filtros} />);
    expect(screen.getByText("Entregas de la fecha consultada por conciliar")).toBeInTheDocument();
    expect(screen.queryByTestId("consulta-total-fisico-hoy")).toBeNull();
  });

});

describe("ResumenConsulta · Operación de hoy (#853 Fase 2)", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());
  const dia = { ...filtros, all: false, desde: "2026-11-22", hasta: "2026-11-22", canal: [] } as FiltrosConsultaPedidos;
  const c = (porGestionar: number, ajustes: number, entregadasHoy: number, faltan: number) => ({ porGestionar, ajustes, entregadasHoy, faltan });
  const balance = {
    productos: [
      {
        producto: "PACA_AGUA",
        grupos: { pedidosHoy: c(410, 0, 262, 148), pendientesAnteriores: c(50, 0, 40, 10), parcialesAnteriores: c(20, 0, 15, 5) },
        total: c(480, 0, 317, 163),
      },
      {
        producto: "PACA_HIELO",
        grupos: { pedidosHoy: c(24, 0, 22, 2), pendientesAnteriores: c(0, 0, 0, 0), parcialesAnteriores: c(0, 0, 0, 0) },
        total: c(24, 0, 22, 2),
      },
      {
        producto: "BOTELLON",
        grupos: { pedidosHoy: c(1, 0, 1, 0), pendientesAnteriores: c(0, 0, 0, 0), parcialesAnteriores: c(0, 0, 0, 0) },
        total: c(1, 0, 1, 0),
      },
    ],
    pedidosUnicos: { pedidosHoy: 120, pendientesAnteriores: 6, parcialesAnteriores: 3, total: 129 },
    porConciliar: { pedidosSinDesglose: 1, pedidosInconsistentes: 0, edicionesSinCantidades: 1 },
  };
  const conBalance = (extra: Partial<ResumenConsultaPedidos> = {}) =>
    ({
      ...resumen,
      operacionDia: { total: 340, productos: [] },
      balanceOperativo: balance,
      ...extra,
    }) as unknown as ResumenConsultaPedidos;
  const abrir = () => {
    movil(false);
    render(<ResumenConsulta resumen={conBalance()} filtros={dia} />);
  };

  it("por producto: la resta vertical muestra demanda, entregado y faltante con el título de pedidos", () => {
    abrir();
    const bloque = screen.getByTestId("consulta-resumen-operacion-hoy");
    expect(bloque).toHaveTextContent("Operación de hoy: 129 pedidos");
    const agua = bloque.querySelector('[data-producto-hoy="PACA_AGUA"]')!;
    expect(agua).toHaveTextContent("317 entregadas");
    // #1034: la demanda se muestra EN BRUTO (480), no ya descontada.
    expect(screen.getByTestId("resta-PACA_AGUA")).toHaveTextContent("Lo que pidieron para hoy480");
    expect(screen.getByTestId("resta-PACA_AGUA")).toHaveTextContent("Ya se entregó−317");
    expect(screen.getByTestId("faltan-PACA_AGUA")).toHaveTextContent("163");
    expect(agua).toHaveTextContent("262 de pedidos de hoy · 40 de pendientes anteriores · 15 de parciales anteriores");
    expect(screen.getByTestId("faltan-BOTELLON")).toHaveTextContent("0");
    expect(bloque.querySelector('[data-producto-hoy="BOTELLON"]')).toHaveTextContent("1 entregada");
  });

  it("#1034: la resta se puede comprobar a mano — demanda − ajustes − entregado = faltante", () => {
    movil(false);
    // Caso del issue: 469 pidieron, 47 se cayeron, 163 salieron → faltan 259.
    const conAjuste = {
      ...balance,
      productos: [
        {
          producto: "PACA_AGUA",
          grupos: {
            pedidosHoy: c(400, -40, 100, 260),
            pendientesAnteriores: c(69, -7, 40, 22),
            parcialesAnteriores: c(0, 0, 23, -23),
          },
          total: c(469, -47, 163, 259),
        },
      ],
    };
    render(<ResumenConsulta resumen={conBalance({ balanceOperativo: conAjuste } as Partial<ResumenConsultaPedidos>)} filtros={dia} />);
    const resta = screen.getByTestId("resta-PACA_AGUA");
    expect(resta).toHaveTextContent("Lo que pidieron para hoy469");
    expect(resta).toHaveTextContent("Se canceló o se redujo−47");
    expect(resta).toHaveTextContent("Ya se entregó−163");
    expect(resta).toHaveTextContent("Falta por entregar259");
    expect(screen.getByTestId("faltan-PACA_AGUA")).toHaveTextContent("259");
    // La cifra neta (422) NO se muestra suelta: era justo la que confundía.
    expect(resta).not.toHaveTextContent("422");
    expect(469 - 47 - 163).toBe(259);
  });

  it("#1034: un ajuste al alza se muestra con + y no como «cancelado»", () => {
    movil(false);
    const conAjuste = {
      ...balance,
      productos: [
        { producto: "PACA_AGUA", grupos: { pedidosHoy: c(10, 5, 3, 12), pendientesAnteriores: c(0, 0, 0, 0), parcialesAnteriores: c(0, 0, 0, 0) }, total: c(10, 5, 3, 12) },
      ],
    };
    render(<ResumenConsulta resumen={conBalance({ balanceOperativo: conAjuste } as Partial<ResumenConsultaPedidos>)} filtros={dia} />);
    const resta = screen.getByTestId("resta-PACA_AGUA");
    expect(resta).toHaveTextContent("Se añadió después+5");
    expect(resta).not.toHaveTextContent("Se canceló o se redujo");
    expect(resta).toHaveTextContent("Falta por entregar12");
    expect(10 + 5 - 3).toBe(12);
  });

  it("#1034: con filtro Anulado/Cancelado el $ 0 se explica en pantalla", () => {
    movil(false);
    const anulados = { ...dia, estadoEntrega: ["ANULADO", "CANCELADO"], registro: "anulados" } as FiltrosConsultaPedidos;
    render(
      <ResumenConsulta
        resumen={conBalance({ importe: 0, pagado: 0, fiado: 0 })}
        filtros={anulados}
      />,
    );
    expect(screen.getByTestId("consulta-resumen-cero")).toHaveTextContent("no se cobraron");
    expect(screen.getByTestId("consulta-resumen-cero")).toHaveTextContent("El $ 0 es correcto");
  });

  it("#1034: si el resumen tiene dinero, el aviso de cero NO aparece", () => {
    movil(false);
    const anulados = { ...dia, estadoEntrega: ["ANULADO"], registro: "anulados" } as FiltrosConsultaPedidos;
    render(
      <ResumenConsulta
        resumen={conBalance({ importe: 45000, pagado: 20000, fiado: 5000 })}
        filtros={anulados}
      />,
    );
    expect(screen.queryByTestId("consulta-resumen-cero")).toBeNull();
  });

  it("un origen sin entregas no aparece en la línea y nunca hay «0 de …»", () => {
    abrir();
    const hielo = screen.getByTestId("consulta-resumen-operacion-hoy").querySelector('[data-producto-hoy="PACA_HIELO"]')!;
    expect(hielo).toHaveTextContent("22 de pedidos de hoy");
    expect(hielo).not.toHaveTextContent(/pendientes anteriores|parciales anteriores/);
    expect(screen.getByTestId("consulta-resumen-operacion-hoy")).not.toHaveTextContent(/\b0 de /);
  });

  it("«Ver por origen» muestra los tres grupos con su total y sin filas en ceros", () => {
    abrir();
    const agua = screen.getByTestId("consulta-resumen-operacion-hoy").querySelector('[data-producto-hoy="PACA_AGUA"]')!;
    expect(agua.querySelectorAll("tr[data-grupo]")).toHaveLength(3);
    expect(agua.querySelector("tfoot, tbody tr:last-child")).toHaveTextContent("480");
    const hielo = screen.getByTestId("consulta-resumen-operacion-hoy").querySelector('[data-producto-hoy="PACA_HIELO"]')!;
    expect(hielo.querySelectorAll("tr[data-grupo]")).toHaveLength(1);
    expect(agua).not.toHaveTextContent("Ajus.");
  });

  it("los ajustes aparecen solo si existen y la demanda del día los incluye", () => {
    movil(false);
    const conAjuste = {
      ...balance,
      productos: [
        {
          producto: "PACA_HIELO",
          grupos: { pedidosHoy: c(26, -2, 22, 2), pendientesAnteriores: c(8, 0, 8, 0), parcialesAnteriores: c(4, 0, 2, 2) },
          total: c(38, -2, 32, 4),
        },
      ],
    };
    render(<ResumenConsulta resumen={conBalance({ balanceOperativo: conAjuste } as Partial<ResumenConsultaPedidos>)} filtros={dia} />);
    const fila = screen.getByTestId("consulta-resumen-operacion-hoy").querySelector('[data-producto-hoy="PACA_HIELO"]')!;
    // #1034: la demanda es el bruto y el ajuste va aparte, con su signo.
    expect(screen.getByTestId("resta-PACA_HIELO")).toHaveTextContent("Lo que pidieron para hoy38");
    expect(screen.getByTestId("resta-PACA_HIELO")).toHaveTextContent("Se canceló o se redujo−2");
    expect(screen.getByTestId("resta-PACA_HIELO")).toHaveTextContent("Ya se entregó−32");
    expect(screen.getByTestId("faltan-PACA_HIELO")).toHaveTextContent("4");
    // 38 − 2 − 32 = 4: la resta se comprueba a mano.
    expect(38 - 2 - 32).toBe(4);
    expect(fila).toHaveTextContent("Ajus.");
    // Sin ajuste en el grupo: «–», no un «0» (regla del PO de no mostrar ceros).
    const celdaAjuste = (g: string) => fila.querySelector(`tr[data-grupo="${g}"]`)!.querySelectorAll("td")[2];
    expect(celdaAjuste("pendientesAnteriores")).toHaveTextContent("–");
    expect(celdaAjuste("parcialesAnteriores")).toHaveTextContent("–");
    expect(celdaAjuste("pedidosHoy")).toHaveTextContent("-2");
  });

  it("avisa los pedidos por conciliar sin asignarles pendiente inicial", () => {
    abrir();
    expect(screen.getByTestId("operacion-hoy-por-conciliar")).toHaveTextContent("2 pedidos por conciliar");
    expect(screen.getByTestId("operacion-hoy-por-conciliar")).toHaveTextContent("Entregas físicas registradas del día: 340 productos");
  });

  it("el resumen colapsado identifica faltante parcial por conciliar, no lo presenta como completo", () => {
    movil(true);
    render(<ResumenConsulta resumen={conBalance()} filtros={dia} />);
    expect(screen.getByTestId("operacion-hoy-por-conciliar-linea")).toHaveTextContent("2 pedidos por conciliar; faltante parcial.");
    expect(screen.getByTestId("consulta-faltan-hoy-PACA_AGUA")).toHaveTextContent("faltan hoy (verificadas)");
  });

  it("sin nada por gestionar ni entregas: mensaje claro, sin ceros inventados", () => {
    movil(false);
    const vacio = { productos: [], pedidosUnicos: { pedidosHoy: 0, pendientesAnteriores: 0, parcialesAnteriores: 0, total: 0 }, porConciliar: { pedidosSinDesglose: 0, pedidosInconsistentes: 0, edicionesSinCantidades: 0 } };
    render(<ResumenConsulta resumen={conBalance({ balanceOperativo: vacio } as Partial<ResumenConsultaPedidos>)} filtros={dia} />);
    expect(screen.getByTestId("operacion-hoy-vacia")).toHaveTextContent("Hoy no hay pedidos por gestionar ni entregas registradas.");
    expect(screen.queryByTestId("operacion-hoy-por-conciliar")).toBeNull();
  });

  it("si falla el balance: error con «Reintentar», sin cifras inventadas", () => {
    movil(false);
    const reintentar = vi.fn();
    render(
      <ResumenConsulta
        resumen={{ ...resumen, operacionDia: { total: 340, productos: [] }, balanceOperativoError: true } as unknown as ResumenConsultaPedidos}
        filtros={dia}
        onReintentar={reintentar}
      />,
    );
    expect(screen.getByTestId("operacion-hoy-error")).toHaveTextContent("No se pudo calcular el balance de hoy");
    expect(screen.queryByText(/faltan \d+/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(reintentar).toHaveBeenCalledTimes(1);
  });

  it("no muestra los acumulados de pedidos fechados ese día ni «Entregas físicas» cuando hay balance", () => {
    abrir();
    expect(screen.queryByTestId("consulta-cohorte-fecha-pedido")).toBeNull();
    expect(screen.queryByText(/Entregas físicas del/)).toBeNull();
  });
});

describe("ResumenConsulta · Dinero de lo entregado hoy (#853 Fase 3)", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());
  const dia = { ...filtros, all: false, desde: "2026-11-22", hasta: "2026-11-22", canal: [] } as FiltrosConsultaPedidos;
  const c = (porGestionar: number, ajustes: number, entregadasHoy: number, faltan: number) => ({ porGestionar, ajustes, entregadasHoy, faltan });
  const balance = {
    productos: [{ producto: "PACA_AGUA", grupos: { pedidosHoy: c(10, 0, 8, 2), pendientesAnteriores: c(0, 0, 0, 0), parcialesAnteriores: c(0, 0, 0, 0) }, total: c(10, 0, 8, 2) }],
    pedidosUnicos: { pedidosHoy: 1, pendientesAnteriores: 0, parcialesAnteriores: 0, total: 1 },
    porConciliar: { pedidosSinDesglose: 0, pedidosInconsistentes: 0, edicionesSinCantidades: 0 },
  };
  const economia = (extra: Record<string, unknown> = {}) => ({
    entregadoHoy: 1_250_000, pagadoDeEso: 900_000, porCobrarDeEso: 350_000,
    porConciliar: { pedidos: 0, valor: 0 }, unidadesSinPrecio: 0,
    cobrosHoy: { neto: 600_000, porConciliar: false }, ...extra,
  });
  const montar = (extra: Record<string, unknown>) => {
    movil(false);
    render(
      <ResumenConsulta
        resumen={{ ...resumen, operacionDia: { total: 8, productos: [] }, balanceOperativo: balance, ...extra } as unknown as ResumenConsultaPedidos}
        filtros={dia}
        onReintentar={vi.fn()}
      />,
    );
  };

  it("muestra entregado, pagado de eso y por cobrar de eso, y los cobros recibidos aparte", () => {
    montar({ economiaHoy: economia() });
    const e = screen.getByTestId("economia-hoy");
    expect(e).toHaveTextContent("Dinero de lo entregado hoy");
    expect(screen.getByTestId("economia-entregado")).toHaveTextContent(/1\.250\.000/);
    expect(screen.getByTestId("economia-pagado")).toHaveTextContent(/900\.000/);
    expect(screen.getByTestId("economia-por-cobrar")).toHaveTextContent(/350\.000/);
    const cobros = screen.getByTestId("economia-cobros-hoy");
    expect(cobros).toHaveTextContent("Cobros recibidos hoy");
    expect(cobros).toHaveTextContent(/600\.000/);
    expect(cobros).toHaveTextContent("no se suma a lo de arriba");
    expect(screen.queryByTestId("economia-hoy-aviso")).toBeNull();
  });

  it("con entregas sin reparto verificable: «Por conciliar», subtotales identificados y nada inventado", () => {
    montar({ economiaHoy: economia({ porConciliar: { pedidos: 2, valor: 19_000 }, unidadesSinPrecio: 8 }) });
    expect(screen.getByTestId("economia-por-cobrar")).toHaveTextContent("Por conciliar");
    const aviso = screen.getByTestId("economia-hoy-aviso");
    expect(aviso).toHaveTextContent("Subtotales identificados");
    expect(aviso).toHaveTextContent("2 pedidos");
    expect(aviso).toHaveTextContent("8 unidades sin precio verificable");
    expect(aviso).toHaveTextContent("No se inventa un total");
    // El entregado y el pagado identificado siguen siendo cifras firmes.
    expect(screen.getByTestId("economia-entregado")).toHaveTextContent(/1\.250\.000/);
  });

  it("un solo pedido por conciliar usa el singular", () => {
    montar({ economiaHoy: economia({ porConciliar: { pedidos: 1, valor: 7_000 } }) });
    expect(screen.getByTestId("economia-hoy-aviso")).toHaveTextContent("1 pedido (");
  });

  it("sin entregas hoy: lo dice, y los cobros recibidos siguen visibles aparte", () => {
    montar({ economiaHoy: economia({ entregadoHoy: 0, pagadoDeEso: 0, porCobrarDeEso: 0, cobrosHoy: { neto: 150_000, porConciliar: false } }) });
    expect(screen.getByTestId("economia-hoy-sin-entregas")).toHaveTextContent("Aún no hay entregas hoy.");
    expect(screen.queryByTestId("economia-entregado")).toBeNull();
    expect(screen.getByTestId("economia-cobros-hoy")).toHaveTextContent(/150\.000/);
  });

  it("cobros por conciliar: no muestra un total, solo el identificado", () => {
    montar({ economiaHoy: economia({ cobrosHoy: { neto: 40_000, porConciliar: true } }) });
    const cobros = screen.getByTestId("economia-cobros-hoy");
    expect(cobros).toHaveTextContent("Por conciliar");
    expect(cobros).toHaveTextContent(/identificado/);
  });

  it("si falla el dinero: error con «Reintentar» y ninguna cifra inventada", () => {
    movil(false);
    const reintentar = vi.fn();
    render(
      <ResumenConsulta
        resumen={{ ...resumen, operacionDia: { total: 8, productos: [] }, balanceOperativo: balance, economiaHoyError: true } as unknown as ResumenConsultaPedidos}
        filtros={dia}
        onReintentar={reintentar}
      />,
    );
    expect(screen.getByTestId("economia-hoy-error")).toHaveTextContent("No se pudo calcular el dinero de hoy");
    expect(screen.queryByTestId("economia-entregado")).toBeNull();
    // El balance de productos sigue disponible: el fallo del dinero no lo tumba.
    expect(screen.getByTestId("faltan-PACA_AGUA")).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(reintentar).toHaveBeenCalledTimes(1);
  });

  it("si falla el balance pero el dinero existe: el dinero se muestra en su propio bloque", () => {
    movil(false);
    render(
      <ResumenConsulta
        resumen={{ ...resumen, operacionDia: { total: 8, productos: [] }, balanceOperativoError: true, economiaHoy: economia() } as unknown as ResumenConsultaPedidos}
        filtros={dia}
      />,
    );
    expect(screen.getByTestId("consulta-resumen-economia-sola")).toBeInTheDocument();
    expect(screen.getByTestId("economia-entregado")).toHaveTextContent(/1\.250\.000/);
  });

  it("sin dinero ni error (filtros adicionales o día pasado): el bloque no existe", () => {
    montar({});
    expect(screen.queryByTestId("economia-hoy")).toBeNull();
  });

  it("«Cómo leerlo» explica que el pagado incluye pagos por confirmar y que los cobros van aparte", () => {
    montar({ economiaHoy: economia() });
    fireEvent.click(screen.getByText("ⓘ Cómo leerlo"));
    expect(screen.getByText(/incluso los que aún están por confirmar/)).toBeInTheDocument();
    expect(screen.getByText(/no se suma a lo anterior/)).toBeInTheDocument();
  });
});
