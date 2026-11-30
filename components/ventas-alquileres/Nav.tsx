"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// Navegación del módulo: Ventas, Presupuestos y Catálogo (venta de simuladores) y Alquileres.
// Todas las secciones están disponibles desde B3; «disponible» queda para las que vengan.
const SECCIONES: ReadonlyArray<{ href: string; texto: string; disponible: boolean; grupo: "venta" | "alquiler" }> = [
  { href: "/admin/ventas-alquileres/ventas", texto: "Ventas", disponible: true, grupo: "venta" },
  { href: "/admin/ventas-alquileres/presupuestos", texto: "Presupuestos", disponible: true, grupo: "venta" },
  { href: "/admin/ventas-alquileres/catalogo", texto: "Catálogo", disponible: true, grupo: "venta" },
  { href: "/admin/ventas-alquileres/alquileres", texto: "Alquileres", disponible: true, grupo: "alquiler" },
];

export default function NavVentasAlquileres() {
  const pathname = usePathname();
  const chip = (s: (typeof SECCIONES)[number]) => {
    if (!s.disponible) {
      return (
        <span key={s.href} aria-disabled="true" title="Próximamente"
          className="inline-flex min-h-11 cursor-not-allowed items-center gap-1.5 rounded-xl border border-dashed border-white/10 px-4 py-2.5 text-sm font-bold text-white/35">
          {s.texto}<span className="text-[11px] font-semibold uppercase tracking-wide">· próximamente</span>
        </span>
      );
    }
    const activa = pathname === s.href || pathname.startsWith(`${s.href}/`);
    return (
      <Link key={s.href} href={s.href} aria-current={activa ? "page" : undefined}
        className={`inline-flex min-h-11 items-center rounded-xl px-4 py-2.5 text-sm font-bold ${activa ? "bg-red-600 text-white" : "border border-white/15 text-white/80 hover:border-white/40"}`}>
        {s.texto}
      </Link>
    );
  };
  return (
    <nav aria-label="Secciones de ventas y alquileres" className="mb-6 mt-2 flex flex-wrap items-center gap-2">
      <span className="sr-only">Venta de simuladores:</span>
      {SECCIONES.filter((s) => s.grupo === "venta").map(chip)}
      <span aria-hidden className="mx-1 hidden h-6 w-px bg-white/15 sm:block" />
      <span className="sr-only">Eventos de alquiler:</span>
      {SECCIONES.filter((s) => s.grupo === "alquiler").map(chip)}
    </nav>
  );
}
