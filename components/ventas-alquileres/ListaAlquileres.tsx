"use client";

// Listado de eventos de alquiler (B2) con su resumen. El período elige los eventos por su FECHA;
// lo cobrado y los costos son todo lo cargado en esos eventos, aunque los movimientos tengan otra
// fecha (no es caja: eso es Finanzas). El resumen suma exactamente las filas listadas.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Aviso, Boton, Cargando, Chips, Etiqueta, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { PRESET_INICIAL, formatoPesos } from "@/lib/ventasAlquileres";
import { fechaDia, pesos } from "@/lib/ventasAlquileresB1";
import {
  ESTADOS_FILTRO, PERIODOS_LISTADO, estadoVisible, rangoElegido, resumenListado, textoEstadoOperacion, tonoEstadoOperacion, vistaEsperado,
  type FiltroEstado, type OperacionFilaDto, type PeriodoElegido,
} from "@/lib/ventasAlquileresOperaciones";
import { pedir } from "./api";
import { ResumenOperaciones } from "./ResumenOperaciones";
import { CampoTexto, INPUT, NotaImportes } from "./ui";

export default function ListaAlquileres() {
  const [estado, setEstado] = useState<FiltroEstado | null>(null);
  const [periodo, setPeriodo] = useState<PeriodoElegido>(PRESET_INICIAL);
  const [hoy] = useState(() => hoyEnSim());
  const [desde, setDesde] = useState(() => `${hoyEnSim().slice(0, 4)}-01-01`);
  const [hasta, setHasta] = useState(() => hoyEnSim());
  const [texto, setTexto] = useState("");
  const [buscado, setBuscado] = useState("");
  const [filas, setFilas] = useState<OperacionFilaDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setBuscado(texto.trim()), 300);
    return () => clearTimeout(t);
  }, [texto]);

  const rango = useMemo(() => rangoElegido(periodo, hoy, desde, hasta), [periodo, hoy, desde, hasta]);
  const url = useMemo(() => {
    if (!rango) return null;
    const u = new URLSearchParams();
    if (estado) u.set("estado", estado);
    if (periodo !== "todo") {
      u.set("desde", rango.desde);
      u.set("hasta", rango.hasta);
    }
    if (buscado) u.set("q", buscado.slice(0, 100));
    return `/api/admin/ventas-alquileres/alquileres?${u.toString()}`;
  }, [estado, periodo, rango, buscado]);

  useEffect(() => {
    if (!url) return;
    let vigente = true;
    void pedir<{ alquileres: OperacionFilaDto[] }>(url).then((r) => {
      if (!vigente) return;
      if (r.ok) {
        setFilas(r.data.alquileres);
        setError(null);
      } else setError(r.error);
    });
    return () => {
      vigente = false;
    };
  }, [url, intento]);

  const resumen = useMemo(() => (filas && rango ? resumenListado(filas, rango) : null), [filas, rango]);
  const anulados = estado === "anulada";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="titulo-pagina" tabIndex={-1} className="text-2xl font-black uppercase tracking-wide md:text-3xl">Eventos de alquiler</h1>
          <p className="mt-1 text-sm text-white/60">Cada evento con lo acordado, lo cobrado, sus costos reales y su resultado.</p>
        </div>
        <Link href="/admin/ventas-alquileres/alquileres/nuevo"
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-red-700">
          Nuevo evento
        </Link>
      </div>

      <section aria-label="Filtros" className="space-y-3 rounded-3xl border border-white/10 bg-white/[0.02] p-4">
        <Chips etiqueta="Período (fecha del evento)" opciones={PERIODOS_LISTADO} valor={periodo} onCambio={(v) => setPeriodo(v ?? "todo")} />
        {periodo === "personalizado" ? (
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <CampoTexto etiqueta="Desde" tipo="date" valor={desde} onCambio={setDesde} />
            <CampoTexto etiqueta="Hasta" tipo="date" valor={hasta} onCambio={setHasta} error={rango ? null : "Elegí un rango válido (desde ≤ hasta, años 2000 a 2100)."} />
          </div>
        ) : null}
        <Chips etiqueta="Estado" opciones={ESTADOS_FILTRO.alquiler} valor={estado} onCambio={setEstado}
          ayuda="Sin elegir: en curso y finalizados. Los anulados se ven solo eligiéndolos y nunca suman." />
        <div className="space-y-1.5">
          <label htmlFor="buscar-evento" className="block text-sm font-semibold text-white/80">Buscar</label>
          <input id="buscar-evento" type="search" value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={100}
            placeholder="Nombre, cliente o lugar" autoComplete="off" className={INPUT} />
        </div>
      </section>

      <NotaImportes />
      <p className="text-xs text-white/55">
        El período elige los eventos por su fecha. Lo cobrado y los costos son todo lo cargado en esos eventos, aunque los movimientos tengan otra fecha: no es la caja del período (eso está en Finanzas).
      </p>

      {error ? <Aviso tipo="error" titulo="No se pudieron cargar los eventos" acciones={<Boton onClick={() => setIntento((x) => x + 1)}>Reintentar</Boton>}>{error}</Aviso> : null}
      {!filas && !error && rango ? <Cargando texto="Cargando eventos…" /> : null}
      {filas && resumen ? (
        <>
          {anulados
            ? <Aviso tipo="info">Eventos anulados: se listan para consulta y no suman en ningún total.</Aviso>
            : <ResumenOperaciones tipo="alquiler" resumen={resumen} />}
          <p className="text-sm text-white/60" aria-live="polite">{filas.length === 1 ? "1 evento" : `${filas.length} eventos`}</p>
          {filas.length === 0 ? <Aviso tipo="info">No hay eventos con estos filtros.</Aviso> : null}
          <ul className="grid gap-3">
            {filas.map((f) => <FilaEvento key={f.id} f={f} />)}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** La línea de lo esperado de una fila: en curso, sin comparar; finalizada con estimación, la diferencia. */
function textoEsperado(c: OperacionFilaDto["cifras"]): string {
  switch (vistaEsperado(c)) {
    case "sin_estimacion":
      return "Sin estimación";
    case "solo_esperado":
      return `Ganancia esperada ${pesos(c.esperado!.ganancia)} · se compara al finalizar`;
    case "comparacion":
      return `Ganancia esperada ${pesos(c.esperado!.ganancia)} · contra lo esperado ${c.esperado!.diferencia > 0 ? "+" : ""}${formatoPesos(c.esperado!.diferencia)}`;
  }
}

function FilaEvento({ f }: { f: OperacionFilaDto }) {
  const c = f.cifras;
  const e = estadoVisible(f);
  const anulado = e === "anulada";
  const dato = (t: string, v: string, clase?: string) => (
    <div><dt className="text-white/50">{t}</dt><dd className={cx("font-semibold tabular-nums", clase)}>{v}</dd></div>
  );
  return (
    <li>
      <Link href={`/admin/ventas-alquileres/alquileres/${f.id}`}
        className={cx("block rounded-3xl border border-white/10 bg-white/[0.02] p-4 transition hover:border-white/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400", anulado && "opacity-70")}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words text-base font-black">{f.nombre}</p>
            <p className="text-sm text-white/60">
              {[fechaDia(f.fecha), f.lugar, f.simuladores === 1 ? "1 simulador" : `${f.simuladores} simuladores`, f.cliente ?? "Sin cliente"].filter(Boolean).join(" · ")}
            </p>
          </div>
          <Etiqueta tono={tonoEstadoOperacion(e)}>{textoEstadoOperacion("alquiler", e)}</Etiqueta>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
          {dato("Acordado", pesos(c.acordado))}
          {dato("Cobrado", pesos(c.cobrado))}
          {dato("Pendiente", pesos(c.pendiente), c.pendiente > 0 && !anulado ? "text-amber-200" : undefined)}
          {dato("Costos reales", pesos(c.costosReales))}
          {dato(c.provisional ? "Resultado provisional" : "Resultado final", pesos(c.resultado), c.resultado < 0 ? "text-red-300" : undefined)}
        </dl>
        <p className="mt-2 text-xs text-white/55">
          {anulado ? `Anulado: ${f.anuladaMotivo}` : textoEsperado(c)}
        </p>
      </Link>
    </li>
  );
}
