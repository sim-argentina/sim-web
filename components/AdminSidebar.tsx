"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ListChecks } from "lucide-react";

type Props = {
  role: string;
};

export default function AdminSidebar({ role }: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const links = [
    {
      label: "Calendario",
      href: "/admin/calendario",
      roles: ["admin", "staff"],
    },
    {
      label: "Turnero",
      href: "/admin/turnero",
      roles: ["admin", "staff"],
    },
    {
      // Se carga después de atender; el análisis (/admin/interacciones/analisis)
      // es solo admin y lo protegen middleware.ts y su API.
      label: "Interacciones",
      href: "/admin/interacciones",
      roles: ["admin", "staff"],
    },
    {
      label: "Cronograma",
      href: "/admin/cronograma",
      roles: ["admin", "staff"],
    },
    {
  label: "Promociones",
  href: "/admin/promociones",
  roles: ["admin", "staff"],
},
    {
      // Consentimiento y bajas de promociones por WhatsApp. Staff consulta y carga
      // bajas; altas con evidencia y textos son solo de admin (lo decide la API).
      label: "Marketing",
      href: "/admin/marketing",
      roles: ["admin", "staff"],
    },
    {
  label: "Códigos",
  href: "/admin/codigos",
  roles: ["admin"],
},
    {
  label: "Bloqueos",
  href: "/admin/bloqueos",
  roles: ["admin"],
},
    {
      label: "Campeonatos",
      href: "/admin/campeonatos",
      roles: ["admin", "staff"],
    },
    {
      label: "Colectivo",
      href: "/admin/colectivo",
      roles: ["admin", "staff"],
    },
    {
      label: "Pendientes",
      href: "/admin/pendientes",
      roles: ["admin"],
    },
    {
      label: "Gift Cards",
      href: "/admin/gift-cards",
      roles: ["admin", "staff"],
    },
    {
      // (M7) Staff entra a consultar para atender; gestionar es solo de admin,
      // y eso lo decide la API, no esta lista.
      label: "Mensualidades",
      href: "/admin/mensualidades",
      roles: ["admin", "staff"],
    },
    {
      label: "Finanzas",
      href: "/admin/finanzas",
      roles: ["admin"],
    },
    {
      label: "Métricas",
      href: "/admin",
      roles: ["admin"],
    },
    {
      label: "IA SIM",
      href: "/admin/ia",
      roles: ["admin"],
    },
    {
      // CRM B2B: seguimiento (entrada principal), negocios, jornadas y configuración.
      // Solo admin; los comerciales usan su propia interfaz (/comercial).
      label: "CRM",
      href: "/admin/crm/seguimiento",
      roles: ["admin"],
    },
    {
      // Presupuestos y venta de simuladores, y eventos de alquiler. Solo admin (también lo
      // exigen middleware.ts, el layout del módulo y cada API). Independiente de Finanzas.
      label: "Ventas y alquileres",
      href: "/admin/ventas-alquileres",
      roles: ["admin"],
    },
    {
      // Terminales de SIM Control y verificación de jornadas. Solo admin: desde acá se generan y
      // revocan credenciales de máquina.
      label: "SIM Control",
      href: "/admin/sim-control",
      roles: ["admin"],
    },
  ];

  const visibleLinks = links.filter((link) => link.roles.includes(role));

  return (
    <>
      {/* absolute (no fixed): ocupa el espacio que reserva el pt-20 del panel y se va con la
          página al desplazarla, en vez de quedar encima de títulos y controles. */}
      <button
        onClick={() => setOpen(true)}
        aria-label="Abrir menú"
        className="absolute top-5 left-5 z-50 bg-red-600 hover:bg-red-700 text-white rounded-xl px-4 py-3 font-bold shadow-lg"
      >
        ☰
      </button>

      {open && (
        <div
          onClick={() => setOpen(false)}
          className="fixed inset-0 bg-black/70 z-50"
        />
      )}

      <aside
        className={`fixed top-0 left-0 z-50 flex h-[100dvh] w-[280px] flex-col overflow-hidden bg-black border-r border-zinc-800 text-white transition-transform duration-300 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {/* Cabecera fija: permanece visible al hacer scroll en la navegación */}
        <div className="flex shrink-0 items-start justify-between px-6 pt-6 pb-6">
          <div>
            <p className="text-red-500 tracking-[0.3em] text-xs mb-2">
              PANEL INTERNO
            </p>

            <h2 className="text-2xl font-bold">SIM Argentina</h2>

            <p className="text-zinc-500 text-sm mt-2">Rol: {role}</p>
          </div>

          <button
            onClick={() => setOpen(false)}
            className="text-zinc-400 hover:text-white text-2xl leading-none"
            aria-label="Cerrar menú"
          >
            ×
          </button>
        </div>

        {/* Única parte scrolleable. min-h-0 permite que el área desplazable
            funcione dentro del contenedor flex; padding inferior (+ safe area)
            evita que el último ítem quede pegado/cortado al borde. */}
        <nav className="sidebar-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
          {visibleLinks.map((link) => {
            const active = pathname === link.href;

            return (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setOpen(false)}
                className={`flex shrink-0 items-center gap-2 rounded-xl px-4 py-3 transition-all ${
                  active
                    ? "bg-red-600 text-white"
                    : "bg-zinc-900 hover:bg-zinc-800 text-zinc-300"
                }`}
              >
                {link.href === "/admin/pendientes" && <ListChecks className="h-4 w-4 shrink-0" />}
                {link.label}
              </Link>
            );
          })}
        </nav>
      </aside>
    </>
  );
}