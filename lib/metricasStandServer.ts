// Carga de operaciones del Stand para el dashboard de Métricas (SERVIDOR).
// Lee solo el rango pedido y solo las columnas que usan las métricas; la
// definición de cada métrica vive en lib/metricasStandDashboard.ts (puro).
//
// Caché breve por rango (30 s, en memoria del proceso): el resumen pide el
// período actual y el de comparación, y el detalle vuelve a pedir el actual;
// cambiar de filtro o de página no vuelve a leer la base. "Actualizar" la salta.

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { hoyEnSim } from "@/lib/agenda";
import {
  enRango,
  filtrar,
  leerParametros,
  minutoEnSim,
  operacionesDeFilas,
  type FilaExcel,
  type FilaTurnero,
  type OperacionStand,
} from "@/lib/metricasStandDashboard";
import {
  leerComparador,
  rangosComparador,
  resumirPeriodo,
  type CoberturaFuentes,
  type ErrorPeriodo,
  type RespuestaComparador,
} from "@/lib/metricasStandComparador";

const COLS_TURNERO =
  "id, fecha, hora, hora_subida, hora_estimada_subida, cantidad_personas, cantidad_simuladores, cantidad_minutos, cantidad_turnos, total, metodo_pago, pagos_detalle, estado, modalidad, nombre";
const COLS_EXCEL =
  "id, fecha, archivo_key, archivo_nombre, hora_tomado, hora_subida, hora_bajada, metodo_pago, total, cantidad_simuladores, cantidad_turnos, duracion, escuderia, origen";

const PAGINA = 1000;
const TTL_MS = 30_000;
const MAX_ENTRADAS = 24;

type Consulta = (desde: number, hasta: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>;

async function todas<T>(consulta: Consulta): Promise<T[]> {
  const out: T[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await consulta(desde, desde + PAGINA - 1);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGINA) break;
  }
  return out;
}

async function leer(desde: string, hasta: string): Promise<OperacionStand[]> {
  const [turnero, excel] = await Promise.all([
    todas<FilaTurnero>((a, b) =>
      supabaseAdmin.from("turnos_stand").select(COLS_TURNERO).gte("fecha", desde).lte("fecha", hasta).order("id").range(a, b),
    ),
    // turnos_historicos.fecha es texto ISO: el orden lexicográfico es el cronológico.
    todas<FilaExcel>((a, b) =>
      supabaseAdmin.from("turnos_historicos").select(COLS_EXCEL).gte("fecha", desde).lte("fecha", hasta).order("id").range(a, b),
    ),
  ]);
  return operacionesDeFilas(turnero, excel);
}

const cache = new Map<string, { t: number; p: Promise<OperacionStand[]> }>();

/** Operaciones con fecha entre `desde` y `hasta` (ambas incluidas). */
export function operacionesEntre(desde: string, hasta: string, opciones: { fresco?: boolean } = {}): Promise<OperacionStand[]> {
  const clave = `${desde}|${hasta}`;
  const ahora = Date.now();
  const previa = cache.get(clave);
  if (previa && !opciones.fresco && ahora - previa.t < TTL_MS) return previa.p;
  const p = leer(desde, hasta);
  cache.set(clave, { t: ahora, p });
  p.catch(() => cache.delete(clave));
  if (cache.size > MAX_ENTRADAS) {
    const masVieja = [...cache.entries()].sort((a, b) => a[1].t - b[1].t)[0]?.[0];
    if (masVieja) cache.delete(masVieja);
  }
  return p;
}

let cobertura: { t: number; p: Promise<CoberturaFuentes> } | null = null;

/**
 * Qué días tienen datos disponibles (para distinguir "sin actividad" de "sin
 * datos"): el Turnero desde su primer registro y cada mes con un Excel
 * histórico importado. Consultas mínimas (primer/último registro y una fila por
 * mes); caché de 10 min, que "Actualizar" salta (p. ej. después de importar).
 */
export function coberturaFuentes(opciones: { fresco?: boolean } = {}): Promise<CoberturaFuentes> {
  if (cobertura && !opciones.fresco && Date.now() - cobertura.t < 10 * 60_000) return cobertura.p;
  const p = (async (): Promise<CoberturaFuentes> => {
    const [tur, primero, ultimo] = await Promise.all([
      supabaseAdmin.from("turnos_stand").select("fecha").order("fecha").limit(1),
      supabaseAdmin.from("turnos_historicos").select("fecha").order("fecha").limit(1),
      supabaseAdmin.from("turnos_historicos").select("fecha").order("fecha", { ascending: false }).limit(1),
    ]);
    for (const r of [tur, primero, ultimo]) if (r.error) throw r.error;
    const desde = String(primero.data?.[0]?.fecha ?? "").slice(0, 7);
    const hasta = String(ultimo.data?.[0]?.fecha ?? "").slice(0, 7);
    const meses: string[] = [];
    if (/^\d{4}-\d{2}$/.test(desde) && /^\d{4}-\d{2}$/.test(hasta)) {
      let [y, m] = desde.split("-").map(Number);
      for (let mes = desde; mes <= hasta; mes = `${y}-${String(m).padStart(2, "0")}`) {
        meses.push(mes);
        if (m === 12) {
          y += 1;
          m = 1;
        } else m += 1;
      }
    }
    // Un mes con su Excel importado tiene al menos una fila (la fecha es texto ISO).
    const presentes = await Promise.all(
      meses.map(async (mes) => {
        const { data, error } = await supabaseAdmin.from("turnos_historicos").select("id").gte("fecha", `${mes}-01`).lte("fecha", `${mes}-31`).limit(1);
        if (error) throw error;
        return (data ?? []).length > 0 ? mes : null;
      }),
    );
    const turneroDesde = tur.data?.[0]?.fecha;
    return { turneroDesde: typeof turneroDesde === "string" ? turneroDesde : null, mesesExcel: presentes.filter((m): m is string => m != null) };
  })();
  cobertura = { t: Date.now(), p };
  p.catch(() => (cobertura = null));
  return p;
}

/**
 * Comparación de 2 o 3 períodos con los filtros del tablero. Una lectura
 * independiente por período (hasta hoy como máximo): dos rangos superpuestos se
 * leen y se agregan por separado. Mismas funciones que el tablero de un período.
 */
export async function compararPeriodos(
  sp: URLSearchParams,
  ahora: Date,
): Promise<{ ok: true; datos: RespuestaComparador; tiempos: { lecturaMs: number; calculoMs: number } } | { ok: false; errores: ErrorPeriodo[] | string }> {
  const config = leerComparador(sp);
  if (!config) return { ok: false, errores: "Elegí al menos dos períodos válidos para comparar." };
  const filtros = leerParametros(sp).filtros;
  const hoy = hoyEnSim(ahora);
  const minuto = minutoEnSim(ahora);
  const fresco = sp.get("fresco") === "1";
  const { periodos, avance, errores } = rangosComparador(config, hoy, minuto);
  if (errores.length) return { ok: false, errores };

  const t0 = Date.now();
  const [cob, datosDesde, lecturas] = await Promise.all([
    coberturaFuentes({ fresco }),
    primeraFechaConDatos(),
    Promise.all(periodos.map((p) => operacionesEntre(p.rango.desde, p.rango.hasta, { fresco }))),
  ]);
  const t1 = Date.now();
  const resumenes = periodos.map((p, i) => resumirPeriodo(filtrar(enRango(lecturas[i], p.rango), filtros), p, hoy, cob));
  const t2 = Date.now();
  return {
    ok: true,
    datos: { generado: ahora.toISOString(), hoy, minuto, datosDesde, cobertura: cob, filtros, avance, periodos: resumenes },
    tiempos: { lecturaMs: t1 - t0, calculoMs: t2 - t1 },
  };
}

let primeraFecha: { t: number; p: Promise<string | null> } | null = null;

/** Primera fecha con datos del Stand (Turnero o Excel), para avisar comparaciones sin datos. */
export function primeraFechaConDatos(): Promise<string | null> {
  if (primeraFecha && Date.now() - primeraFecha.t < 10 * 60_000) return primeraFecha.p;
  const p = Promise.all([
    supabaseAdmin.from("turnos_stand").select("fecha").order("fecha").limit(1),
    supabaseAdmin.from("turnos_historicos").select("fecha").order("fecha").limit(1),
  ]).then(([a, b]) => {
    const fechas = [a.data?.[0]?.fecha, b.data?.[0]?.fecha].filter((f): f is string => typeof f === "string").sort();
    return fechas[0] ?? null;
  });
  primeraFecha = { t: Date.now(), p };
  return p;
}
