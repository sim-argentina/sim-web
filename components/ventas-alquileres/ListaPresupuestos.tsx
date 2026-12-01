"use client";

// Listado de presupuestos: filtros por estado, período (fecha del presupuesto) y texto
// (referencia o cliente). Es una lista de trabajo: no suma resultados comerciales.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Aviso, Boton, Cargando, Chips, Etiqueta } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { PRESETS_PERIODO, formatoMargen, margenDecimas, rangoPeriodo, type PresetPeriodo } from "@/lib/ventasAlquileres";
import { ESTADOS_PRESUPUESTO, fechaDia, pesos, textoEstado, tonoEstado, type EstadoPresupuesto, type PresupuestoFilaDto } from "@/lib/ventasAlquileresB1";
import { pedir } from "./api";
import { INPUT, NotaImportes } from "./ui";

type Periodo = PresetPeriodo | "todo";
const PERIODOS: ReadonlyArray<{ valor: Periodo; texto: string }> = [{ valor: "todo", texto: "Todo" }, ...PRESETS_PERIODO];

export default function ListaPresupuestos() {
  const [estado, setEstado] = useState<EstadoPresupuesto | null>(null);
  const [periodo, setPeriodo] = useState<Periodo>("todo");
  const [texto, setTexto] = useState("");
  const [buscado, setBuscado] = useState("");
  const [filas, setFilas] = useState<PresupuestoFilaDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setBuscado(texto.trim()), 300);
    return () => clearTimeout(t);
  }, [texto]);

  const url = useMemo(() => {
    const u = new URLSearchParams();
    if (estado) u.set("estado", estado);
    if (periodo !== "todo") {
      const r = rangoPeriodo(periodo, hoyEnSim());
      u.set("desde", r.desde);
      u.set("hasta", r.hasta);
    }
    if (buscado) u.set("q", buscado.slice(0, 100));
    return `/api/admin/ventas-alquileres/presupuestos?${u.toString()}`;
  }, [estado, periodo, buscado]);

  useEffect(() => {
    let vigente = true;
    void pedir<{ presupuestos: PresupuestoFilaDto[] }>(url).then((r) => {
      if (!vigente) return;
      if (r.ok) {
        setFilas(r.data.presupuestos);
        setError(null);
      } else setError(r.error);
    });
    return () => {
      vigente = false;
    };
  }, [url, intento]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="titulo-pagina" tabIndex={-1} className="text-2xl font-black uppercase tracking-wide md:text-3xl">Presupuestos</h1>
          <p className="mt-1 text-sm text-white/60">Venta de simuladores: armá, guardá y seguí cada presupuesto.</p>
        </div>
        <Link href="/admin/ventas-alquileres/presupuestos/nuevo"
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-red-700">
          Nuevo presupuesto
        </Link>
      </div>

      <section aria-label="Filtros" className="space-y-3 rounded-3xl border border-white/10 bg-white/[0.02] p-4">
        <Chips etiqueta="Estado" opciones={ESTADOS_PRESUPUESTO.map((e) => ({ valor: e.valor, texto: e.texto }))} valor={estado} onCambio={setEstado}
          ayuda="Tocá el elegido otra vez para ver todos." />
        <Chips etiqueta="Período (fecha del presupuesto)" opciones={PERIODOS} valor={periodo} onCambio={(v) => setPeriodo(v ?? "todo")} />
        <div className="space-y-1.5">
          <label htmlFor="buscar-presupuesto" className="block text-sm font-semibold text-white/80">Buscar</label>
          <input id="buscar-presupuesto" type="search" value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={100}
            placeholder="Referencia o cliente" autoComplete="off" className={INPUT} />
        </div>
      </section>

      <NotaImportes />

      {error ? <Aviso tipo="error" titulo="No se pudieron cargar los presupuestos" acciones={<Boton onClick={() => setIntento((x) => x + 1)}>Reintentar</Boton>}>{error}</Aviso> : null}
      {!filas && !error ? <Cargando texto="Cargando presupuestos…" /> : null}
      {filas ? (
        <>
          <p className="text-sm text-white/60" aria-live="polite">
            {filas.length === 1 ? "1 presupuesto" : `${filas.length} presupuestos`}
            {filas.length ? ` · ${ESTADOS_PRESUPUESTO.map((e) => [e.texto, filas.filter((f) => f.estado === e.valor).length] as const).filter(([, n]) => n).map(([t, n]) => `${t.toLowerCase()}: ${n}`).join(", ")}` : ""}
          </p>
          {filas.length === 0 ? <Aviso tipo="info">No hay presupuestos con estos filtros.</Aviso> : null}
          <ul className="grid gap-3">
            {filas.map((p) => {
              const margen = margenDecimas(p.precioTotal - p.costoTotal, p.precioTotal);
              return (
                <li key={p.id}>
                  <Link href={`/admin/ventas-alquileres/presupuestos/${p.id}`}
                    className="block rounded-3xl border border-white/10 bg-white/[0.02] p-4 transition hover:border-white/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 break-words text-base font-black">
                          {p.referencia}
                          {p.enDolares ? <Etiqueta tono="ambar">US$</Etiqueta> : null}
                          {p.ivaVenta ? <Etiqueta tono="gris">+ IVA</Etiqueta> : null}
                        </p>
                        <p className="text-sm text-white/60">{p.cliente ?? "Sin cliente"} · {fechaDia(p.fecha)} · {p.lineas === 1 ? "1 línea" : `${p.lineas} líneas`}</p>
                      </div>
                      <Etiqueta tono={tonoEstado(p.estado)}>{textoEstado(p.estado)}</Etiqueta>
                    </div>
                    <dl className={`mt-3 grid gap-2 text-sm ${p.ivaVenta ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`}>
                      <div><dt className="text-white/50">Costos</dt><dd className="font-semibold tabular-nums">{pesos(p.costoTotal)}</dd></div>
                      <div><dt className="text-white/50">{p.precioFinal !== null ? "Precio final" : "Precio objetivo"} (sin IVA)</dt><dd className="font-semibold tabular-nums">{pesos(p.precioTotal)}</dd></div>
                      {p.ivaVenta ? <div><dt className="text-white/50">Total con IVA</dt><dd className="font-semibold tabular-nums">{pesos(p.totalCliente)}</dd></div> : null}
                      <div><dt className="text-white/50">Margen</dt><dd className={`font-semibold tabular-nums ${margen !== null && margen < 0 ? "text-red-300" : ""}`}>{formatoMargen(margen)}</dd></div>
                    </dl>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}
