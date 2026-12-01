"use client";

// Piezas de interfaz de Ventas y alquileres, con el lenguaje del panel (las primitivas
// Boton, Aviso, Campo, Chips y Etiqueta vienen de Interacciones, igual que en el CRM).

import { useId, type ReactNode } from "react";
import { Info } from "lucide-react";
import { leerImporte, NOTA_IMPORTES, type Moneda } from "@/lib/ventasAlquileres";
import { cx } from "@/app/admin/(panel)/interacciones/ui";

export const INPUT =
  "w-full min-h-11 rounded-xl border border-white/15 bg-black px-3 py-2 text-base text-white outline-none placeholder:text-white/30 focus:border-red-500 disabled:opacity-60 aria-[invalid=true]:border-red-500";

/** La indicación única de que los importes se toman tal como se cargan. */
export function NotaImportes({ className }: { className?: string }) {
  return (
    <p className={cx("flex items-start gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-white/60", className)}>
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{NOTA_IMPORTES}</span>
    </p>
  );
}

/** Campo de texto con etiqueta, error y ayuda. */
export function CampoTexto({ etiqueta, valor, onCambio, error, ayuda, max, tipo = "text", modo, deshabilitado, placeholder, id: idExterno, obligatorio, desde, hasta }: {
  etiqueta: string; valor: string; onCambio: (v: string) => void; error?: string | null; ayuda?: ReactNode; max?: number; tipo?: string;
  modo?: "text" | "decimal" | "numeric"; deshabilitado?: boolean; placeholder?: string; id?: string; obligatorio?: boolean;
  /** Con tipo="date": límites del calendario (YYYY-MM-DD). La base vuelve a validar. */
  desde?: string; hasta?: string;
}) {
  const propio = useId();
  const id = idExterno ?? propio;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-semibold text-white/80">
        {etiqueta}{obligatorio ? <span className="text-red-400"> *</span> : null}
      </label>
      <input id={id} type={tipo} inputMode={modo} maxLength={max} min={desde} max={hasta} value={valor} onChange={(e) => onCambio(e.target.value)} disabled={deshabilitado}
        placeholder={placeholder} autoComplete="off" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} className={INPUT} />
      {error ? <p id={`${id}-error`} className="text-xs font-semibold text-red-300">{error}</p> : ayuda ? <p className="text-xs text-white/50">{ayuda}</p> : null}
    </div>
  );
}

/** Importe en pesos: acepta "150.000" o "150.000,50". Vacío = sin cargar. */
export function CampoImporte(p: Omit<Parameters<typeof CampoTexto>[0], "modo" | "tipo"> & { permitirVacio?: boolean }) {
  const { permitirVacio = true, ...resto } = p;
  const error = p.error ?? (p.valor.trim() && leerImporte(p.valor) === null ? "Escribí un importe válido, por ejemplo 150.000 o 150.000,50." : null)
    ?? (!permitirVacio && !p.valor.trim() ? "Falta el importe." : null);
  return <CampoTexto {...resto} modo="decimal" max={18} placeholder={p.placeholder ?? "0"} error={error} />;
}

/** Casilla con su texto y una ayuda (por ejemplo «Agregar IVA (+21 %)»). */
export function Casilla({ etiqueta, marcada, onCambio, ayuda, deshabilitada }: {
  etiqueta: string; marcada: boolean; onCambio: (v: boolean) => void; ayuda?: ReactNode; deshabilitada?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-semibold text-white/85">
        <input id={id} type="checkbox" checked={marcada} onChange={(e) => onCambio(e.target.checked)} disabled={deshabilitada}
          className="h-5 w-5 shrink-0 accent-red-600" aria-describedby={ayuda ? `${id}-ayuda` : undefined} />
        {etiqueta}
      </label>
      {ayuda ? <p id={`${id}-ayuda`} className="text-xs text-white/50">{ayuda}</p> : null}
    </div>
  );
}

/** Pesos o dólares. */
export function SelectorMoneda({ valor, onCambio, etiqueta = "Moneda" }: { valor: Moneda; onCambio: (m: Moneda) => void; etiqueta?: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold text-white/80">{etiqueta}</p>
      <div role="radiogroup" aria-label={etiqueta} className="flex gap-2">
        {([["ARS", "Pesos ($)"], ["USD", "Dólares (US$)"]] as const).map(([m, texto]) => (
          <button key={m} type="button" role="radio" aria-checked={valor === m} onClick={() => onCambio(m)}
            className={cx("min-h-11 flex-1 rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-50",
              valor === m ? "border-red-500 bg-red-600 text-white" : "border-white/15 bg-black/40 text-white/80 hover:border-white/40")}>
            {texto}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Fila de cifra: etiqueta a la izquierda, valor a la derecha. */
export function Cifra({ etiqueta, valor, fuerte, tono, ayuda }: { etiqueta: string; valor: ReactNode; fuerte?: boolean; tono?: "rojo" | "verde" | "ambar"; ayuda?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className={cx("text-sm", fuerte ? "font-bold text-white" : "text-white/70")}>
        {etiqueta}
        {ayuda ? <span className="block text-xs font-normal text-white/45">{ayuda}</span> : null}
      </dt>
      <dd className={cx("shrink-0 text-right tabular-nums", fuerte ? "text-lg font-black" : "font-semibold",
        tono === "rojo" && "text-red-300", tono === "verde" && "text-green-300", tono === "ambar" && "text-amber-200", !tono && "text-white")}>
        {valor}
      </dd>
    </div>
  );
}

export function Seccion({ titulo, children, acciones, id }: { titulo: string; children: ReactNode; acciones?: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id} className="rounded-3xl border border-white/10 bg-white/[0.02] p-4 md:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-base font-black uppercase tracking-wide text-white">{titulo}</h2>
        {acciones ? <div className="flex flex-wrap gap-2">{acciones}</div> : null}
      </div>
      {children}
    </section>
  );
}
