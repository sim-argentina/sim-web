"use client";

// Gráficos del comparador de períodos: series superpuestas alineadas por día
// transcurrido y barras agrupadas por período. Mismas reglas que graficos.tsx:
// SVG/HTML propio, marcas finas, un solo eje, cada marca con tooltip por mouse,
// toque o teclado. El color sigue al PERÍODO (A, B, C), nunca a su posición, y
// la identidad nunca depende solo del color: cada serie lleva su letra.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { cx, FOCO, propsTooltip, useTooltip } from "./piezas";
import { GRILLA, pasoLindo, TEXTO_EJE } from "./graficos";

const SUPERFICIE = "#0e0e0e";

// ── Series superpuestas (evolución por día transcurrido) ─────────────────────

export type PuntoSuperpuesto = {
  indice: number;
  /** null = sin datos disponibles: no hay punto (nunca un cero inventado). */
  valor: number | null;
  /** Fecha o bloque real, para el tooltip ("dom 5 oct 2025"). */
  etiquetaLarga: string;
  extra?: string;
};

export type SerieSuperpuesta = {
  id: string;
  letra: string;
  nombre: string;
  color: string;
  puntos: PuntoSuperpuesto[];
};

export function GraficoSuperpuesto({
  series,
  posiciones,
  etiquetaIndice,
  etiquetaEje,
  formatear,
  formatearEje,
  nombreMetrica,
  onElegir,
}: {
  /** Solo las series visibles; el color de cada una no cambia al ocultar otras. */
  series: SerieSuperpuesta[];
  /** Cantidad de posiciones del eje (la del período más largo, visible o no). */
  posiciones: number;
  etiquetaIndice: (i: number) => string;
  etiquetaEje: string;
  formatear: (n: number) => string;
  formatearEje: (n: number) => string;
  nombreMetrica: string;
  onElegir?: (i: number, el: HTMLElement) => void;
}) {
  const tip = useTooltip();
  const [foco, setFoco] = useState(0);
  const [activo, setActivo] = useState<number | null>(null);
  const refs = useRef<Array<SVGRectElement | null>>([]);
  // El SVG se dibuja al ancho real del contenedor (escala 1:1): en celular, con
  // tres series, un viewBox fijo achicaría textos y marcas hasta volverlos ilegibles.
  const caja = useRef<HTMLDivElement>(null);
  const [ancho, setAncho] = useState(920);
  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setAncho(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const W = Math.max(ancho, 280);
  const H = W < 640 ? 240 : 280;
  const padL = 56;
  const padR = 30;
  const padT = 16;
  const padB = 44;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = Math.max(posiciones, 1);
  const paso = n > 1 ? innerW / (n - 1) : 0;
  const x = (i: number) => (n > 1 ? padL + i * paso : padL + innerW / 2);

  const { max, ticks } = useMemo(() => {
    const valores = series.flatMap((s) => s.puntos.map((p) => p.valor ?? 0));
    const bruto = Math.max(...valores, 0);
    const p = pasoLindo(bruto / 4 || 1);
    return { max: Math.max(p * 4, p), ticks: [0, 1, 2, 3, 4].map((i) => i * p) };
  }, [series]);
  const y = (v: number) => padT + innerH - (v / max) * innerH;

  const porIndice = useMemo(() => series.map((s) => new Map(s.puntos.map((p) => [p.indice, p]))), [series]);

  // Un tramo de línea une solo días consecutivos con datos: un hueco corta la línea.
  const trazos = series.map((s) => {
    let d = "";
    let previo: number | null = null;
    for (const p of [...s.puntos].sort((a, b) => a.indice - b.indice)) {
      if (p.valor == null) {
        previo = null;
        continue;
      }
      d += `${previo != null && p.indice === previo + 1 ? "L" : "M"}${x(p.indice).toFixed(1)},${y(p.valor).toFixed(1)} `;
      previo = p.indice;
    }
    return d.trim();
  });

  // Etiqueta directa (letra) al final de cada serie, sin superponerse.
  const finales = series
    .map((s, k) => {
      const ultimo = [...s.puntos].filter((p) => p.valor != null).sort((a, b) => b.indice - a.indice)[0];
      return ultimo ? { k, cx: x(ultimo.indice), cy: y(ultimo.valor!) } : null;
    })
    .filter((f): f is { k: number; cx: number; cy: number } => f != null)
    .sort((a, b) => a.cy - b.cy);
  for (let i = 1; i < finales.length; i++) if (finales[i].cy - finales[i - 1].cy < 13) finales[i].cy = finales[i - 1].cy + 13;

  // Rótulos del eje cada ~40 px como mínimo; marcas solo si entran sin pisarse.
  const cadaEtiqueta = Math.max(1, Math.ceil(n / Math.max(4, Math.min(12, Math.floor(innerW / 40)))));
  const conMarcas = n <= 45 && (n <= 1 || paso >= 12);

  const teclas = (e: ReactKeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "Home" ? -i : e.key === "End" ? n - 1 - i : 0;
    if (d) {
      e.preventDefault();
      const j = Math.min(Math.max(i + d, 0), n - 1);
      setFoco(j);
      refs.current[j]?.focus();
    } else if ((e.key === "Enter" || e.key === " ") && onElegir) {
      e.preventDefault();
      onElegir(i, e.currentTarget as unknown as HTMLElement);
    }
  };

  const contenidoTip = (i: number) => (
    <div>
      <p className="mb-1 font-semibold text-white">{etiquetaIndice(i)}</p>
      <ul className="space-y-1">
        {series.map((s, k) => {
          const p = porIndice[k].get(i);
          return (
            <li key={s.id} className="flex items-start gap-2">
              <span aria-hidden className="mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="min-w-0">
                <span className="font-semibold text-white">
                  {s.letra} · {s.nombre}
                </span>
                <span className="block text-white/60">
                  {p ? (
                    <>
                      {p.etiquetaLarga}:{" "}
                      <span className="font-semibold tabular-nums text-white">{p.valor == null ? "sin datos disponibles" : formatear(p.valor)}</span>
                      {p.extra ? ` · ${p.extra}` : ""}
                    </>
                  ) : (
                    "fuera del período (ya terminó)"
                  )}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {onElegir ? <p className="mt-1.5 border-t border-white/10 pt-1.5 text-white/55">Enter o clic: ver las operaciones de cada período</p> : null}
    </div>
  );

  return (
    <div ref={caja} className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="group" aria-label={`${nombreMetrica} por ${etiquetaEje.toLowerCase()}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke={GRILLA} strokeWidth={1} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill={TEXTO_EJE}>
              {formatearEje(t)}
            </text>
          </g>
        ))}
        {Array.from({ length: n }, (_, i) =>
          i === n - 1 || (i % cadaEtiqueta === 0 && n - 1 - i >= Math.ceil(cadaEtiqueta / 2)) ? (
            <text key={i} x={x(i)} y={H - 24} textAnchor="middle" fontSize={11} fill={TEXTO_EJE}>
              {i + 1}
            </text>
          ) : null,
        )}
        <text x={padL + innerW / 2} y={H - 6} textAnchor="middle" fontSize={11} fill={TEXTO_EJE}>
          {etiquetaEje}
        </text>
        {activo != null ? <line x1={x(activo)} x2={x(activo)} y1={padT} y2={padT + innerH} stroke="#5a5a56" strokeWidth={1} /> : null}
        {series.map((s, k) => (
          <g key={s.id}>
            {trazos[k] ? <path d={trazos[k]} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /> : null}
            {s.puntos.map((p) => {
              if (p.valor == null) return null;
              // Un punto sin vecinos con datos no forma línea: siempre lleva marca.
              const conValor = (j: number) => porIndice[k].get(j)?.valor != null;
              const aislado = !conValor(p.indice - 1) && !conValor(p.indice + 1);
              const resaltado = activo === p.indice;
              if (!conMarcas && !aislado && !resaltado) return null;
              return <circle key={p.indice} cx={x(p.indice)} cy={y(p.valor)} r={resaltado ? 5 : 4} fill={s.color} stroke={SUPERFICIE} strokeWidth={2} />;
            })}
          </g>
        ))}
        {finales.map((f) => (
          <text key={series[f.k].id} x={f.cx + 8} y={f.cy + 4} fontSize={12} fontWeight={700} fill="#d4d4d0">
            {series[f.k].letra}
          </text>
        ))}
        {Array.from({ length: n }, (_, i) => (
          <rect
            key={`h-${i}`}
            ref={(el) => {
              refs.current[i] = el;
            }}
            x={n > 1 ? x(i) - paso / 2 : padL}
            y={padT}
            width={n > 1 ? paso : innerW}
            height={innerH}
            fill="transparent"
            tabIndex={i === foco ? 0 : -1}
            role="button"
            aria-label={`${etiquetaIndice(i)}: ${series
              .map((s, k) => {
                const p = porIndice[k].get(i);
                return `${s.letra} ${p ? (p.valor == null ? "sin datos" : formatear(p.valor)) : "fuera del período"}`;
              })
              .join("; ")}`}
            className={cx("outline-none focus-visible:fill-white/[0.06]", onElegir && "cursor-pointer")}
            onKeyDown={(e) => teclas(e, i)}
            onClick={(e) => {
              setFoco(i);
              onElegir?.(i, e.currentTarget as unknown as HTMLElement);
            }}
            onPointerEnter={(e) => {
              setActivo(i);
              tip.mostrar(e.currentTarget, contenidoTip(i));
            }}
            onPointerLeave={() => {
              setActivo(null);
              tip.ocultar();
            }}
            onFocus={(e) => {
              setActivo(i);
              tip.mostrar(e.currentTarget, contenidoTip(i));
            }}
            onBlur={() => {
              setActivo(null);
              tip.ocultar();
            }}
          />
        ))}
      </svg>
    </div>
  );
}

// ── Barras agrupadas: una barra por período dentro de cada categoría ─────────

export type BarraPeriodo = {
  id: string;
  letra: string;
  nombre: string;
  color: string;
  /** null = el período no tiene datos disponibles (no se dibuja barra). */
  valor: number | null;
  texto: string;
  tooltip: () => ReactNode;
};

export type GrupoBarras = { clave: string; etiqueta: string; barras: BarraPeriodo[] };

export function BarrasAgrupadas({
  grupos,
  etiqueta,
  onElegir,
}: {
  grupos: GrupoBarras[];
  etiqueta: string;
  onElegir?: (g: GrupoBarras, b: BarraPeriodo, el: HTMLElement) => void;
}) {
  const tip = useTooltip();
  const max = Math.max(...grupos.flatMap((g) => g.barras.map((b) => b.valor ?? 0)), 0) || 1;
  return (
    <ul className="space-y-3" aria-label={etiqueta}>
      {grupos.map((g) => (
        <li key={g.clave}>
          <p className="px-2 text-sm text-white/80">{g.etiqueta}</p>
          <ul className="mt-1 space-y-0.5" aria-label={g.etiqueta}>
            {g.barras.map((b) => {
              const fila = (
                <>
                  <span aria-hidden className="w-4 shrink-0 text-center text-[11px] font-bold text-white/70">
                    {b.letra}
                  </span>
                  <span className="relative block h-2.5 min-w-0 flex-1 rounded-full bg-white/[0.06]">
                    {b.valor != null && b.valor > 0 ? (
                      <span
                        className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                        style={{ width: `${Math.max((b.valor / max) * 100, 0.8)}%`, background: b.color }}
                      />
                    ) : null}
                  </span>
                  <span className="w-32 shrink-0 text-right text-xs font-semibold tabular-nums text-white sm:w-40">{b.texto}</span>
                </>
              );
              const accesible = `${g.etiqueta}, período ${b.letra} (${b.nombre}): ${b.texto}`;
              return (
                <li key={b.id}>
                  {onElegir && b.valor != null ? (
                    <button
                      type="button"
                      aria-label={accesible}
                      onClick={(e) => onElegir(g, b, e.currentTarget)}
                      className={cx("flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-white/[0.04]", FOCO)}
                      {...propsTooltip(tip, b.tooltip)}
                    >
                      {fila}
                    </button>
                  ) : (
                    <div className="flex min-h-9 items-center gap-2 px-2" tabIndex={0} aria-label={accesible} {...propsTooltip(tip, b.tooltip)}>
                      {fila}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}
