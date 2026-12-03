"use client";

// Comparación personalizada del Stand: dos o tres períodos elegidos libremente
// (mes, año o rango), con los MISMOS filtros comerciales del tablero. Pide a
// /api/admin/metricas/stand/comparar cada período ya agregado; la referencia y
// el modo de lectura (total o por día) se resuelven acá sin volver a consultar.
// Toda cifra sale de lib/metricasStandComparador.ts (que reutiliza las
// definiciones de lib/metricasStandDashboard.ts) y abre su detalle real.

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, CalendarRange, List, Minus, Pencil, Plus, Star, TriangleAlert, X } from "lucide-react";
import { DIAS_CORTOS, ETIQUETA_DURACION, diaSemanaDe, diasEntre, type ClaseDuracion, type Criterios } from "@/lib/metricasStandDashboard";
import {
  IDS_PERIODO,
  METRICAS_COMPARABLES,
  catalogosDistintos,
  claveDatosComparador,
  clasesPresentes,
  diasDePeriodo,
  escribirComparador,
  fechasDeEspec,
  leerEspec,
  mediosPresentes,
  rangosComparador,
  serieComparada,
  valorMetrica,
  variacionContra,
  type AgrupacionComparada,
  type CoberturaFuentes,
  type DefinicionMetrica,
  type EspecPeriodo,
  type IdPeriodo,
  type MetricaComparable,
  type MetricaSerie,
  type ModoValor,
  type ParametrosComparador,
  type RespuestaComparador,
  type ResumenPeriodo,
  type VariacionContra,
} from "@/lib/metricasStandComparador";
import DetalleOperaciones, { type ConsultaDetalle } from "./DetalleOperaciones";
import { BarrasAgrupadas, GraficoSuperpuesto, type GrupoBarras, type SerieSuperpuesta } from "./graficosComparador";
import { Ayuda, cx, Esqueleto, FOCO, Segmentado, SinDatos, TablaAccesible, Tarjeta, TipContenido, useMenuAcciones } from "./piezas";
import { decimal, entero, fechaCorta, mesAnio, mesCorto, minutos, minutoTexto, NOMBRES_MESES, pesos, pesosCorto, porcentaje, rangoTexto } from "./formato";
import { textosCriterios } from "./criterios";

// ── Identidad de cada período: letra + color (validados para daltonismo) ────
// Azul, naranja y aqua: las tres primeras posiciones de la paleta categórica,
// validadas de a pares sobre la superficie oscura (#0e0e0e). El color sigue al
// período (A siempre azul), no a su posición en pantalla.
export const COLOR_PERIODO: Record<IdPeriodo, string> = { a: "#338ced", b: "#e76624", c: "#00a888" };
export const LETRA: Record<IdPeriodo, string> = { a: "A", b: "B", c: "C" };

export function etiquetaPeriodo(e: EspecPeriodo): string {
  if (e.tipo === "mes") return mesAnio(e.mes);
  if (e.tipo === "anio") return `año ${e.anio}`;
  return rangoTexto(e.desde, e.hasta);
}

/** Versión corta para la barra fija en celular: "oct 25", "2026"; los rangos quedan igual. */
function etiquetaPeriodoCorta(e: EspecPeriodo): string {
  if (e.tipo === "mes") return mesCorto(e.mes);
  if (e.tipo === "anio") return String(e.anio);
  return rangoTexto(e.desde, e.hasta);
}

export function MarcaPeriodo({ id, grande }: { id: IdPeriodo; grande?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx("inline-flex shrink-0 items-center justify-center rounded-md font-bold text-black", grande ? "h-7 w-7 text-sm" : "h-5 w-5 text-[11px]")}
      style={{ background: COLOR_PERIODO[id] }}
    >
      {LETRA[id]}
    </span>
  );
}

/** Leyenda compacta para la barra fija: siempre visible al desplazarse. En celular
 *  ocupa su propia fila, con etiquetas cortas y desplazamiento lateral si no entra. */
export function LeyendaPeriodos({ config }: { config: ParametrosComparador }) {
  return (
    <ul className="flex w-full flex-nowrap items-center gap-1 overflow-x-auto sm:w-auto sm:flex-wrap sm:gap-1.5 sm:overflow-visible" aria-label="Períodos comparados">
      {config.periodos.map((p) => {
        const f = fechasDeEspec(p.espec);
        return (
          <li
            key={p.id}
            title={`${fechaCorta(f.desde)} – ${fechaCorta(f.hasta)}`}
            className={cx("inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border px-1.5 text-xs font-semibold text-white sm:px-2", p.id === config.referencia ? "border-white/40 bg-white/[0.06]" : "border-white/10")}
          >
            <MarcaPeriodo id={p.id} />
            <span className="sr-only">
              Período {LETRA[p.id]}: {etiquetaPeriodo(p.espec)}
              {p.id === config.referencia ? " (referencia)" : ""}
            </span>
            <span aria-hidden className="whitespace-nowrap sm:hidden">
              {etiquetaPeriodoCorta(p.espec)}
            </span>
            <span aria-hidden className="hidden whitespace-nowrap sm:inline">
              {etiquetaPeriodo(p.espec)}
            </span>
            {p.id === config.referencia ? (
              <span aria-hidden className="inline-flex items-center gap-0.5 text-[10px] uppercase tracking-wide text-white/60">
                <Star className="h-3 w-3" /> ref.
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

// ── Definición de cada fila de la tabla ──────────────────────────────────────

const TITULO: Record<MetricaComparable, string> = {
  facturacion: "Facturación comercial",
  ventas: "Ventas comerciales",
  cortesias: "Cortesías",
  personas: "Personas registradas",
  personasConSubida: "Personas con subida confirmada",
  coberturaSubida: "Cobertura de subida",
  ticketPromedio: "Ticket promedio",
  ingresoPorPersona: "Ingreso por persona",
  personasPorOperacion: "Personas por operación",
  duracionPromedioPersona: "Duración promedio por persona",
  minutosPersona: "Minutos-persona vendidos",
};

const AYUDA: Record<MetricaComparable, string> = {
  facturacion: "Suma de los importes de las ventas comerciales (sin cortesías). En el Turnero coincide al peso con la fuente “Turnero” de Finanzas. No descuenta costos.",
  ventas: "Operaciones con cargo. Una operación puede incluir varias personas.",
  cortesias: "Operaciones sin cargo (medio “gratis” o importe 0). Cuentan en personas, no en facturación.",
  personas: "Suma de personas de todas las operaciones (incluye cortesías). No son clientes únicos ni unidades de 10 minutos.",
  personasConSubida: "Personas de operaciones con hora de subida registrada.",
  coberturaSubida: "Personas con subida confirmada ÷ personas registradas. Se compara en puntos porcentuales.",
  ticketPromedio: "Facturación comercial ÷ ventas comerciales (por operación, no por persona).",
  ingresoPorPersona: "Facturación comercial ÷ personas de las ventas comerciales.",
  personasPorOperacion: "Personas ÷ operaciones (incluye cortesías).",
  duracionPromedioPersona: "Σ(minutos × personas) ÷ personas con duración registrada.",
  minutosPersona: "Σ minutos comprados × personas de las operaciones con duración registrada (incluye cortesías).",
};

/** Qué operaciones abre cada fila (siempre sumadas a los filtros del tablero). */
const SELECCION: Record<MetricaComparable, { titulo: string; seleccion: Criterios }> = {
  facturacion: { titulo: "Ventas comerciales", seleccion: { tipo: "comerciales" } },
  ventas: { titulo: "Ventas comerciales", seleccion: { tipo: "comerciales" } },
  cortesias: { titulo: "Cortesías", seleccion: { tipo: "cortesias" } },
  personas: { titulo: "Todas las operaciones", seleccion: {} },
  personasConSubida: { titulo: "Operaciones con subida confirmada", seleccion: { conSubida: true } },
  coberturaSubida: { titulo: "Todas las operaciones", seleccion: {} },
  ticketPromedio: { titulo: "Ventas comerciales", seleccion: { tipo: "comerciales" } },
  ingresoPorPersona: { titulo: "Ventas comerciales", seleccion: { tipo: "comerciales" } },
  personasPorOperacion: { titulo: "Todas las operaciones", seleccion: {} },
  duracionPromedioPersona: { titulo: "Todas las operaciones", seleccion: {} },
  minutosPersona: { titulo: "Todas las operaciones", seleccion: {} },
};

/** Las tres métricas que siempre muestran también su promedio por día. */
const CON_PROMEDIO: MetricaComparable[] = ["facturacion", "ventas", "personas"];

function formatearValor(def: DefinicionMetrica, v: number, modo: ModoValor): string {
  if (def.aditiva && modo === "diario") return def.formato === "pesos" ? pesos(v) : decimal(v, Math.abs(v) < 10 ? 2 : 1);
  switch (def.formato) {
    case "pesos":
      return pesos(v);
    case "entero":
      return entero(v);
    case "decimal2":
      return decimal(v, 2);
    case "porcentaje":
      return porcentaje(v);
    case "minutos":
      return minutos(v);
  }
}

function porDiaTexto(def: DefinicionMetrica, total: number, dias: number) {
  const v = total / dias;
  return def.formato === "pesos" ? `${pesos(v)} por día` : `${decimal(v, Math.abs(v) < 10 ? 2 : 1)} por día`;
}

function motivoTexto(m: MetricaComparable, motivo: string | null): string {
  if (motivo === "sin_datos") return "Sin datos disponibles";
  if (motivo === "sin_duracion") return "Sin duración registrada";
  switch (m) {
    case "ticketPromedio":
      return "Sin ventas comerciales";
    case "ingresoPorPersona":
      return "Sin personas en ventas";
    case "duracionPromedioPersona":
      return "Sin duración registrada";
    case "coberturaSubida":
      return "Sin personas registradas";
    default:
      return "Sin operaciones";
  }
}

// ── Componente principal ─────────────────────────────────────────────────────

type Info = { id: IdPeriodo; letra: string; color: string; etiqueta: string; p: ResumenPeriodo };

export default function Comparador({
  config,
  claveFiltros,
  filtros,
  refresco,
  hoyCliente,
  minutoCliente,
  editorAbierto,
  setEditorAbierto,
  onAplicar,
  onReferencia,
  onModo,
  onVerEnTablero,
  onRefrescar,
  onHoras,
}: {
  config: ParametrosComparador;
  /** Filtros del tablero en formato de URL (dur, dias, horas, horasSubida, tipo). */
  claveFiltros: string;
  filtros: Criterios;
  refresco: number;
  hoyCliente: string;
  minutoCliente: number;
  editorAbierto: boolean;
  setEditorAbierto: (v: boolean) => void;
  onAplicar: (c: ParametrosComparador) => void;
  onReferencia: (id: IdPeriodo) => void;
  onModo: (m: ModoValor) => void;
  onVerEnTablero: (desde: string, hasta: string) => void;
  onRefrescar: () => void;
  onHoras: (horas: number[]) => void;
}) {
  const clave = claveDatosComparador(config) + (claveFiltros ? `&${claveFiltros}` : "");
  const pedido = clave + "#" + refresco;
  const [respuesta, setRespuesta] = useState<{ pedido: string; clave: string; datos: RespuestaComparador } | null>(null);
  const [fallo, setFallo] = useState<{ pedido: string; mensaje: string } | null>(null);
  const [detalle, setDetalle] = useState<ConsultaDetalle | null>(null);
  const ultima = useRef("");
  const disparador = useRef<HTMLElement | null>(null);
  const abrirMenu = useMenuAcciones();

  // Una petición por configuración de datos; una respuesta que ya no
  // corresponde (cambio rápido de períodos o filtros) se descarta.
  useEffect(() => {
    const ctrl = new AbortController();
    ultima.current = pedido;
    const fresco = pedido.endsWith("#0") ? "" : "&fresco=1";
    fetch("/api/admin/metricas/stand/comparar?" + clave + fresco, { cache: "no-store", signal: ctrl.signal })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error || "No se pudo calcular la comparación");
        return j as RespuestaComparador;
      })
      .then((j) => {
        if (ultima.current !== pedido) return;
        setRespuesta({ pedido, clave, datos: j });
        onHoras([...new Set(j.periodos.flatMap((p) => p.horasVenta))].sort((a, b) => a - b));
      })
      .catch((e) => {
        if (ctrl.signal.aborted || ultima.current !== pedido) return;
        setFallo({ pedido, mensaje: e instanceof Error ? e.message : "No se pudo calcular la comparación" });
      });
    return () => ctrl.abort();
  }, [pedido, clave, onHoras]);

  const datos = respuesta?.datos ?? null;
  const error = fallo?.pedido === pedido ? fallo.mensaje : null;
  const cargando = respuesta?.pedido !== pedido && !error;
  const desactualizado = Boolean(datos) && respuesta?.clave !== clave;

  const infos: Info[] = useMemo(
    () => (datos?.periodos ?? []).map((p) => ({ id: p.id, letra: LETRA[p.id], color: COLOR_PERIODO[p.id], etiqueta: etiquetaPeriodo(p.espec), p })),
    [datos],
  );
  const ref = infos.find((i) => i.id === config.referencia) ?? infos[0];
  const modo = config.modo;

  const abrirDetalle = (info: Info, titulo: string, seleccion: Criterios, cifra?: ConsultaDetalle["cifra"]) => {
    disparador.current = document.activeElement as HTMLElement | null;
    setDetalle({
      titulo,
      base: respuesta?.clave ?? clave,
      seleccion,
      criterios: [...textosCriterios(filtros).map((t) => `Filtro · ${t}`), ...textosCriterios(seleccion)],
      periodo: info.id,
      origen: { letra: info.letra, etiqueta: `${info.etiqueta} (${rangoTexto(info.p.rango.desde, info.p.rango.hasta)})`, color: info.color },
      cifra,
    });
  };
  const cerrarDetalle = () => {
    setDetalle(null);
    disparador.current?.focus?.();
  };

  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editorAbierto) editorRef.current?.scrollIntoView({ block: "start" });
  }, [editorAbierto]);

  const hoy = datos?.hoy ?? hoyCliente;
  const minuto = datos?.minuto ?? minutoCliente;

  return (
    <div className="mt-6 space-y-6">
      <div ref={editorRef} className="scroll-mt-40">
        {editorAbierto ? (
          <EditorPeriodos
            key={escribirComparador(config).toString()}
            inicial={config}
            hoy={hoy}
            minuto={minuto}
            cobertura={datos?.cobertura ?? null}
            datosDesde={datos?.datosDesde ?? null}
            onAplicar={(c) => {
              onAplicar(c);
              setEditorAbierto(false);
            }}
            onCancelar={() => setEditorAbierto(false)}
          />
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl border border-red-500/40 bg-red-950/30 p-4 text-sm text-red-100">
          <TriangleAlert className="h-5 w-5" aria-hidden />
          {error}
          {datos ? <span className="text-red-100/70">Se muestran los últimos datos cargados.</span> : null}
          <button type="button" onClick={onRefrescar} className={cx("font-semibold underline", FOCO)}>
            Reintentar
          </button>
        </div>
      ) : null}

      {!datos || !ref ? (
        error ? null : (
          <div className="space-y-6" role="status" aria-label="Calculando la comparación">
            <Esqueleto className="h-40" />
            <Esqueleto className="h-96" />
          </div>
        )
      ) : (
        <div className={cx("space-y-6 transition-opacity duration-150", desactualizado || cargando ? "opacity-60" : "opacity-100")} aria-busy={cargando}>
          <EncabezadoComparacion datos={datos} infos={infos} refId={ref.id} modo={modo} onReferencia={onReferencia} onModo={onModo} onVerEnTablero={onVerEnTablero} cargando={cargando} />
          <TablaComparativa infos={infos} refInfo={ref} modo={modo} abrirDetalle={abrirDetalle} />
          <EvolucionComparada infos={infos} abrirDetalle={abrirDetalle} abrirMenu={abrirMenu} />
          <div className="grid gap-6 xl:grid-cols-3">
            <DuracionesComparadas infos={infos} abrirDetalle={abrirDetalle} abrirMenu={abrirMenu} />
            <GruposComparados infos={infos} abrirDetalle={abrirDetalle} abrirMenu={abrirMenu} />
            <PagosComparados infos={infos} abrirDetalle={abrirDetalle} abrirMenu={abrirMenu} />
          </div>
          <p className="rounded-2xl border border-white/10 bg-[#0e0e0e] p-4 text-sm text-white/55">
            El mapa de calor, las franjas horarias y la espera se leen por período: usá “Ver en el tablero” en la cabecera de cada período. Los filtros del tablero ({textosCriterios(filtros).length ? textosCriterios(filtros).join(" · ") : "ninguno"}) se aplican igual a todos los períodos.
          </p>
        </div>
      )}

      {detalle ? <DetalleOperaciones key={JSON.stringify(detalle)} consulta={detalle} onCerrar={cerrarDetalle} /> : null}
    </div>
  );
}

type AbrirDetalle = (info: Info, titulo: string, seleccion: Criterios, cifra?: ConsultaDetalle["cifra"]) => void;

// ── Encabezado: una tarjeta por período (las "columnas") ────────────────────

function estadoPeriodo(p: ResumenPeriodo, datos: RespuestaComparador): Array<{ texto: string; tono: "ambar" | "gris" | "neutro" }> {
  const out: Array<{ texto: string; tono: "ambar" | "gris" | "neutro" }> = [];
  const d = p.dias;
  if (d.conDatos === 0) out.push({ texto: "Sin datos disponibles", tono: "gris" });
  else if (d.sinDatos > 0) out.push({ texto: `Datos parciales: ${d.conDatos} de ${d.transcurridos} días`, tono: "ambar" });
  if (p.rango.incompleto && p.rango.hasta === datos.hoy) out.push({ texto: `En curso · datos hasta hoy ${minutoTexto(datos.minuto)}`, tono: "ambar" });
  if (d.futuros > 0) out.push({ texto: `${d.futuros} ${d.futuros === 1 ? "día futuro" : "días futuros"}, todavía sin datos`, tono: "gris" });
  if (p.recortado && datos.avance) out.push({ texto: `Mismo avance: primeros ${datos.avance.dias} días`, tono: "neutro" });
  if (!out.length) out.push({ texto: "Período completo", tono: "neutro" });
  return out;
}

function fuenteTexto(p: ResumenPeriodo) {
  if (p.fuentes.excel && p.fuentes.turnero) return "Excel histórico y Turnero";
  if (p.fuentes.excel) return "Excel histórico";
  if (p.fuentes.turnero) return "Turnero";
  return p.dias.conDatos ? "Sin operaciones que cumplan los filtros" : "Ninguna fuente cubre estas fechas";
}

function EncabezadoComparacion({
  datos,
  infos,
  refId,
  modo,
  onReferencia,
  onModo,
  onVerEnTablero,
  cargando,
}: {
  datos: RespuestaComparador;
  infos: Info[];
  refId: IdPeriodo;
  modo: ModoValor;
  onReferencia: (id: IdPeriodo) => void;
  onModo: (m: ModoValor) => void;
  onVerEnTablero: (desde: string, hasta: string) => void;
  cargando: boolean;
}) {
  const largos = [...new Set(infos.map((i) => i.p.dias.conDatos))];
  const refInfo = infos.find((i) => i.id === refId)!;
  return (
    <section aria-labelledby="comparacion-titulo" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-red-500">Stand · Comparación personalizada</p>
          <h2 id="comparacion-titulo" className="mt-1 text-2xl font-bold text-white sm:text-3xl">
            {infos.map((i) => i.etiqueta).join(" · ")}
          </h2>
          <p className="mt-1 text-sm text-white/55" aria-live="polite">
            {cargando ? "Actualizando…" : `Datos de las ${new Date(datos.generado).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}`}
            {datos.avance ? ` · Al mismo avance: primeros ${datos.avance.dias} días de cada período${datos.avance.corteMinuto != null ? `, el último hasta las ${minutoTexto(datos.avance.corteMinuto)}` : ""}.` : " · Cada período con sus fechas completas."}
          </p>
        </div>
      </div>

      <ul className={cx("grid gap-3", infos.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2")} aria-label="Períodos">
        {infos.map((i) => {
          const p = i.p;
          const esRef = i.id === refId;
          return (
            <li key={i.id} className={cx("flex flex-col rounded-2xl border bg-[#0e0e0e] p-4", esRef ? "border-white/35" : "border-white/10")} style={{ borderTopColor: i.color, borderTopWidth: 3 }}>
              <div className="flex items-start justify-between gap-2">
                <p className="flex items-center gap-2 text-lg font-bold text-white">
                  <MarcaPeriodo id={i.id} grande />
                  <span>
                    <span className="sr-only">Período {i.letra}: </span>
                    {i.etiqueta}
                  </span>
                </p>
                {esRef ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-white/25 px-2 py-0.5 text-[11px] font-semibold text-white">
                    <Star className="h-3 w-3" aria-hidden /> Referencia
                  </span>
                ) : (
                  <button type="button" onClick={() => onReferencia(i.id)} className={cx("min-h-9 rounded-full border border-white/15 px-2.5 text-[11px] font-semibold text-white/70 hover:text-white", FOCO)}>
                    Usar como referencia
                  </button>
                )}
              </div>
              <p className="mt-2 text-sm tabular-nums text-white/80">
                {fechaCorta(p.elegido.desde)} – {fechaCorta(p.elegido.hasta)} · {entero(p.dias.elegidos)} {p.dias.elegidos === 1 ? "día" : "días"}
              </p>
              {p.recortado ? (
                <p className="text-xs tabular-nums text-white/60">
                  Se compara {fechaCorta(p.efectivo.desde)} – {fechaCorta(p.efectivo.hasta)}
                  {p.rango.corteMinuto != null ? ` hasta las ${minutoTexto(p.rango.corteMinuto)}` : ""}
                </p>
              ) : null}
              <p className="mt-1 text-xs text-white/55">
                {entero(p.dias.conDatos)} {p.dias.conDatos === 1 ? "día" : "días"} con datos disponibles
                {p.dias.transcurridos !== p.dias.efectivos ? ` de ${entero(p.dias.transcurridos)} transcurridos` : ""} · {fuenteTexto(p)}
              </p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {estadoPeriodo(p, datos).map((e) => (
                  <li
                    key={e.texto}
                    className={cx(
                      "rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                      e.tono === "ambar" ? "border-amber-400/40 bg-amber-400/10 text-amber-200" : e.tono === "gris" ? "border-white/15 bg-white/[0.04] text-white/60" : "border-white/15 text-white/75",
                    )}
                  >
                    {e.texto}
                  </li>
                ))}
              </ul>
              {p.dias.conDatos === 0 ? (
                <p className="mt-2 text-xs text-white/55">
                  {datos.datosDesde && p.rango.hasta < datos.datosDesde
                    ? `El primer registro del Stand es del ${fechaCorta(datos.datosDesde)}. Esto es “sin datos”, no un cero de ventas.`
                    : "Ninguna fuente (Turnero o Excel importado) cubre estas fechas: no se muestra como cero."}
                </p>
              ) : null}
              <button
                type="button"
                onClick={() => onVerEnTablero(p.rango.desde, p.rango.hasta)}
                className={cx("mt-auto self-start pt-3 text-xs font-semibold text-red-300 hover:text-red-200 hover:underline", FOCO)}
                title={p.rango.corteMinuto != null ? "El tablero muestra los días completos (sin el corte de minuto)" : undefined}
              >
                Ver en el tablero →
              </button>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-[#0e0e0e] p-4">
        <Segmentado
          etiqueta="Cómo leer las cifras"
          opciones={[
            { valor: "total", texto: "Totales" },
            { valor: "diario", texto: "Promedio por día" },
          ]}
          valor={modo}
          onChange={onModo}
          chico
        />
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-white/60">
          {modo === "diario" ? (
            <>
              <strong className="text-white/80">Promedio por día</strong> = total ÷ días calendario transcurridos con datos disponibles ({infos.map((i) => `${i.letra}: ${i.p.dias.conDatos}`).join(" · ")}). Incluye días sin actividad; no es un promedio por día abierto porque no se registran los horarios de apertura. Hoy cuenta como un día aunque esté en curso. Ticket, ingreso por persona y demás cocientes no cambian.
            </>
          ) : (
            <>
              <strong className="text-white/80">Totales</strong> de cada período con sus fechas.
              {largos.length > 1 ? " Los períodos tienen distinta cantidad de días con datos: para comparar el ritmo, usá “Promedio por día” o “Comparar al mismo avance”." : ""}
            </>
          )}{" "}
          Variación de cada período contra la referencia <strong className="text-white/80">{refInfo.letra} · {refInfo.etiqueta}</strong>: período − referencia; el % es esa diferencia ÷ el valor de la referencia.
        </p>
      </div>
    </section>
  );
}

// ── Tabla comparativa (escritorio) y tarjetas por indicador (celular) ────────

function DeltaContra({ v, def, modo, refLetra }: { v: VariacionContra; def: DefinicionMetrica; modo: ModoValor; refLetra: string }) {
  if (v.motivo === "es_referencia") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-white/45">
        <Star className="h-3 w-3" aria-hidden /> Referencia
      </span>
    );
  }
  if (v.motivo === "periodo_sin_valor") return null;
  if (v.motivo === "referencia_sin_datos") return <span className="text-xs text-white/45">Sin comparación: {refLetra} no tiene datos disponibles</span>;
  if (v.motivo === "referencia_sin_valor") return <span className="text-xs text-white/45">Sin comparación: {refLetra} no tiene base</span>;
  const d = v.diferencia ?? 0;
  const igual = def.variacion === "puntos" ? Math.abs(d) < 0.05 : v.porcentaje != null ? Math.abs(v.porcentaje) < 0.0005 : d === 0;
  const sube = d > 0;
  const bueno = igual || def.mejorSiSube == null ? null : sube === def.mejorSiSube;
  const Icono = igual ? Minus : sube ? ArrowUpRight : ArrowDownRight;
  const abs =
    def.variacion === "puntos"
      ? `${decimal(Math.abs(d), 1)} p.p.`
      : def.aditiva && modo === "diario"
        ? def.formato === "pesos"
          ? pesos(Math.abs(d))
          : decimal(Math.abs(d), Math.abs(d) < 10 ? 2 : 1)
        : def.formato === "pesos"
          ? pesos(Math.abs(d))
          : def.formato === "decimal2"
            ? decimal(Math.abs(d), 2)
            : def.formato === "minutos"
              ? minutos(Math.abs(d))
              : entero(Math.abs(d));
  const signo = igual ? "±" : sube ? "+" : "−";
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      <span
        className={cx(
          "inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-semibold tabular-nums",
          bueno === null ? "bg-white/[0.06] text-white/75" : bueno ? "bg-emerald-500/10 text-emerald-300" : "bg-red-500/10 text-red-300",
        )}
      >
        <Icono className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">{igual ? "Sin cambio" : sube ? "Mayor que la referencia" : "Menor que la referencia"}</span>
        {signo}
        {abs}
        {v.porcentaje != null && !igual ? ` · ${signo}${porcentaje(Math.abs(v.porcentaje))}` : ""}
      </span>
      <span className="text-white/45">
        vs {refLetra}
        {v.motivo === "referencia_cero" ? " (en 0: sin %)" : ""}
      </span>
    </span>
  );
}

function Celda({ info, refInfo, def, modo, abrirDetalle, compacta }: { info: Info; refInfo: Info; def: DefinicionMetrica; modo: ModoValor; abrirDetalle: AbrirDetalle; compacta?: boolean }) {
  const m = def.clave;
  const val = valorMetrica(info.p, m, modo);
  const v = variacionContra(info.p, refInfo.p, m, modo);
  const total = valorMetrica(info.p, m, "total").valor;
  const dias = info.p.dias.conDatos;
  const secundario =
    val.valor == null || total == null
      ? null
      : def.aditiva && modo === "diario"
        ? `total ${formatearValor(def, total, "total")} en ${entero(dias)} ${dias === 1 ? "día" : "días"}`
        : CON_PROMEDIO.includes(m) && dias > 0
          ? porDiaTexto(def, total, dias)
          : null;
  const contenido = (
    <>
      <span className={cx("block font-bold tabular-nums", val.valor == null ? "text-sm font-semibold text-white/45" : compacta ? "text-base text-white" : "text-lg text-white")}>
        {val.valor == null ? motivoTexto(m, val.motivo) : formatearValor(def, val.valor, modo)}
        {val.valor != null && def.aditiva && modo === "diario" ? <span className="ml-1 text-xs font-normal text-white/50">por día</span> : null}
      </span>
      {secundario ? <span className="block text-xs tabular-nums text-white/50">{secundario}</span> : null}
      <span className="mt-1 block">
        <DeltaContra v={v} def={def} modo={modo} refLetra={refInfo.letra} />
      </span>
    </>
  );
  if (val.valor == null || info.p.totales.operaciones === 0) return <div className="px-2 py-1.5">{contenido}</div>;
  const sel = SELECCION[m];
  return (
    <button
      type="button"
      onClick={() =>
        abrirDetalle(info, `${TITULO[m]} · ${sel.titulo.toLowerCase()}`, sel.seleccion, {
          etiqueta: `${TITULO[m]} (${info.letra})`,
          valor: total != null ? formatearValor(def, total, "total") : "—",
          nota: def.aditiva && modo === "diario" && val.valor != null ? `Total del período = ${formatearValor(def, val.valor, "diario")} por día × ${dias} días` : "Cifra de la comparación",
        })
      }
      aria-label={`${TITULO[m]}, período ${info.letra} (${info.etiqueta}): ${formatearValor(def, val.valor, modo)}${def.aditiva && modo === "diario" ? " por día" : ""}. Ver operaciones`}
      className={cx("block w-full rounded-xl px-2 py-1.5 text-left hover:bg-white/[0.05]", FOCO)}
    >
      {contenido}
    </button>
  );
}

function TablaComparativa({ infos, refInfo, modo, abrirDetalle }: { infos: Info[]; refInfo: Info; modo: ModoValor; abrirDetalle: AbrirDetalle }) {
  return (
    <section aria-labelledby="tabla-comparativa-titulo" className="rounded-2xl border border-white/10 bg-[#0e0e0e] p-4 sm:p-5">
      <h3 id="tabla-comparativa-titulo" className="flex items-center gap-1.5 text-base font-semibold text-white">
        Indicadores por período
        <Ayuda titulo="Indicadores por período">
          Las mismas definiciones del tablero, calculadas por separado para cada período con los mismos filtros. Tocá una cifra para ver las operaciones que la forman: el detalle suma exactamente esa cifra.
        </Ayuda>
      </h3>
      <p className="mt-0.5 text-sm text-white/50">
        {modo === "diario" ? "Promedio por día (los cocientes no cambian)." : "Totales de cada período."} Variación contra {refInfo.letra} · {refInfo.etiqueta}.
      </p>

      {/* Escritorio: tabla con la primera columna fija. */}
      <div className="mt-4 hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[760px] border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">Indicadores del Stand por período, con la variación contra el período de referencia {refInfo.letra}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 w-56 border-b border-white/10 bg-[#0e0e0e] px-2 pb-3 align-bottom text-xs font-semibold uppercase tracking-[0.1em] text-white/45">
                Indicador
              </th>
              {infos.map((i) => (
                <th key={i.id} scope="col" className="border-b border-white/10 px-2 pb-3 align-bottom font-normal">
                  <span className="flex items-center gap-2 font-semibold text-white">
                    <MarcaPeriodo id={i.id} />
                    {i.etiqueta}
                    {i.id === refInfo.id ? <Star className="h-3.5 w-3.5 text-white/60" aria-label="referencia" /> : null}
                  </span>
                  <span className="mt-0.5 block text-xs tabular-nums text-white/50">
                    {fechaCorta(i.p.rango.desde)} – {fechaCorta(i.p.efectivo.hasta)} · {entero(i.p.dias.conDatos)} {i.p.dias.conDatos === 1 ? "día" : "días"} con datos
                    {i.p.rango.incompleto ? " · en curso" : ""}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {METRICAS_COMPARABLES.map((def) => (
              <tr key={def.clave} className="align-top">
                <th scope="row" className="sticky left-0 z-10 border-b border-white/[0.06] bg-[#0e0e0e] px-2 py-2.5 text-left font-normal">
                  <span className="flex items-center gap-1 text-sm font-semibold text-white/85">
                    {TITULO[def.clave]}
                    <Ayuda titulo={TITULO[def.clave]}>{AYUDA[def.clave]}</Ayuda>
                  </span>
                </th>
                {infos.map((i) => (
                  <td key={i.id} className="border-b border-white/[0.06] px-1 py-1">
                    <Celda info={i} refInfo={refInfo} def={def} modo={modo} abrirDetalle={abrirDetalle} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Celular y tablet: una tarjeta por indicador, cada período en su fila. */}
      <ul className="mt-4 space-y-3 lg:hidden">
        {METRICAS_COMPARABLES.map((def) => (
          <li key={def.clave} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
            <p className="flex items-center gap-1 text-sm font-semibold text-white">
              {TITULO[def.clave]}
              <Ayuda titulo={TITULO[def.clave]}>{AYUDA[def.clave]}</Ayuda>
            </p>
            <ul className="mt-1 divide-y divide-white/[0.06]">
              {infos.map((i) => (
                <li key={i.id} className="flex items-start gap-2 py-1.5">
                  <span className="mt-2 flex w-24 shrink-0 items-center gap-1.5 text-xs font-semibold text-white/75">
                    <MarcaPeriodo id={i.id} />
                    <span className="truncate">{i.etiqueta}</span>
                  </span>
                  <div className="min-w-0 flex-1">
                    <Celda info={i} refInfo={refInfo} def={def} modo={modo} abrirDetalle={abrirDetalle} compacta />
                  </div>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Evolución superpuesta por día transcurrido ───────────────────────────────

type MenuAbrir = ReturnType<typeof useMenuAcciones>;

const METRICAS_SERIE: Array<{ valor: MetricaSerie; texto: string }> = [
  { valor: "facturacion", texto: "Facturación" },
  { valor: "ventas", texto: "Ventas" },
  { valor: "personas", texto: "Personas" },
];
const UNIDAD_SERIE: Record<MetricaSerie, string> = { facturacion: "facturación comercial", ventas: "ventas comerciales", personas: "personas registradas" };

function EvolucionComparada({ infos, abrirDetalle, abrirMenu }: { infos: Info[]; abrirDetalle: AbrirDetalle; abrirMenu: MenuAbrir }) {
  const [metrica, setMetrica] = useState<MetricaSerie>("facturacion");
  const [agrup, setAgrup] = useState<"auto" | AgrupacionComparada>("auto");
  const [acumulado, setAcumulado] = useState(false);
  const [ocultos, setOcultos] = useState<IdPeriodo[]>([]);
  const largo = Math.max(...infos.map((i) => i.p.serie.length), 1);
  const modo: AgrupacionComparada = agrup !== "auto" ? agrup : largo <= 62 ? "dia" : largo <= 200 ? "semana" : "mes";
  const fmt = metrica === "facturacion" ? pesos : entero;
  const fmtEje = metrica === "facturacion" ? pesosCorto : entero;

  const todas = useMemo(
    () =>
      infos.map((i) => ({
        info: i,
        puntos: serieComparada(i.p.serie, metrica, modo, acumulado),
      })),
    [infos, metrica, modo, acumulado],
  );
  const posiciones = Math.max(...todas.map((t) => t.puntos.length), 1);
  const etiquetaBloque = (desde: string, hasta: string) => (desde === hasta ? `${DIAS_CORTOS[diaSemanaDe(desde)]} ${fechaCorta(desde)}` : rangoTexto(desde, hasta));
  const series: SerieSuperpuesta[] = todas
    .filter((t) => !ocultos.includes(t.info.id))
    .map((t) => ({
      id: t.info.id,
      letra: t.info.letra,
      nombre: t.info.etiqueta,
      color: t.info.color,
      puntos: t.puntos.map((p) => ({
        indice: p.indice,
        valor: p.valor,
        etiquetaLarga: etiquetaBloque(p.desde, p.hasta) + (p.diasConDatos < p.diasBloque && p.diasConDatos > 0 ? ` (${p.diasConDatos} de ${p.diasBloque} días con datos)` : ""),
        extra: p.valor != null && !acumulado ? `${entero(p.operaciones)} operaciones` : undefined,
      })),
    }));
  const etiquetaIndice = (i: number) => (modo === "dia" ? `Día ${i + 1}` : modo === "semana" ? `Días ${i * 7 + 1} a ${i * 7 + 7}` : `Mes ${i + 1}`);
  const etiquetaEje = modo === "dia" ? "Días desde el inicio de cada período" : modo === "semana" ? "Bloques de 7 días desde el inicio" : "Meses desde el inicio";
  const terminanAntes = infos.filter((i) => i.p.dias.futuros > 0);

  return (
    <Tarjeta
      titulo="Evolución comparada"
      id="evolucion-comparada"
      subtitulo={`${UNIDAD_SERIE[metrica].charAt(0).toUpperCase() + UNIDAD_SERIE[metrica].slice(1)}${acumulado ? " acumulada" : ""} por ${modo === "dia" ? "día" : modo === "semana" ? "bloque de 7 días" : "mes"}, alineada desde el inicio de cada período (día 1 contra día 1).`}
      ayuda="Cada línea es un período con su color y su letra. El eje cuenta días (o bloques) desde el inicio de cada período; el tooltip muestra la fecha real. Un día sin datos disponibles no tiene punto (la línea se corta) y un período más corto simplemente termina antes: nunca cae a cero. Un día sin actividad (con datos) sí vale cero."
      acciones={
        <>
          <Segmentado etiqueta="Métrica de la evolución" opciones={METRICAS_SERIE} valor={metrica} onChange={setMetrica} chico />
          <Segmentado
            etiqueta="Agrupar por"
            opciones={[
              { valor: "auto", texto: "Auto" },
              { valor: "dia", texto: "Día" },
              { valor: "semana", texto: "7 días" },
              { valor: "mes", texto: "Mes" },
            ]}
            valor={agrup}
            onChange={setAgrup}
            chico
          />
          <Segmentado
            etiqueta="Valores"
            opciones={[
              { valor: "no", texto: "Por día" },
              { valor: "si", texto: "Acumulado" },
            ]}
            valor={acumulado ? "si" : "no"}
            onChange={(v) => setAcumulado(v === "si")}
            chico
          />
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Mostrar u ocultar períodos">
        {infos.map((i) => {
          const visible = !ocultos.includes(i.id);
          return (
            <button
              key={i.id}
              type="button"
              aria-pressed={visible}
              onClick={() => setOcultos((o) => (visible ? [...o, i.id] : o.filter((x) => x !== i.id)))}
              className={cx("inline-flex min-h-9 items-center gap-2 rounded-xl border px-2.5 text-xs font-semibold", visible ? "border-white/20 text-white" : "border-white/10 text-white/40 line-through", FOCO)}
            >
              <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ background: visible ? i.color : "#4a4a47" }} />
              {i.letra} · {i.etiqueta}
            </button>
          );
        })}
      </div>
      {series.length ? (
        <GraficoSuperpuesto
          series={series}
          posiciones={posiciones}
          etiquetaIndice={etiquetaIndice}
          etiquetaEje={etiquetaEje}
          formatear={fmt}
          formatearEje={fmtEje}
          nombreMetrica={UNIDAD_SERIE[metrica]}
          onElegir={(idx, el) => {
            const acciones = todas
              .filter((t) => !ocultos.includes(t.info.id))
              .map((t) => ({ t, p: t.puntos.find((x) => x.indice === idx) }))
              .filter((x) => x.p && x.p.operaciones > 0)
              .map(({ t, p }) => ({
                etiqueta: `Ver ${entero(p!.operaciones)} operaciones de ${t.info.letra} · ${etiquetaBloque(p!.desde, p!.hasta)}`,
                descripcion: `Período ${t.info.letra} (${t.info.etiqueta}); el comparador no cambia`,
                icono: <List className="h-4 w-4" />,
                onClick: () =>
                  abrirDetalle(t.info, etiquetaBloque(p!.desde, p!.hasta), p!.desde === p!.hasta ? { fecha: p!.desde } : { fechaDesde: p!.desde, fechaHasta: p!.hasta }, {
                    etiqueta: `${UNIDAD_SERIE[metrica]} (${t.info.letra})`,
                    valor: acumulado ? "—" : fmt(p!.valor ?? 0),
                    nota: acumulado ? "El gráfico muestra el acumulado; acá, solo ese día o bloque" : "Cifra del gráfico",
                  }),
              }));
            abrirMenu(el, etiquetaIndice(idx), acciones.length ? acciones : [{ etiqueta: "Sin operaciones en esta posición", descripcion: "Ningún período visible tiene ventas acá", onClick: () => {} }]);
          }}
        />
      ) : (
        <SinDatos titulo="Todos los períodos están ocultos">Activá al menos uno en la leyenda.</SinDatos>
      )}
      {terminanAntes.length ? (
        <p className="mt-2 text-xs text-white/50">
          {terminanAntes.map((i) => `${i.letra} está en curso: llega hasta el día ${i.p.dias.transcurridos} de ${i.p.dias.elegidos}`).join(" · ")}. Los días que todavía no ocurrieron no tienen punto.
        </p>
      ) : null}
      <TablaAccesible
        titulo="Ver la evolución como tabla"
        columnas={["Posición", ...infos.map((i) => `${i.letra} · ${i.etiqueta}`)]}
        filas={Array.from({ length: posiciones }, (_, idx) => [
          etiquetaIndice(idx),
          ...todas.map((t) => {
            const p = t.puntos.find((x) => x.indice === idx);
            return p ? `${etiquetaBloque(p.desde, p.hasta)}: ${p.valor == null ? "sin datos" : fmt(p.valor)}` : "—";
          }),
        ])}
      />
    </Tarjeta>
  );
}

// ── Desgloses lado a lado ────────────────────────────────────────────────────

type ModoDesglose = "participacion" | "total";

function DuracionesComparadas({ infos, abrirDetalle, abrirMenu }: { infos: Info[]; abrirDetalle: AbrirDetalle; abrirMenu: MenuAbrir }) {
  const [modo, setModo] = useState<ModoDesglose>("participacion");
  const ps = infos.map((i) => i.p);
  const clases = clasesPresentes(ps);
  const grupos: GrupoBarras[] = clases.map((clase) => ({
    clave: clase,
    etiqueta: ETIQUETA_DURACION[clase],
    barras: infos.map((i) => {
      const d = i.p.duraciones.find((x) => x.clase === clase);
      const sinDatos = i.p.dias.conDatos === 0;
      const valor = sinDatos ? null : modo === "participacion" ? (d?.participacionPersonas ?? 0) : (d?.personas ?? 0);
      return {
        id: i.id,
        letra: i.letra,
        nombre: i.etiqueta,
        color: i.color,
        valor,
        texto: valor == null ? "sin datos" : modo === "participacion" ? `${porcentaje(valor)} · ${entero(d?.personas ?? 0)}` : `${entero(valor)} personas`,
        tooltip: () => (
          <TipContenido
            titulo={`${ETIQUETA_DURACION[clase]} · ${i.letra} ${i.etiqueta}`}
            filas={
              sinDatos
                ? [["Datos", "sin datos disponibles"]]
                : [
                    ["Personas", `${entero(d?.personas ?? 0)} (${porcentaje(d?.participacionPersonas ?? 0)})`],
                    ["Ventas comerciales", entero(d?.ventas ?? 0)],
                    ["Facturación", pesos(d?.facturacion ?? 0)],
                    ["Ticket promedio", pesos(d?.ticketPromedio ?? null)],
                  ]
            }
          />
        ),
      };
    }),
  }));
  return (
    <Tarjeta
      titulo="Duración comprada"
      id="duraciones-comparadas"
      subtitulo={modo === "participacion" ? "Participación de personas por duración en cada período." : "Personas por duración en cada período."}
      ayuda="Cada duración del catálogo es una categoría propia: 15 y 30 min (catálogo hasta el 30/09/2026) y 10, 20 y 30 min (desde el 01/10/2026). La participación sirve para comparar períodos de distinto tamaño."
      acciones={
        <Segmentado
          etiqueta="Medida de duración"
          opciones={[
            { valor: "participacion", texto: "% personas" },
            { valor: "total", texto: "Personas" },
          ]}
          valor={modo}
          onChange={setModo}
          chico
        />
      }
    >
      {catalogosDistintos(ps) ? (
        <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-3 text-xs text-amber-100">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Los períodos cruzan el cambio de catálogo: 15/30 min hasta el 30/09/2026 y 10/20/30 min desde el 01/10/2026. Cada duración se muestra por separado; no son equivalentes una a una.
        </p>
      ) : null}
      {grupos.length ? (
        <BarrasAgrupadas
          grupos={grupos}
          etiqueta="Duraciones por período"
          onElegir={(g, b, el) => {
            const info = infos.find((i) => i.id === b.id)!;
            const d = info.p.duraciones.find((x) => x.clase === g.clave);
            abrirMenu(el, `${g.etiqueta} · ${info.letra}`, [
              {
                etiqueta: `Ver ${entero(d?.operaciones ?? 0)} operaciones`,
                descripcion: `Período ${info.letra} (${info.etiqueta}); el comparador no cambia`,
                icono: <List className="h-4 w-4" />,
                onClick: () => abrirDetalle(info, `Duración ${g.etiqueta}`, { duraciones: [g.clave as ClaseDuracion] }, { etiqueta: `Personas (${info.letra})`, valor: entero(d?.personas ?? 0), nota: `${porcentaje(d?.participacionPersonas ?? 0)} de las personas del período` }),
              },
            ]);
          }}
        />
      ) : (
        <SinDatos titulo="Sin duraciones registradas" />
      )}
      <TablaAccesible
        titulo="Ver como tabla"
        columnas={["Duración", ...infos.map((i) => `${i.letra} · ${i.etiqueta}`)]}
        filas={clases.map((c) => [
          ETIQUETA_DURACION[c],
          ...infos.map((i) => {
            if (!i.p.dias.conDatos) return "sin datos";
            const d = i.p.duraciones.find((x) => x.clase === c);
            return `${entero(d?.personas ?? 0)} personas (${porcentaje(d?.participacionPersonas ?? 0)})`;
          }),
        ])}
      />
    </Tarjeta>
  );
}

function GruposComparados({ infos, abrirDetalle, abrirMenu }: { infos: Info[]; abrirDetalle: AbrirDetalle; abrirMenu: MenuAbrir }) {
  const [modo, setModo] = useState<ModoDesglose>("participacion");
  const nombre = (g: number) => (g >= 4 ? "4 o más personas" : `${g} ${g === 1 ? "persona" : "personas"}`);
  const grupos: GrupoBarras[] = [1, 2, 3, 4].map((g) => ({
    clave: String(g),
    etiqueta: nombre(g),
    barras: infos.map((i) => {
      const f = i.p.grupos[g - 1];
      const sinDatos = i.p.dias.conDatos === 0;
      const valor = sinDatos ? null : modo === "participacion" ? f.participacionOperaciones : f.operaciones;
      return {
        id: i.id,
        letra: i.letra,
        nombre: i.etiqueta,
        color: i.color,
        valor,
        texto: valor == null ? "sin datos" : modo === "participacion" ? `${porcentaje(valor)} · ${entero(f.operaciones)}` : `${entero(valor)} operaciones`,
        tooltip: () => (
          <TipContenido
            titulo={`${nombre(g)} · ${i.letra} ${i.etiqueta}`}
            filas={sinDatos ? [["Datos", "sin datos disponibles"]] : [["Operaciones", `${entero(f.operaciones)} (${porcentaje(f.participacionOperaciones)})`], ["Personas", entero(f.personas)], ["Facturación", pesos(f.facturacion)]]}
          />
        ),
      };
    }),
  }));
  return (
    <Tarjeta
      titulo="Tamaño de los grupos"
      id="grupos-comparados"
      subtitulo={modo === "participacion" ? "Participación de operaciones por personas en cada operación." : "Operaciones por tamaño del grupo."}
      ayuda="Cuenta operaciones según cuántas personas incluyen (incluye cortesías)."
      acciones={
        <Segmentado
          etiqueta="Medida de grupos"
          opciones={[
            { valor: "participacion", texto: "% operaciones" },
            { valor: "total", texto: "Operaciones" },
          ]}
          valor={modo}
          onChange={setModo}
          chico
        />
      }
    >
      <BarrasAgrupadas
        grupos={grupos}
        etiqueta="Tamaño de los grupos por período"
        onElegir={(g, b, el) => {
          const info = infos.find((i) => i.id === b.id)!;
          const f = info.p.grupos[Number(g.clave) - 1];
          abrirMenu(el, `${g.etiqueta} · ${info.letra}`, [
            {
              etiqueta: `Ver ${entero(f.operaciones)} operaciones`,
              descripcion: `Período ${info.letra} (${info.etiqueta}); el comparador no cambia`,
              icono: <List className="h-4 w-4" />,
              onClick: () => abrirDetalle(info, `Grupos de ${g.etiqueta}`, { grupo: Number(g.clave) }, { etiqueta: `Operaciones (${info.letra})`, valor: entero(f.operaciones) }),
            },
          ]);
        }}
      />
      <TablaAccesible
        titulo="Ver como tabla"
        columnas={["Grupo", ...infos.map((i) => `${i.letra} · ${i.etiqueta}`)]}
        filas={[1, 2, 3, 4].map((g) => [nombre(g), ...infos.map((i) => (i.p.dias.conDatos ? `${entero(i.p.grupos[g - 1].operaciones)} (${porcentaje(i.p.grupos[g - 1].participacionOperaciones)})` : "sin datos"))])}
      />
    </Tarjeta>
  );
}

function PagosComparados({ infos, abrirDetalle, abrirMenu }: { infos: Info[]; abrirDetalle: AbrirDetalle; abrirMenu: MenuAbrir }) {
  const [modo, setModo] = useState<ModoDesglose>("participacion");
  const medios = mediosPresentes(infos.map((i) => i.p)).filter((m) => m !== "GRATIS");
  const nombre = (m: string) => m.charAt(0) + m.slice(1).toLowerCase();
  const grupos: GrupoBarras[] = medios.map((m) => ({
    clave: m,
    etiqueta: nombre(m),
    barras: infos.map((i) => {
      const f = i.p.pagos.find((x) => x.metodo === m);
      const sinDatos = i.p.dias.conDatos === 0;
      const total = i.p.pagos.filter((x) => x.metodo !== "GRATIS").reduce((s, x) => s + x.monto, 0);
      const part = total ? (f?.monto ?? 0) / total : 0;
      const valor = sinDatos ? null : modo === "participacion" ? part : (f?.monto ?? 0);
      return {
        id: i.id,
        letra: i.letra,
        nombre: i.etiqueta,
        color: i.color,
        valor,
        texto: valor == null ? "sin datos" : modo === "participacion" ? `${porcentaje(part)} · ${pesosCorto(f?.monto ?? 0)}` : pesos(valor),
        tooltip: () => (
          <TipContenido
            titulo={`${nombre(m)} · ${i.letra} ${i.etiqueta}`}
            filas={sinDatos ? [["Datos", "sin datos disponibles"]] : [["Monto", pesos(f?.monto ?? 0)], ["Participación", porcentaje(part)], ["Operaciones", entero(f?.operaciones ?? 0)]]}
            nota="Los pagos mixtos se reparten por medio según el detalle de pagos (igual que en Finanzas)."
          />
        ),
      };
    }),
  }));
  return (
    <Tarjeta
      titulo="Medios de pago"
      id="pagos-comparados"
      subtitulo={modo === "participacion" ? "Participación del monto cobrado por medio." : "Monto cobrado por medio."}
      ayuda="Usa el detalle de pagos de cada operación (la misma regla que Finanzas). Las cortesías no tienen monto: se cuentan en la fila Cortesías de la tabla."
      acciones={
        <Segmentado
          etiqueta="Medida de medios de pago"
          opciones={[
            { valor: "participacion", texto: "% monto" },
            { valor: "total", texto: "Monto" },
          ]}
          valor={modo}
          onChange={setModo}
          chico
        />
      }
    >
      {grupos.length ? (
        <BarrasAgrupadas
          grupos={grupos}
          etiqueta="Medios de pago por período"
          onElegir={(g, b, el) => {
            const info = infos.find((i) => i.id === b.id)!;
            const f = info.p.pagos.find((x) => x.metodo === g.clave);
            abrirMenu(el, `${g.etiqueta} · ${info.letra}`, [
              {
                etiqueta: `Ver ${entero(f?.operaciones ?? 0)} operaciones`,
                descripcion: "Incluye pagos mixtos que usaron este medio",
                icono: <List className="h-4 w-4" />,
                onClick: () => abrirDetalle(info, `Pagado con ${g.etiqueta.toLowerCase()}`, { medio: g.clave }, { etiqueta: `Monto con este medio (${info.letra})`, valor: pesos(f?.monto ?? 0) }),
              },
            ]);
          }}
        />
      ) : (
        <SinDatos titulo="Sin cobros en los períodos" />
      )}
      <TablaAccesible
        titulo="Ver como tabla"
        columnas={["Medio", ...infos.map((i) => `${i.letra} · ${i.etiqueta}`)]}
        filas={medios.map((m) => [nombre(m), ...infos.map((i) => (i.p.dias.conDatos ? pesos(i.p.pagos.find((x) => x.metodo === m)?.monto ?? 0) : "sin datos"))])}
      />
    </Tarjeta>
  );
}

// ── Editor de períodos (borrador; "Aplicar comparación" lo confirma) ────────

type FilaBorrador = { id: IdPeriodo; tipo: EspecPeriodo["tipo"]; mes: string; anioMes: string; anio: string; desde: string; hasta: string };

function filaDesdeEspec(id: IdPeriodo, e: EspecPeriodo): FilaBorrador {
  const f = fechasDeEspec(e);
  return { id, tipo: e.tipo, mes: f.desde.slice(5, 7), anioMes: f.desde.slice(0, 4), anio: f.desde.slice(0, 4), desde: f.desde, hasta: f.hasta };
}

function especDeFila(f: FilaBorrador): EspecPeriodo | string {
  if (f.tipo === "mes") return leerEspec(`${f.anioMes}-${f.mes}`) ?? "Elegí mes y año.";
  if (f.tipo === "anio") return leerEspec(f.anio) ?? "Elegí un año.";
  if (!f.desde || !f.hasta) return "Completá las dos fechas.";
  if (f.desde > f.hasta) return "La fecha final es anterior a la inicial.";
  return leerEspec(`${f.desde}..${f.hasta}`) ?? "Fechas inválidas.";
}

/** Mismo período un año antes (para "Agregar período"). */
function unAnioAntes(e: EspecPeriodo): EspecPeriodo {
  const menos = (f: string) => {
    const [y, m, d] = f.split("-").map(Number);
    const ultimo = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
    return `${y - 1}-${String(m).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
  };
  if (e.tipo === "mes") return { tipo: "mes", mes: `${Number(e.mes.slice(0, 4)) - 1}${e.mes.slice(4)}` };
  if (e.tipo === "anio") return { tipo: "anio", anio: e.anio - 1 };
  return { tipo: "rango", desde: menos(e.desde), hasta: menos(e.hasta) };
}

function EditorPeriodos({
  inicial,
  hoy,
  minuto,
  cobertura,
  datosDesde,
  onAplicar,
  onCancelar,
}: {
  inicial: ParametrosComparador;
  hoy: string;
  minuto: number;
  cobertura: CoberturaFuentes | null;
  datosDesde: string | null;
  onAplicar: (c: ParametrosComparador) => void;
  onCancelar: () => void;
}) {
  const [filas, setFilas] = useState<FilaBorrador[]>(() => inicial.periodos.map((p) => filaDesdeEspec(p.id, p.espec)));
  const [referencia, setReferencia] = useState<IdPeriodo>(inicial.referencia);
  const [avance, setAvance] = useState(inicial.avance);
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titulo.current?.focus();
  }, []);

  const anioHoy = Number(hoy.slice(0, 4));
  const anios = [...new Set([...Array.from({ length: anioHoy - 2025 + 1 }, (_, i) => 2025 + i), ...filas.map((f) => Number(f.anio)), ...filas.map((f) => Number(f.anioMes))])]
    .filter((y) => Number.isFinite(y) && y >= 2000)
    .sort((a, b) => b - a);

  const especs = filas.map(especDeFila);
  const validas = especs.every((e) => typeof e !== "string");
  const borrador: ParametrosComparador | null = validas
    ? { periodos: filas.map((f, i) => ({ id: f.id, espec: especs[i] as EspecPeriodo })), referencia: filas.some((f) => f.id === referencia) ? referencia : filas[0].id, avance, modo: inicial.modo }
    : null;
  const resuelto = borrador ? rangosComparador(borrador, hoy, minuto) : null;
  const errorDe = (id: IdPeriodo, i: number) => (typeof especs[i] === "string" ? (especs[i] as string) : resuelto?.errores.find((e) => e.id === id)?.mensaje ?? null);
  const aplicable = Boolean(borrador && resuelto && !resuelto.errores.length);
  const sinCambios = borrador != null && escribirComparador(borrador).toString() === escribirComparador(inicial).toString();

  const cambiar = (id: IdPeriodo, cambio: Partial<FilaBorrador>) => setFilas((fs) => fs.map((f) => (f.id === id ? { ...f, ...cambio } : f)));
  const libre = IDS_PERIODO.find((id) => !filas.some((f) => f.id === id));

  const control = cx("min-h-11 rounded-xl border border-white/10 bg-black/40 px-3 text-sm text-white", FOCO);

  return (
    <section aria-labelledby="editor-periodos-titulo" className="rounded-2xl border border-white/15 bg-[#0e0e0e] p-4 sm:p-5">
      <h3 id="editor-periodos-titulo" ref={titulo} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold text-white outline-none">
        <Pencil className="h-4 w-4 text-white/60" aria-hidden /> Períodos a comparar
      </h3>
      <p className="mt-0.5 text-sm text-white/55">Hasta tres períodos: un mes, un año completo o un rango de fechas. Pueden superponerse y tener distinta cantidad de días; cada uno se calcula por separado.</p>

      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (aplicable && borrador) onAplicar(borrador);
        }}
      >
        <fieldset className="space-y-3">
          <legend className="sr-only">Períodos</legend>
          {filas.map((f, i) => {
            const err = errorDe(f.id, i);
            const r = resuelto && !resuelto.errores.length ? resuelto.periodos.find((p) => p.id === f.id) : null;
            const dias = r && cobertura ? diasDePeriodo(r, cobertura) : null;
            return (
              <div key={f.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-3" style={{ borderLeftColor: COLOR_PERIODO[f.id], borderLeftWidth: 3 }}>
                <div className="flex flex-wrap items-end gap-3">
                  <p className="flex min-h-11 items-center gap-2 text-sm font-semibold text-white">
                    <MarcaPeriodo id={f.id} /> Período {LETRA[f.id]}
                  </p>
                  <Segmentado
                    etiqueta={`Tipo del período ${LETRA[f.id]}`}
                    opciones={[
                      { valor: "mes", texto: "Mes" },
                      { valor: "anio", texto: "Año" },
                      { valor: "rango", texto: "Rango" },
                    ]}
                    valor={f.tipo}
                    onChange={(t) => cambiar(f.id, { tipo: t })}
                    chico
                  />
                  {f.tipo === "mes" ? (
                    <>
                      <label className="text-xs text-white/60">
                        Mes
                        <select value={f.mes} onChange={(e) => cambiar(f.id, { mes: e.target.value })} className={cx("mt-1 block", control)}>
                          {NOMBRES_MESES.map((n, k) => (
                            <option key={n} value={String(k + 1).padStart(2, "0")}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-xs text-white/60">
                        Año
                        <select value={f.anioMes} onChange={(e) => cambiar(f.id, { anioMes: e.target.value })} className={cx("mt-1 block", control)}>
                          {anios.map((y) => (
                            <option key={y} value={String(y)}>
                              {y}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  ) : f.tipo === "anio" ? (
                    <label className="text-xs text-white/60">
                      Año
                      <select value={f.anio} onChange={(e) => cambiar(f.id, { anio: e.target.value })} className={cx("mt-1 block", control)}>
                        {anios.map((y) => (
                          <option key={y} value={String(y)}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <>
                      <label className="text-xs text-white/60">
                        Desde
                        <input type="date" value={f.desde} max={hoy} onChange={(e) => cambiar(f.id, { desde: e.target.value })} className={cx("mt-1 block", control)} />
                      </label>
                      <label className="text-xs text-white/60">
                        Hasta
                        <input type="date" value={f.hasta} min={f.desde || undefined} onChange={(e) => cambiar(f.id, { hasta: e.target.value })} className={cx("mt-1 block", control)} />
                      </label>
                    </>
                  )}
                  <label className="flex min-h-11 items-center gap-2 text-xs font-semibold text-white/75">
                    <input type="radio" name="referencia" checked={referencia === f.id} onChange={() => setReferencia(f.id)} aria-label={`Período ${LETRA[f.id]} como referencia`} className="h-4 w-4 accent-red-600" />
                    Referencia
                  </label>
                  {filas.length > 2 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setFilas((fs) => fs.filter((x) => x.id !== f.id));
                        if (referencia === f.id) setReferencia(filas.find((x) => x.id !== f.id)!.id);
                      }}
                      aria-label={`Quitar el período ${LETRA[f.id]}`}
                      className={cx("ml-auto inline-flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 text-white/60 hover:text-white", FOCO)}
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
                <p className={cx("mt-2 text-xs tabular-nums", err ? "text-red-300" : "text-white/55")} role={err ? "alert" : undefined}>
                  {err ??
                    (r ? (
                      <>
                        {fechaCorta(r.elegido.desde)} – {fechaCorta(r.elegido.hasta)} · {entero(diasEntre(r.elegido.desde, r.elegido.hasta))} días
                        {r.recortado ? ` · se compara hasta el ${fechaCorta(r.efectivo.hasta)}${r.rango.corteMinuto != null ? ` a las ${minutoTexto(r.rango.corteMinuto)}` : ""}` : ""}
                        {r.rango.incompleto ? ` · en curso (${dias ? `${dias.transcurridos} de ${dias.efectivos} días transcurridos` : "incluye hoy"})` : ""}
                        {dias && dias.conDatos === 0 ? ` · sin datos disponibles${datosDesde && r.rango.hasta < datosDesde ? ` (el registro empieza el ${fechaCorta(datosDesde)})` : ""}` : dias && dias.sinDatos > 0 ? ` · ${dias.conDatos} de ${dias.transcurridos} días con datos` : ""}
                      </>
                    ) : (
                      "—"
                    ))}
                </p>
              </div>
            );
          })}
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          {libre ? (
            <button
              type="button"
              onClick={() => {
                const base = especs.filter((e): e is EspecPeriodo => typeof e !== "string").at(-1) ?? { tipo: "mes", mes: hoy.slice(0, 7) };
                setFilas((fs) => [...fs, filaDesdeEspec(libre, unAnioAntes(base))].sort((a, b) => a.id.localeCompare(b.id)));
              }}
              className={cx("inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 px-3 text-sm font-semibold text-white/80 hover:text-white", FOCO)}
            >
              <Plus className="h-4 w-4" aria-hidden /> Agregar período
            </button>
          ) : null}
          <label className="flex min-h-11 items-start gap-2 text-sm text-white/80 sm:items-center">
            <input type="checkbox" checked={avance} onChange={(e) => setAvance(e.target.checked)} className="mt-1 h-4 w-4 accent-red-600 sm:mt-0" />
            <span>
              <strong className="font-semibold text-white">Comparar al mismo avance</strong>
              <span className="block text-xs text-white/55">
                Corta todos los períodos en los primeros días del más corto{resuelto?.avance ? ` (${resuelto.avance.dias} días${resuelto.avance.corteMinuto != null ? `; el último hasta las ${minutoTexto(resuelto.avance.corteMinuto)}` : ""})` : ""}. Sin esta opción, cada período usa sus fechas completas.
              </span>
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
          <button type="submit" disabled={!aplicable || sinCambios} className={cx("inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-red-600 px-4 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-40", FOCO)}>
            <CalendarRange className="h-4 w-4" aria-hidden /> Aplicar comparación
          </button>
          <button type="button" onClick={onCancelar} className={cx("min-h-11 rounded-xl px-3 text-sm font-semibold text-white/70 hover:text-white", FOCO)}>
            Cancelar
          </button>
          <span className="text-xs text-white/45">{!aplicable ? "Corregí los períodos marcados para aplicar." : sinCambios ? "Sin cambios respecto de la comparación actual." : "Los cambios se ven al aplicar."}</span>
        </div>
      </form>
    </section>
  );
}

