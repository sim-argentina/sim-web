"use client";

import { useEffect, useMemo, useState } from "react";
import { getTurnoTimerState, useNow, TURNO_BADGE_CLASS } from "@/lib/turnoTimer";
// Columna "Turnos" de las filas de reserva: legacy 15 min = 1 turno (la regla
// de siempre); v2 bloques de 10. Solo visual: no altera datos ni métricas.
import { turnosDeReserva } from "@/lib/reservasPresentacion";
// Cambio que queda en la caja al cierre: nota operativa aparte, no entra en el
// resumen del día ni en las métricas.
import CambioEnCaja from "./CambioEnCaja";
// Posnets del local (MP, PayWay, Getnet): la misma lista que reconoce Finanzas.
// La comisión NO se calcula acá: la decide el servidor al guardar.
import { POSNETS_TURNERO } from "@/lib/finanzasComisiones";

type PagoDetalle = {
  metodo_pago: string;
  monto: number | string;
  posnet_pago?: string;
};

type ClienteSugerido = {
  nombre: string;
  telefono: string;
};

type TurnoStand = {
  id: number;
  nombre?: string;
  telefono?: string;
  fecha: string;
  hora: string;
  hora_estimada_subida?: string;
  hora_subida?: string;
  hora_bajada?: string;
  simuladores?: string[] | string;
  cantidad_personas?: number;
  cantidad_minutos?: number;
  cantidad_turnos?: number;
  total?: number;
  metodo_pago?: string;
  turno_listo?: boolean;
  posnet?: string;
  posnet_pago?: string;
  pagos_detalle?: PagoDetalle[] | string;
  estado?: string;
  observaciones?: string;
  /** (B8) NULL = legacy. Se fija al crear y no cambia al editar. */
  modalidad?: string | null;
};

// (B8) Oferta del Turnero según la modalidad VIGENTE: la resuelve el servidor en
// cada carga (/api/turnos-stand/catalogo), nunca el bundle ni el reloj del navegador.
type CatalogoTurnero = {
  modalidad: "legacy" | "v2_10";
  duraciones: number[];
  minutos_por_turno: number;
  minutos_por_turno_por_modalidad: { legacy: number; v2_10: number };
  precios: Array<{ duracion: number; precio: number }>;
  legacy: { duraciones: number[]; minutos_por_turno: number } | null;
};

// Reserva web CONFIRMADA proyectada como fila operativa del Turnero. Sus datos
// comerciales son de solo lectura (fuente de verdad: dominio Reservas). Los
// campos operativos (hora_subida/hora_bajada/listo) viven en reserva_operacion.
type ReservaOp = {
  id: number;
  nombre?: string;
  telefono?: string;
  fecha: string;
  hora: string;
  simuladores?: string[] | string;
  cantidad_turnos?: number;
  duracion_minutos?: number;
  total?: number;
  estado?: string;
  mercado_pago_payment_id?: string | null;
  hora_subida?: string | null;
  hora_bajada?: string | null;
  listo?: boolean;
  /** (B3) NULL = legacy. */
  modalidad?: string | null;
};

// Fila del Turnero: turno del stand (turnos_stand) o reserva web (reservas).
// El origen determina qué operaciones están permitidas.
type FilaTurnero =
  | { origen: "stand"; hora: string; turno: TurnoStand }
  | { origen: "reserva"; hora: string; reserva: ReservaOp };

const SIMULADORES = ["Ferrari", "Alpine", "McLaren", "Red Bull"];
const POSNETS: readonly string[] = POSNETS_TURNERO;
const METODOS_PAGO = [
  { value: "qr", label: "QR" },
  { value: "efectivo", label: "Efectivo" },
  { value: "debito", label: "Débito" },
  { value: "credito", label: "Crédito" },
  { value: "transferencia", label: "Transferencia" },
];

function fechaLocalISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function horaActual() {
  const date = new Date();
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

function sumarMinutosAHora(hora: string, minutos: number) {
  if (!hora) return "";

  const [h, m] = hora.split(":").map(Number);
  const date = new Date();

  date.setHours(h, m + minutos, 0, 0);

  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

function normalizarSimuladores(simuladores?: string[] | string) {
  if (Array.isArray(simuladores)) return simuladores;

  if (typeof simuladores === "string") {
    try {
      const parsed = JSON.parse(simuladores);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function normalizarPagos(turno?: TurnoStand | null): PagoDetalle[] {
  if (!turno) return [{ metodo_pago: "qr", monto: "", posnet_pago: "" }];

  if (Array.isArray(turno.pagos_detalle) && turno.pagos_detalle.length > 0) {
    return turno.pagos_detalle.map((pago) => ({
      metodo_pago: pago.metodo_pago || "qr",
      monto: pago.monto ?? "",
      posnet_pago: pago.posnet_pago || "",
    }));
  }

  if (typeof turno.pagos_detalle === "string") {
    try {
      const parsed = JSON.parse(turno.pagos_detalle);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((pago) => ({
          metodo_pago: pago.metodo_pago || "qr",
          monto: pago.monto ?? "",
          posnet_pago: pago.posnet_pago || "",
        }));
      }
    } catch {}
  }

  return [
    {
      metodo_pago: turno.metodo_pago || "qr",
      monto: turno.total || "",
      posnet_pago: turno.posnet_pago || turno.posnet || "",
    },
  ];
}

function metodoUsaPosnet(metodo: string) {
  return metodo === "debito" || metodo === "credito" || metodo === "qr";
}

function limpiarPagosParaGuardar(pagos: PagoDetalle[]) {
  return pagos
    .map((pago) => ({
      metodo_pago: pago.metodo_pago || "qr",
      monto: Number(pago.monto) || 0,
      posnet_pago: metodoUsaPosnet(pago.metodo_pago)
        ? pago.posnet_pago || null
        : null,
    }))
    .filter((pago) => pago.monto > 0);
}

function formatearPago(pago?: string) {
  if (!pago) return "-";
  if (pago === "mixto") return "Mixto";
  if (pago === "qr") return "QR";
  if (pago === "debito") return "Débito";
  if (pago === "credito") return "Crédito";
  if (pago === "efectivo") return "Efectivo";
  if (pago === "transferencia") return "Transferencia";
  if (pago === "gratis") return "Gratis";
  return pago;
}

function formatoDinero(valor: number) {
  return `$${valor.toLocaleString("es-AR")}`;
}

function turnosDeRegistro(turno: TurnoStand) {
  return Number(turno.cantidad_turnos) || 1;
}

function formatearPagosDetalle(turno: TurnoStand) {
  const pagos = normalizarPagos(turno).filter((pago) => Number(pago.monto) > 0);

  if (!pagos.length) return formatearPago(turno.metodo_pago);

  return pagos
    .map(
      (pago) =>
        `${formatearPago(pago.metodo_pago)} ${formatoDinero(Number(pago.monto) || 0)}`,
    )
    .join(" + ");
}

export default function TurneroAdminPage() {
  const [turnos, setTurnos] = useState<TurnoStand[]>([]);
  const [loading, setLoading] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [editando, setEditando] = useState(false);

  const [fecha, setFecha] = useState(fechaLocalISO());
  const [hora, setHora] = useState(horaActual());
  const [horaEstimadaSubida, setHoraEstimadaSubida] = useState("");
  const [horaSubida, setHoraSubida] = useState("");

  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");

  const [clientesSugeridos, setClientesSugeridos] = useState<ClienteSugerido[]>(
    [],
  );
  const [mostrarSugerenciasClientes, setMostrarSugerenciasClientes] =
    useState(false);

  const [simuladores, setSimuladores] = useState<string[]>([]);

  const [cantidadPersonas, setCantidadPersonas] = useState(1);
  const [cantidadMinutos, setCantidadMinutos] = useState(15);
  const [cantidadTurnos, setCantidadTurnos] = useState(1);

  const [pagosDetalle, setPagosDetalle] = useState<PagoDetalle[]>([
    { metodo_pago: "qr", monto: "", posnet_pago: "" },
  ]);
  const [observaciones, setObservaciones] = useState("");
  const [turnoGratis, setTurnoGratis] = useState(false);

  const [turnoEditando, setTurnoEditando] = useState<TurnoStand | null>(null);

  // (B8) Catálogo vigente y carga EXPLÍCITA de un producto anterior (Gift Card o
  // código de 15/30) cuando ya rige v2. Nunca se infiere por la duración.
  const [catalogo, setCatalogo] = useState<CatalogoTurnero | null>(null);
  const [registroLegacy, setRegistroLegacy] = useState(false);

  // Eliminación física de turnos: SOLO admin. `role` se resuelve server-side.
  const [role, setRole] = useState<string | null>(null);
  const esAdmin = role === "admin";
  const [turnoAEliminar, setTurnoAEliminar] = useState<TurnoStand | null>(null);
  const [eliminando, setEliminando] = useState(false);

  useEffect(() => {
    fetch("/api/admin/me").then((r) => r.json()).then((d) => setRole(d.role)).catch(() => {});
  }, []);

  async function cargarCatalogo() {
    try {
      const res = await fetch("/api/turnos-stand/catalogo", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as CatalogoTurnero;
      setCatalogo(data);
      // Con v2, el formulario nuevo arranca en una duración de la oferta.
      if (data.modalidad === "v2_10") setCantidadMinutos((m) => (m % 10 === 0 ? m : data.duraciones[0]));
    } catch (error) {
      console.error("Error cargando la oferta del Turnero:", error);
    }
  }

  useEffect(() => {
    cargarCatalogo();
  }, []);

  // (B8) Cómo se cargan minutos y turnos:
  //   · "legacy": como siempre (minutos libres y turnos a mano);
  //   · "v2": oferta 10/20/30 por persona; los turnos (bloques de 10) los calcula el servidor;
  //   · "legacyExplicito": producto anterior (15/30) registrado a propósito con v2 vigente.
  // Al editar manda la modalidad de la FILA, nunca la vigente.
  const modoCarga: "legacy" | "v2" | "legacyExplicito" = turnoEditando
    ? turnoEditando.modalidad === "v2_10" ? "v2" : "legacy"
    : catalogo?.modalidad === "v2_10"
      ? registroLegacy ? "legacyExplicito" : "v2"
      : "legacy";
  const minutosPorTurnoModo = modoCarga === "v2"
    ? catalogo?.minutos_por_turno_por_modalidad.v2_10 ?? 10
    : catalogo?.minutos_por_turno_por_modalidad.legacy ?? 15;
  const turnosCalculados = Math.round(((cantidadPersonas * cantidadMinutos) / minutosPorTurnoModo) * 100) / 100;
  const precioReferencia = modoCarga === "v2" ? catalogo?.precios.find((p) => p.duracion === cantidadMinutos)?.precio ?? null : null;
  const duracionesRapidas = modoCarga === "v2" ? catalogo?.duraciones ?? [] : modoCarga === "legacyExplicito" ? catalogo?.legacy?.duraciones ?? [] : [];

  function cambiarRegistroLegacy(activo: boolean) {
    setRegistroLegacy(activo);
    if (activo) setCantidadMinutos((m) => (catalogo?.legacy?.duraciones.includes(m) ? m : catalogo?.legacy?.duraciones[0] ?? 15));
    else setCantidadMinutos((m) => (m % 10 === 0 ? m : catalogo?.duraciones[0] ?? 10));
  }

  // Reservas web confirmadas del día (solo lectura del dominio Reservas). Se
  // muestran como filas operativas del Turnero, pero NO son turnos_stand: no
  // entran en facturación, métricas, resumen ni Promociones.
  const [reservasDelDia, setReservasDelDia] = useState<ReservaOp[]>([]);

  async function cargarReservas(dia: string = fecha) {
    try {
      const res = await fetch(`/api/reservas/operacion?fecha=${encodeURIComponent(dia)}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (res.ok) {
        setReservasDelDia(Array.isArray(data.reservas) ? data.reservas : []);
      }
    } catch (error) {
      console.error("Error al cargar reservas del día:", error);
    }
  }

  const horaBajada = useMemo(() => {
    return sumarMinutosAHora(horaSubida, cantidadMinutos);
  }, [horaSubida, cantidadMinutos]);

  const totalPagos = useMemo(() => {
    return pagosDetalle.reduce(
      (acc, pago) => acc + (Number(pago.monto) || 0),
      0,
    );
  }, [pagosDetalle]);

  async function buscarClientes(valor: string) {
    const busqueda = valor.trim();

    if (busqueda.length < 2) {
      setClientesSugeridos([]);
      setMostrarSugerenciasClientes(false);
      return;
    }

    try {
      const res = await fetch(`/api/clientes?q=${encodeURIComponent(busqueda)}`);
      const data = await res.json();

      if (!res.ok) {
        console.error(data);
        return;
      }

      setClientesSugeridos(data.clientes || []);
      setMostrarSugerenciasClientes(true);
    } catch (error) {
      console.error("Error buscando clientes:", error);
    }
  }

  function seleccionarCliente(cliente: ClienteSugerido) {
    setNombre(cliente.nombre || "");
    setTelefono(cliente.telefono || "");
    setClientesSugeridos([]);
    setMostrarSugerenciasClientes(false);
  }

  async function cargarTurnos(dia: string = fecha) {
    try {
      // El turnero solo muestra el día seleccionado: pedimos únicamente esa
      // fecha en vez de toda la tabla turnos_stand.
      const res = await fetch(`/api/turnos-stand?fecha=${encodeURIComponent(dia)}`, {
        cache: "no-store",
      });
      const data = await res.json();

      if (!res.ok) {
        console.error(data);
        return;
      }

      setTurnos(data.turnos || []);
    } catch (error) {
      console.error("Error cargando turnos:", error);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    cargarTurnos(fecha);
    cargarReservas(fecha);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fecha]);

  // Elimina físicamente el turno (definitivo). Solo admin. Al borrarse deja de
  // contar en métricas/resúmenes porque estos leen la tabla en vivo.
  async function eliminarTurno() {
    if (!turnoAEliminar) return;
    setEliminando(true);
    try {
      const res = await fetch(`/api/turnos-stand/${turnoAEliminar.id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        alert(d?.error || "No se pudo eliminar el turno");
        return;
      }
      setTurnos((prev) => prev.filter((t) => t.id !== turnoAEliminar.id));
      setTurnoAEliminar(null);
      await cargarTurnos(fecha);
    } finally {
      setEliminando(false);
    }
  }

  const turnosDelDia = useMemo(() => {
    return turnos
      .filter((turno) => turno.fecha === fecha)
      .filter((turno) => turno.estado !== "cancelado")
      // Orden visual: el último registrado va primero (id descendente). No cambia
      // cómo se almacenan los registros, solo el orden de la lista.
      .sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
  }, [turnos, fecha]);

  // Reloj para los temporizadores en vivo (un solo intervalo, se limpia al desmontar).
  const now = useNow();

  const resumenDia = useMemo(() => {
    const porMetodo: Record<string, { cantidad: number; total: number }> = {};
    const porSimulador: Record<string, number> = {};
    const porMinutos: Record<string, number> = {};
    const porPersonas: Record<string, number> = {};
    const porPosnet: Record<string, { cantidad: number; total: number }> = {};
    const porPosnetYMetodo: Record<string, number> = {};

    let totalFacturado = 0;
    let cantidadTurnos = 0;

    turnosDelDia.forEach((turno) => {
      const totalTurno = Number(turno.total || 0);
      const minutos = `${turno.cantidad_minutos || 15} min`;
      const personas = `${turno.cantidad_personas || 1} persona${
        (turno.cantidad_personas || 1) > 1 ? "s" : ""
      }`;
      const simus = normalizarSimuladores(turno.simuladores);
      const pagosTurno = normalizarPagos(turno).filter(
        (pago) => Number(pago.monto) > 0,
      );
      const turnos = turnosDeRegistro(turno);

      cantidadTurnos += turnos;
      totalFacturado += totalTurno;

      if (pagosTurno.length > 0) {
        pagosTurno.forEach((pago) => {
          const metodo = formatearPago(pago.metodo_pago);
          const monto = Number(pago.monto) || 0;
          const posnetTurno = pago.posnet_pago || null;

          porMetodo[metodo] = porMetodo[metodo] || { cantidad: 0, total: 0 };
          porMetodo[metodo].cantidad += 1;
          porMetodo[metodo].total += monto;

          if (posnetTurno && metodoUsaPosnet(pago.metodo_pago)) {
            porPosnet[posnetTurno] = porPosnet[posnetTurno] || {
              cantidad: 0,
              total: 0,
            };
            porPosnet[posnetTurno].cantidad += 1;
            porPosnet[posnetTurno].total += monto;

            const clave = `${posnetTurno} - ${metodo}`;
            porPosnetYMetodo[clave] = (porPosnetYMetodo[clave] || 0) + monto;
          }
        });
      } else {
        const metodo = formatearPago(turno.metodo_pago);
        const posnetTurno = turno.posnet_pago || turno.posnet;

        porMetodo[metodo] = porMetodo[metodo] || { cantidad: 0, total: 0 };
        porMetodo[metodo].cantidad += 1;
        porMetodo[metodo].total += totalTurno;

        if (posnetTurno && metodoUsaPosnet(turno.metodo_pago || "")) {
          porPosnet[posnetTurno] = porPosnet[posnetTurno] || {
            cantidad: 0,
            total: 0,
          };

          porPosnet[posnetTurno].cantidad += 1;
          porPosnet[posnetTurno].total += totalTurno;

          const clave = `${posnetTurno} - ${metodo}`;
          porPosnetYMetodo[clave] = (porPosnetYMetodo[clave] || 0) + totalTurno;
        }
      }

      porMinutos[minutos] = (porMinutos[minutos] || 0) + 1;
      porPersonas[personas] = (porPersonas[personas] || 0) + 1;

      simus.forEach((sim) => {
        porSimulador[sim] = (porSimulador[sim] || 0) + 1;
      });
    });

    return {
      cantidadTurnos,
      totalFacturado,
      porMetodo,
      porSimulador,
      porMinutos,
      porPersonas,
      porPosnet,
      porPosnetYMetodo,
    };
  }, [turnosDelDia]);

  // Filas operativas del día = turnos del stand + reservas confirmadas. Se
  // mantiene EXACTAMENTE el orden de los turnos del stand (id desc); las reservas
  // se intercalan por su hora reservada (hora toma) sin reordenar los del stand.
  // Es solo para renderizar: resumenDia/facturación/métricas usan turnosDelDia.
  const filasDelDia = useMemo<FilaTurnero[]>(() => {
    const reservasOrden = [...reservasDelDia].sort((a, b) =>
      (b.hora || "").localeCompare(a.hora || "")
    );
    const filas: FilaTurnero[] = [];
    let ri = 0;
    for (const turno of turnosDelDia) {
      while (ri < reservasOrden.length && (reservasOrden[ri].hora || "") > (turno.hora || "")) {
        filas.push({ origen: "reserva", hora: reservasOrden[ri].hora, reserva: reservasOrden[ri] });
        ri++;
      }
      filas.push({ origen: "stand", hora: turno.hora, turno });
    }
    while (ri < reservasOrden.length) {
      filas.push({ origen: "reserva", hora: reservasOrden[ri].hora, reserva: reservasOrden[ri] });
      ri++;
    }
    return filas;
  }, [turnosDelDia, reservasDelDia]);

  function manejarFlechitas(e: React.KeyboardEvent<HTMLFormElement>) {
    if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key))
      return;

    const target = e.target as HTMLElement;
    if (!target.matches("input, select, textarea, button")) return;

    const form = e.currentTarget;
    const campos = Array.from(
      form.querySelectorAll<HTMLElement>(
        "[data-turnero-cell]:not(:disabled):not([readonly])",
      ),
    );
    const actual = campos.indexOf(target);

    if (actual === -1) return;

    const columnas = 8;
    let siguiente = actual;

    if (e.key === "ArrowRight") siguiente = actual + 1;
    if (e.key === "ArrowLeft") siguiente = actual - 1;
    if (e.key === "ArrowDown") siguiente = actual + columnas;
    if (e.key === "ArrowUp") siguiente = actual - columnas;

    if (siguiente < 0 || siguiente >= campos.length) return;

    e.preventDefault();

    const siguienteCampo = campos[siguiente];
    siguienteCampo.focus();

    if (siguienteCampo instanceof HTMLInputElement) {
      siguienteCampo.select();
    }
  }

  function actualizarPago(
    index: number,
    campo: keyof PagoDetalle,
    valor: string,
  ) {
    setPagosDetalle((actuales) =>
      actuales.map((pago, i) => {
        if (i !== index) return pago;

        const actualizado = { ...pago, [campo]: valor };

        if (campo === "metodo_pago" && !metodoUsaPosnet(valor)) {
          actualizado.posnet_pago = "";
        }

        return actualizado;
      }),
    );
  }

  function agregarPago() {
    setPagosDetalle((actuales) => [
      ...actuales,
      { metodo_pago: "efectivo", monto: "", posnet_pago: "" },
    ]);
  }

  function eliminarPago(index: number) {
    setPagosDetalle((actuales) => {
      if (actuales.length === 1) return actuales;
      return actuales.filter((_, i) => i !== index);
    });
  }

  function toggleSimulador(simulador: string) {
    setSimuladores((actuales) =>
      actuales.includes(simulador)
        ? actuales.filter((s) => s !== simulador)
        : [...actuales, simulador],
    );
  }

  function limpiarFormulario() {
    setHora(horaActual());
    setHoraEstimadaSubida("");
    setHoraSubida("");
    setNombre("");
    setTelefono("");
    setClientesSugeridos([]);
    setMostrarSugerenciasClientes(false);
    setSimuladores([]);
    setCantidadPersonas(1);
    setCantidadMinutos(catalogo?.modalidad === "v2_10" ? catalogo.duraciones[0] : 15);
    setCantidadTurnos(1);
    setRegistroLegacy(false);
    setPagosDetalle([{ metodo_pago: "qr", monto: "", posnet_pago: "" }]);
    setObservaciones("");
    setTurnoGratis(false);
  }

  function armarPayload() {
    // (B8) El alta informa con qué oferta se armó el formulario (para el 409 de
    // pestaña vieja) y si es un producto anterior. Los turnos v2 los recalcula el servidor.
    const modalidadPayload = turnoEditando
      ? {}
      : { modalidad_vista: catalogo?.modalidad ?? "legacy", ...(modoCarga === "legacyExplicito" ? { registro_legacy: true } : {}) };
    const turnosPayload = modoCarga === "legacy" ? cantidadTurnos : turnosCalculados;
    if (turnoGratis) {
      return {
        nombre,
        telefono,
        fecha,
        hora,
        hora_estimada_subida: horaEstimadaSubida,
        hora_subida: horaSubida,
        hora_bajada: horaBajada,
        simuladores,
        cantidad_personas: cantidadPersonas,
        cantidad_minutos: cantidadMinutos,
        cantidad_turnos: turnosPayload,
        metodo_pago: "gratis",
        posnet_pago: null,
        pagos_detalle: [],
        total: 0,
        observaciones,
        ...modalidadPayload,
      };
    }
    const pagosLimpios = limpiarPagosParaGuardar(pagosDetalle);
    const primerPago = pagosLimpios[0];
    const totalFinal = pagosLimpios.reduce((acc, pago) => acc + pago.monto, 0);
    const posnets = pagosLimpios
      .map((pago) => pago.posnet_pago)
      .filter(Boolean)
      .join(" + ");

    return {
      nombre,
      telefono,
      fecha,
      hora,
      hora_estimada_subida: horaEstimadaSubida,
      hora_subida: horaSubida,
      hora_bajada: horaBajada,
      simuladores,
      cantidad_personas: cantidadPersonas,
      cantidad_minutos: cantidadMinutos,
      cantidad_turnos: turnosPayload,
      metodo_pago:
        pagosLimpios.length > 1 ? "mixto" : primerPago?.metodo_pago || "qr",
      posnet_pago: posnets || null,
      pagos_detalle: pagosLimpios,
      total: totalFinal,
      observaciones,
      ...modalidadPayload,
    };
  }

  async function crearTurno(e: React.FormEvent) {
    e.preventDefault();

    if (!fecha || !hora) {
      alert("Falta fecha u hora de toma.");
      return;
    }

    if (!turnoGratis && totalPagos <= 0) {
      alert("Cargá al menos un pago con monto mayor a 0.");
      return;
    }

    setGuardando(true);

    try {
      const res = await fetch("/api/turnos-stand", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(armarPayload()),
      });

      const data = await res.json();

      if (!res.ok) {
        // (B8) Pestaña vieja: cambió la modalidad. No se guardó nada; se recarga la
        // oferta conservando los datos cargados.
        if (res.status === 409 && data.catalogo) {
          const nuevo = data.catalogo as CatalogoTurnero;
          setCatalogo(nuevo);
          setRegistroLegacy(false);
          if (nuevo.modalidad === "v2_10") setCantidadMinutos((m) => (m % 10 === 0 ? m : nuevo.duraciones[0]));
        }
        alert(data.error || "Error creando turno.");
        return;
      }

      limpiarFormulario();
      await cargarTurnos();
    } catch (error) {
      console.error(error);
      alert("Error creando turno.");
    } finally {
      setGuardando(false);
    }
  }

  function abrirEdicion(turno: TurnoStand) {
    setTurnoEditando(turno);
    setNombre(turno.nombre || "");
    setTelefono(turno.telefono || "");
    setClientesSugeridos([]);
    setMostrarSugerenciasClientes(false);
    setFecha(turno.fecha);
    setHora(turno.hora || horaActual());
    setHoraEstimadaSubida(turno.hora_estimada_subida || "");
    setHoraSubida(turno.hora_subida || "");
    setSimuladores(normalizarSimuladores(turno.simuladores));
    setCantidadPersonas(turno.cantidad_personas || 1);
    setCantidadMinutos(turno.cantidad_minutos || 15);
    setCantidadTurnos(turno.cantidad_turnos || 1);
    setPagosDetalle(normalizarPagos(turno));
    setObservaciones(turno.observaciones || "");
    setTurnoGratis(turno.metodo_pago === "gratis");
    setRegistroLegacy(false);
  }

  async function guardarEdicion(e: React.FormEvent) {
    e.preventDefault();

    if (!turnoEditando) return;

    if (!turnoGratis && totalPagos <= 0) {
      alert("Cargá al menos un pago con monto mayor a 0.");
      return;
    }

    setEditando(true);

    try {
      const res = await fetch(`/api/turnos-stand/${turnoEditando.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(armarPayload()),
      });

      const data = await res.json();

      if (!res.ok) {
        alert(data.error || "Error actualizando turno.");
        return;
      }

      setTurnoEditando(null);
      limpiarFormulario();
      await cargarTurnos();
    } catch (error) {
      console.error(error);
      alert("Error actualizando turno.");
    } finally {
      setEditando(false);
    }
  }

  function cerrarEdicion() {
    setTurnoEditando(null);
    limpiarFormulario();
  }

  return (
    <main className="min-h-screen bg-black px-4 py-8 text-white md:px-6">
      <section className="mx-auto max-w-7xl">
        <div className="mb-6">
          <p className="mb-2 text-xs uppercase tracking-[0.3em] text-red-500">
            Admin SIM
          </p>

          <h1 className="text-3xl font-black uppercase md:text-5xl">
            Turnero del stand
          </h1>

          <p className="mt-2 max-w-2xl text-sm text-white/60">
            Cargá turnos, revisá el día y controlá el cierre con resumen.
          </p>
        </div>

        <form
          onSubmit={turnoEditando ? guardarEdicion : crearTurno}
          onKeyDown={manejarFlechitas}
          className="mb-6 rounded-3xl border border-white/10 bg-white/[0.03] p-4"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-xl font-black uppercase text-red-500">
              {turnoEditando ? "Editar turno" : "Nuevo turno"}
            </h2>

            {turnoEditando && (
              <button
                type="button"
                onClick={cerrarEdicion}
                className="rounded-full border border-white/15 px-4 py-2 text-xs font-black uppercase text-white/70 hover:border-white hover:text-white"
              >
                Cancelar edición
              </button>
            )}
          </div>

          <div className="grid gap-3 md:grid-cols-4 xl:grid-cols-8">
            <Campo label="Fecha">
              <input
                data-turnero-cell
                type="date"
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label="Hora toma">
              <input
                data-turnero-cell
                type="time"
                value={hora}
                onChange={(e) => setHora(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label="Hora estimada">
              <input
                data-turnero-cell
                type="time"
                value={horaEstimadaSubida}
                onChange={(e) => setHoraEstimadaSubida(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label="Hora subida">
              <input
                data-turnero-cell
                type="time"
                value={horaSubida}
                onChange={(e) => setHoraSubida(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label="Hora bajada">
              <input
                type="time"
                value={horaBajada}
                readOnly
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm font-bold text-white/60 outline-none"
              />
            </Campo>

            <div className="relative">
              <Campo label="Cliente">
                <input
                  data-turnero-cell
                  type="text"
                  value={nombre}
                  onChange={(e) => {
                    setNombre(e.target.value);
                    buscarClientes(e.target.value);
                  }}
                  onFocus={() => {
                    if (clientesSugeridos.length > 0) {
                      setMostrarSugerenciasClientes(true);
                    }
                  }}
                  placeholder="Nombre"
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none placeholder:text-white/30 focus:border-red-500"
                />
              </Campo>
            </div>

            <div className="relative">
              <Campo label="Teléfono">
                <input
                  data-turnero-cell
                  type="text"
                  value={telefono}
                  onChange={(e) => {
                    setTelefono(e.target.value);
                    buscarClientes(e.target.value);
                  }}
                  onFocus={() => {
                    if (clientesSugeridos.length > 0) {
                      setMostrarSugerenciasClientes(true);
                    }
                  }}
                  placeholder="351..."
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none placeholder:text-white/30 focus:border-red-500"
                />
              </Campo>
            </div>

            <Campo label="Total">
              <input
                type="text"
                value={formatoDinero(turnoGratis ? 0 : totalPagos)}
                readOnly
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm font-bold text-white/60 outline-none"
              />
            </Campo>
          </div>

          {mostrarSugerenciasClientes && clientesSugeridos.length > 0 && (
            <div className="mt-3 rounded-2xl border border-red-500/30 bg-black p-2 shadow-2xl">
              <p className="mb-2 px-2 text-[10px] font-black uppercase tracking-[0.18em] text-white/35">
                Clientes encontrados
              </p>

              <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {clientesSugeridos.map((cliente, index) => (
                  <button
                    key={`${cliente.nombre}-${cliente.telefono}-${index}`}
                    type="button"
                    onClick={() => seleccionarCliente(cliente)}
                    className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-left transition hover:border-red-500 hover:bg-red-600/20"
                  >
                    <p className="truncate text-sm font-black text-white">
                      {cliente.nombre || "Sin nombre"}
                    </p>
                    <p className="truncate text-xs font-bold text-white/45">
                      {cliente.telefono || "Sin teléfono"}
                    </p>
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setClientesSugeridos([]);
                  setMostrarSugerenciasClientes(false);
                }}
                className="mt-2 rounded-lg px-2 py-1 text-xs font-bold text-white/45 hover:text-white"
              >
                Cerrar sugerencias
              </button>
            </div>
          )}

          <div className="mt-3 grid gap-3 md:grid-cols-4 xl:grid-cols-8">
            <Campo label="Personas">
              <input
                data-turnero-cell
                type="number"
                min={1}
                max={4}
                value={cantidadPersonas}
                onChange={(e) =>
                  setCantidadPersonas(Math.min(4, Math.max(1, Number(e.target.value) || 1)))
                }
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label={modoCarga === "legacy" ? "Minutos" : "Minutos por persona"}>
              <input
                data-turnero-cell
                type="number"
                min={modoCarga === "v2" ? 10 : 1}
                step={modoCarga === "v2" ? 10 : modoCarga === "legacyExplicito" ? 15 : undefined}
                value={cantidadMinutos}
                onChange={(e) => setCantidadMinutos(Number(e.target.value))}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
              />
            </Campo>

            <Campo label="Turnos">
              {modoCarga === "legacy" ? (
                <input
                  data-turnero-cell
                  type="number"
                  min={1}
                  value={cantidadTurnos}
                  onChange={(e) => setCantidadTurnos(Number(e.target.value))}
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
                />
              ) : (
                // (B8) personas × minutos / minutos del turno; lo vuelve a calcular el servidor.
                <input
                  data-turnero-cell
                  type="number"
                  value={turnosCalculados}
                  readOnly
                  title={`Bloques de ${minutosPorTurnoModo} minutos por persona`}
                  className="w-full rounded-xl border border-white/10 bg-black px-3 py-2 text-sm font-bold text-white/60 outline-none"
                />
              )}
            </Campo>

            <div className="xl:col-span-4">
              <Campo label="Observaciones">
                <input
                  data-turnero-cell
                  type="text"
                  value={observaciones}
                  onChange={(e) => setObservaciones(e.target.value)}
                  placeholder="Notas internas"
                  className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none placeholder:text-white/30 focus:border-red-500"
                />
              </Campo>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={guardando || editando}
                className="w-full rounded-xl bg-red-600 px-4 py-2 text-sm font-black uppercase transition hover:bg-red-700 disabled:bg-white/10 disabled:text-white/30"
              >
                {turnoEditando
                  ? editando
                    ? "Actualizando..."
                    : "Actualizar"
                  : guardando
                    ? "Guardando..."
                    : "Guardar"}
              </button>
            </div>
          </div>

          {/* (B8) Oferta rápida de la modalidad vigente y carga explícita de productos anteriores. */}
          {(duracionesRapidas.length > 0 || (catalogo?.modalidad === "v2_10" && !turnoEditando)) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {duracionesRapidas.map((d) => {
                const precio = modoCarga === "v2" ? catalogo?.precios.find((p) => p.duracion === d)?.precio : undefined;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setCantidadMinutos(d)}
                    className={`rounded-full border px-4 py-2 text-xs font-black uppercase transition ${
                      cantidadMinutos === d
                        ? "border-red-500 bg-red-600 text-white"
                        : "border-white/15 bg-black text-white/60 hover:border-red-500 hover:text-white"
                    }`}
                  >
                    {d} min{precio ? ` · ${formatoDinero(precio)}` : ""}
                  </button>
                );
              })}
              {precioReferencia !== null && (
                <span className="text-xs font-bold text-white/50">
                  Referencia: {formatoDinero(precioReferencia)} por persona · total sugerido{" "}
                  {formatoDinero(precioReferencia * cantidadPersonas)}
                </span>
              )}
              {catalogo?.modalidad === "v2_10" && !turnoEditando && (
                <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs font-bold text-white/60">
                  <input
                    type="checkbox"
                    checked={registroLegacy}
                    onChange={(e) => cambiarRegistroLegacy(e.target.checked)}
                    className="h-4 w-4 accent-red-500"
                  />
                  Producto anterior (Gift Card o código de 15/30 min)
                </label>
              )}
            </div>
          )}

          {/* Turno gratis */}
          <label className="mt-4 flex cursor-pointer items-center gap-3 rounded-2xl border border-white/10 bg-black/60 p-3">
            <input
              type="checkbox"
              checked={turnoGratis}
              onChange={(e) => setTurnoGratis(e.target.checked)}
              className="h-4 w-4 accent-red-500"
            />
            <span className="text-sm font-black uppercase tracking-[0.12em] text-white/80">
              Turno gratis
            </span>
            <span className="text-xs font-bold text-white/40">Sin cobro · total $0</span>
          </label>

          {turnoGratis ? (
            <div className="mt-3 rounded-2xl border border-green-500/25 bg-green-500/10 p-4 text-sm font-bold text-green-300">
              Turno gratuito — no se registra cobro. Se guarda con método “Gratis” y total $0.
            </div>
          ) : (
          <div className="mt-4 rounded-2xl border border-white/10 bg-black/60 p-3">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="text-[10px] font-black uppercase tracking-[0.18em] text-white/40">
                Métodos de pago
              </p>
              <button
                type="button"
                onClick={agregarPago}
                className="rounded-full border border-red-500/60 px-3 py-1 text-[10px] font-black uppercase text-red-400 hover:bg-red-600 hover:text-white"
              >
                + Agregar pago
              </button>
            </div>

            <div className="space-y-2">
              {pagosDetalle.map((pago, index) => {
                const usaPosnet = metodoUsaPosnet(pago.metodo_pago);

                return (
                  <div
                    key={index}
                    className="grid gap-2 md:grid-cols-[1.1fr_1fr_1fr_90px]"
                  >
                    <select
                      data-turnero-cell
                      value={pago.metodo_pago}
                      onChange={(e) =>
                        actualizarPago(index, "metodo_pago", e.target.value)
                      }
                      className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
                    >
                      {METODOS_PAGO.map((metodo) => (
                        <option key={metodo.value} value={metodo.value}>
                          {metodo.label}
                        </option>
                      ))}
                    </select>

                    <input
                      data-turnero-cell
                      type="number"
                      min={0}
                      value={pago.monto}
                      onChange={(e) =>
                        actualizarPago(index, "monto", e.target.value)
                      }
                      placeholder="Monto"
                      className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none placeholder:text-white/30 focus:border-red-500"
                    />

                    <select
                      data-turnero-cell
                      value={pago.posnet_pago || ""}
                      onChange={(e) =>
                        actualizarPago(index, "posnet_pago", e.target.value)
                      }
                      disabled={!usaPosnet}
                      className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500 disabled:opacity-30"
                    >
                      <option value="">Sin posnet</option>
                      {POSNETS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() => eliminarPago(index)}
                      disabled={pagosDetalle.length === 1}
                      className="rounded-xl border border-white/15 px-3 py-2 text-xs font-black uppercase text-white/60 transition hover:border-red-500 hover:text-white disabled:opacity-30"
                    >
                      Quitar
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex justify-end text-sm font-black">
              Total pagos:{" "}
              <span className="ml-2 text-red-500">
                {formatoDinero(totalPagos)}
              </span>
            </div>
          </div>
          )}

          <div className="mt-4">
            <p className="mb-2 text-[10px] font-black uppercase tracking-[0.18em] text-white/40">
              Simuladores
            </p>

            <div className="flex flex-wrap gap-2">
              {SIMULADORES.map((simulador) => {
                const seleccionado = simuladores.includes(simulador);

                return (
                  <button
                    key={simulador}
                    type="button"
                    onClick={() => toggleSimulador(simulador)}
                    className={`rounded-full border px-4 py-2 text-xs font-black uppercase transition ${
                      seleccionado
                        ? "border-red-500 bg-red-600 text-white"
                        : "border-white/15 bg-black text-white/60 hover:border-red-500 hover:text-white"
                    }`}
                  >
                    {simulador}
                  </button>
                );
              })}
            </div>
          </div>
        </form>

        <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-4">
          <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-xl font-black uppercase text-red-500">
                Turnos guardados
              </h2>
              <p className="text-sm text-white/50">{fecha}</p>
            </div>

            <div className="flex items-end gap-3">
              <Campo label="Ver día">
                <input
                  type="date"
                  value={fecha}
                  onChange={(e) => {
                    setFecha(e.target.value);
                    setTurnoEditando(null);
                  }}
                  className="rounded-xl border border-white/15 bg-black px-3 py-2 text-sm font-bold outline-none focus:border-red-500"
                />
              </Campo>

              <div className="rounded-full border border-white/10 px-4 py-2 text-sm font-bold text-white/70">
                {filasDelDia.length} turnos
              </div>
            </div>
          </div>

          {loading ? (
            <p className="text-white/60">Cargando turnos...</p>
          ) : filasDelDia.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-black p-5">
              <p className="text-white/60">
                No hay turnos cargados para esta fecha.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <div className="min-w-[1300px] space-y-2">
                <div className="grid grid-cols-[60px_70px_80px_80px_80px_1.4fr_1fr_90px_90px_70px_1.4fr_130px_120px_80px] gap-2 px-3 text-xs font-black uppercase tracking-[0.15em] text-white/35">
                  <span>Listo</span>
                  <span>Toma</span>
                  <span>Est.</span>
                  <span>Sube</span>
                  <span>Baja</span>
                  <span>Cliente</span>
                  <span>Simus</span>
                  <span>Pers.</span>
                  <span>Min.</span>
                  <span>Turnos</span>
                  <span>Pago</span>
                  <span>Posnet</span>
                  <span>Total</span>
                  <span></span>
                </div>

                {filasDelDia.map((fila) => {
                  // Fila de reserva web: componente propio (solo lectura comercial,
                  // sin editar/eliminar). Nunca toca turnos_stand.
                  if (fila.origen === "reserva") {
                    return (
                      <FilaReserva
                        key={`reserva-${fila.reserva.id}`}
                        reserva={fila.reserva}
                        now={now}
                        onSaved={() => cargarReservas(fecha)}
                      />
                    );
                  }

                  const turno = fila.turno;
                  const simus = normalizarSimuladores(turno.simuladores);
                  const pagos = normalizarPagos(turno).filter(
                    (pago) => Number(pago.monto) > 0,
                  );
                  const posnets = pagos.length
                    ? pagos
                        .map((pago) => pago.posnet_pago)
                        .filter(Boolean)
                        .join(" + ") || "-"
                    : turno.posnet_pago || turno.posnet || "-";
                  const listo = Boolean(turno.turno_listo);
                  const timer = getTurnoTimerState(
                    {
                      fecha: turno.fecha,
                      horaSubida: turno.hora_subida,
                      minutos: turno.cantidad_minutos,
                      listo: turno.turno_listo,
                      cancelado: turno.estado === "cancelado",
                    },
                    now,
                  );

                  return (
                    <div
                      key={`stand-${turno.id}`}
                      className={`grid grid-cols-[60px_70px_80px_80px_80px_1.4fr_1fr_90px_90px_70px_1.4fr_130px_120px_80px] items-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${
                        timer.status === "listo"
                          ? "border-green-500/50 bg-green-950/25"
                          : timer.status === "rojo"
                          ? "border-red-500/60 bg-red-950/30"
                          : timer.status === "amarillo"
                          ? "border-amber-500/50 bg-amber-950/20"
                          : "border-white/10 bg-black hover:border-red-500/60"
                      }`}
                    >
                      <label className="flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={Boolean(turno.turno_listo)}
                          onChange={async (e) => {
                            const nuevoValor = e.target.checked;

                            setTurnos((prev) =>
                              prev.map((t) =>
                                t.id === turno.id
                                  ? { ...t, turno_listo: nuevoValor }
                                  : t,
                              ),
                            );

                            await fetch(`/api/turnos-stand/${turno.id}`, {
                              method: "PATCH",
                              headers: {
                                "Content-Type": "application/json",
                              },
                              body: JSON.stringify({
                                ...turno,
                                turno_listo: nuevoValor,
                              }),
                            });
                          }}
                          className="h-5 w-5 accent-red-600"
                        />
                      </label>

                      <span className="font-black">{turno.hora || "-"}</span>
                      <span className="text-white/70">
                        {turno.hora_estimada_subida || "-"}
                      </span>
                      <span className="text-white/70">
                        {turno.hora_subida || "-"}
                      </span>
                      <span className="text-white/70">
                        {turno.hora_bajada ||
                          sumarMinutosAHora(
                            turno.hora_subida || "",
                            turno.cantidad_minutos || 15,
                          ) ||
                          "-"}
                      </span>

                      <div className="min-w-0">
                        <p
                          className={`truncate font-black ${
                            listo ? "text-white/60 line-through" : ""
                          }`}
                        >
                          {turno.nombre || "Sin nombre"}
                        </p>
                        <p className="truncate text-xs text-white/40">
                          {turno.telefono || "Sin teléfono"}
                        </p>
                        <span
                          className={`mt-1 inline-flex w-fit items-center rounded-md px-2 py-0.5 text-[11px] font-bold ${TURNO_BADGE_CLASS[timer.status]}`}
                        >
                          {timer.label}
                        </span>
                      </div>

                      <span className="truncate text-white/70">
                        {simus.length ? simus.join(", ") : "-"}
                      </span>

                      <span>{turno.cantidad_personas || 1}</span>
                      <span>{turno.cantidad_minutos || 15}</span>
                      <span>{turno.cantidad_turnos || 1}</span>
                      <span className="truncate">
                        {formatearPagosDetalle(turno)}
                      </span>
                      <span>{posnets}</span>

                      <span className="font-black text-red-500">
                        {formatoDinero(Number(turno.total || 0))}
                      </span>

                      <div className="flex flex-col gap-1">
                        <button
                          onClick={() => abrirEdicion(turno)}
                          className="rounded-lg border border-white/15 px-3 py-2 text-xs font-black uppercase text-white/70 transition hover:border-red-500 hover:bg-red-600 hover:text-white"
                        >
                          Editar
                        </button>
                        {esAdmin && (
                          <button
                            onClick={() => setTurnoAEliminar(turno)}
                            className="rounded-lg border border-red-500/40 px-3 py-1.5 text-[11px] font-black uppercase text-red-400 transition hover:bg-red-600 hover:text-white"
                          >
                            Eliminar
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="mt-6 rounded-3xl border border-red-500/30 bg-red-950/20 p-5">
          <div className="mb-5 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-2xl font-black uppercase text-red-500">
                Resumen del día
              </h2>
              <p className="text-sm text-white/50">{fecha}</p>
            </div>

            <div className="text-left md:text-right">
              <p className="text-sm uppercase tracking-[0.2em] text-white/40">
                Facturación total
              </p>
              <p className="text-3xl font-black">
                {formatoDinero(resumenDia.totalFacturado)}
              </p>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
            <div className="rounded-2xl border border-white/10 bg-black p-4">
              <p className="text-xs uppercase tracking-[0.18em] text-white/40">
                Turnos
              </p>
              <p className="mt-2 text-2xl font-black">
                {resumenDia.cantidadTurnos}
              </p>
            </div>

            <ResumenBox titulo="Por método" data={resumenDia.porMetodo} />
            <ResumenBox titulo="Por simulador" data={resumenDia.porSimulador} />
            <ResumenBox titulo="Por duración" data={resumenDia.porMinutos} />
            <ResumenBox titulo="Por personas" data={resumenDia.porPersonas} />
            <ResumenBox titulo="Por posnet" data={resumenDia.porPosnet} />
          </div>

          <div className="mt-3 rounded-2xl border border-white/10 bg-black p-4">
            <p className="mb-3 text-xs font-black uppercase tracking-[0.18em] text-white/40">
              Posnet por método de pago
            </p>

            {Object.keys(resumenDia.porPosnetYMetodo).length === 0 ? (
              <p className="text-sm text-white/45">
                No hay cobros con posnet cargados para este día.
              </p>
            ) : (
              <div className="grid gap-2 md:grid-cols-3">
                {Object.entries(resumenDia.porPosnetYMetodo).map(
                  ([clave, valor]) => (
                    <div
                      key={clave}
                      className="flex items-center justify-between rounded-xl bg-white/[0.04] px-3 py-2 text-sm"
                    >
                      <span className="font-bold text-white/70">{clave}</span>
                      <span className="font-black text-red-500">
                        {formatoDinero(valor)}
                      </span>
                    </div>
                  ),
                )}
              </div>
            )}
          </div>
        </div>

        <CambioEnCaja />
      </section>

      {/* Eliminar turno (definitivo): solo admin. Confirmación con los datos del turno. */}
      {turnoAEliminar && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4" onClick={() => setTurnoAEliminar(null)}>
          <div className="w-full max-w-md rounded-3xl border border-red-500/30 bg-zinc-950 p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-white">Eliminar turno</h3>
            <p className="mt-2 text-sm text-zinc-400">
              Este turno se eliminará definitivamente y no podrá recuperarse. Dejará de contar en métricas y resúmenes.
            </p>
            <div className="mt-3 space-y-1 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm">
              <div className="flex justify-between gap-4"><span className="text-zinc-500">Fecha / Hora</span><span className="font-bold text-white">{turnoAEliminar.fecha} · {turnoAEliminar.hora || "-"}</span></div>
              <div className="flex justify-between gap-4"><span className="text-zinc-500">Cliente</span><span className="font-bold text-white">{turnoAEliminar.nombre || "Sin nombre"}</span></div>
              <div className="flex justify-between gap-4"><span className="text-zinc-500">Minutos</span><span className="font-bold text-white">{turnoAEliminar.cantidad_minutos || 15}</span></div>
              <div className="flex justify-between gap-4"><span className="text-zinc-500">Simuladores</span><span className="font-bold text-white text-right">{normalizarSimuladores(turnoAEliminar.simuladores).join(", ") || "-"}</span></div>
              <div className="flex justify-between gap-4"><span className="text-zinc-500">Importe</span><span className="font-black text-red-500">{formatoDinero(Number(turnoAEliminar.total || 0))}</span></div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setTurnoAEliminar(null)} disabled={eliminando} className="rounded-xl border border-white/10 px-5 py-2 text-sm font-bold text-zinc-300 hover:text-white disabled:opacity-50">Cancelar</button>
              <button onClick={eliminarTurno} disabled={eliminando} className="rounded-xl bg-red-600 px-6 py-2 text-sm font-black text-white hover:bg-red-500 disabled:opacity-50">{eliminando ? "Eliminando..." : "Eliminar definitivamente"}</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

// Fila de RESERVA WEB dentro del Turnero. Mismo grid que la fila del stand.
// Datos comerciales de solo lectura (nombre, teléfono, hora toma, duración,
// simuladores, importe, pago). Operable: hora subida, listo (y hora bajada
// derivada). Sin Editar ni Eliminar: la reserva se gestiona desde Reservas.
// Persiste en reserva_operacion, NUNCA en turnos_stand.
function FilaReserva({
  reserva,
  now,
  onSaved,
}: {
  reserva: ReservaOp;
  now: number;
  onSaved: () => void;
}) {
  const simus = normalizarSimuladores(reserva.simuladores);
  const minutos = reserva.duracion_minutos || 15;

  const [horaSubida, setHoraSubida] = useState(reserva.hora_subida ?? "");
  const [listo, setListo] = useState(Boolean(reserva.listo));
  const [guardando, setGuardando] = useState(false);

  // Reservas es la fuente de verdad: al refetch se re-sincroniza la fila.
  useEffect(() => {
    setHoraSubida(reserva.hora_subida ?? "");
    setListo(Boolean(reserva.listo));
  }, [reserva.hora_subida, reserva.listo]);

  const timer = getTurnoTimerState(
    { fecha: reserva.fecha, horaSubida: horaSubida || undefined, minutos, listo },
    now,
  );

  async function guardar(patch: Record<string, unknown>) {
    setGuardando(true);
    try {
      await fetch(`/api/reservas/operacion/${reserva.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      onSaved();
    } finally {
      setGuardando(false);
    }
  }

  const horaBajada =
    reserva.hora_bajada || sumarMinutosAHora(horaSubida || "", minutos) || "-";
  const pago = reserva.mercado_pago_payment_id ? "Mercado Pago" : "Web";

  return (
    <div
      className={`grid grid-cols-[60px_70px_80px_80px_80px_1.4fr_1fr_90px_90px_70px_1.4fr_130px_120px_80px] items-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${
        timer.status === "listo"
          ? "border-green-500/50 bg-green-950/25"
          : timer.status === "rojo"
          ? "border-red-500/60 bg-red-950/30"
          : timer.status === "amarillo"
          ? "border-amber-500/50 bg-amber-950/20"
          : "border-sky-500/40 bg-sky-950/10"
      }`}
    >
      <label className="flex items-center justify-center">
        <input
          type="checkbox"
          checked={listo}
          disabled={guardando}
          onChange={(e) => {
            const v = e.target.checked;
            setListo(v);
            guardar({ listo: v });
          }}
          className="h-5 w-5 accent-red-600"
        />
      </label>

      {/* Hora toma = horario reservado */}
      <span className="font-black">{reserva.hora || "-"}</span>
      {/* Hora estimada de subida: NO aplica (ya tiene horario asignado) */}
      <span className="text-white/40">—</span>
      {/* Hora subida: la carga el empleado (operable) */}
      <input
        type="time"
        value={horaSubida}
        disabled={guardando}
        onChange={(e) => setHoraSubida(e.target.value)}
        onBlur={() => {
          if ((reserva.hora_subida ?? "") !== horaSubida) guardar({ hora_subida: horaSubida });
        }}
        className="w-full rounded-md border border-white/15 bg-black px-1 py-1 text-xs font-bold outline-none focus:border-red-500 disabled:opacity-50"
      />
      <span className="text-white/70">{horaBajada}</span>

      <div className="min-w-0">
        <p className={`truncate font-black ${listo ? "text-white/60 line-through" : ""}`}>
          {reserva.nombre || "Sin nombre"}
        </p>
        <p className="truncate text-xs text-white/40">
          {reserva.telefono || "Sin teléfono"}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <span className="inline-flex w-fit items-center rounded-md bg-sky-600/90 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-white">
            Reserva web
          </span>
          <span
            className={`inline-flex w-fit items-center rounded-md px-2 py-0.5 text-[11px] font-bold ${TURNO_BADGE_CLASS[timer.status]}`}
          >
            {timer.label}
          </span>
        </div>
      </div>

      <span className="truncate text-white/70">
        {simus.length ? simus.join(", ") : "-"}
      </span>

      <span>{simus.length || 1}</span>
      {/* Duración COMERCIAL (en v2 el buffer no es tiempo vendido). */}
      <span>{minutos}</span>
      {/* Turnos derivados de la duración, por SU modalidad (legacy 15 min = 1
          turno; v2 bloques de 10). Solo visual. */}
      <span>{turnosDeReserva(reserva)}</span>
      <span className="truncate text-white/70">{pago}</span>
      <span className="text-white/40">—</span>

      <span className="font-black text-red-500">
        {formatoDinero(Number(reserva.total || 0))}
      </span>

      {/* Sin acciones destructivas: la reserva se cancela/edita desde Reservas. */}
      <span className="text-center text-[10px] font-bold uppercase text-white/30">
        Reserva
      </span>
    </div>
  );
}

function Campo({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1 block text-[10px] font-black uppercase tracking-[0.18em] text-white/40">
        {label}
      </label>
      {children}
    </div>
  );
}

function ResumenBox({
  titulo,
  data,
}: {
  titulo: string;
  data: Record<string, any>;
}) {
  const entries = Object.entries(data);

  return (
    <div className="rounded-2xl border border-white/10 bg-black p-4">
      <p className="mb-3 text-xs font-black uppercase tracking-[0.18em] text-white/40">
        {titulo}
      </p>

      {entries.length === 0 ? (
        <p className="text-sm text-white/45">Sin datos</p>
      ) : (
        <div className="space-y-2">
          {entries.map(([key, value]) => {
            const esObjeto =
              typeof value === "object" && value !== null && "total" in value;

            return (
              <div
                key={key}
                className="flex items-start justify-between gap-3 text-sm"
              >
                <span className="font-bold text-white/70">{key}</span>

                <span className="text-right font-black">
                  {esObjeto ? (
                    <>
                      {value.cantidad} /{" "}
                      <span className="text-red-500">
                        {formatoDinero(value.total)}
                      </span>
                    </>
                  ) : (
                    value
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}