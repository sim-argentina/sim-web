import Link from "next/link";
import FichaAlquiler from "@/components/ventas-alquileres/FichaAlquiler";

// Ventas y alquileres · Evento nuevo (se crea en curso; los cobros y costos se cargan en su ficha).
export default function NuevoAlquilerPage() {
  return (
    <>
      <Link href="/admin/ventas-alquileres/alquileres" className="mb-3 inline-flex min-h-11 items-center text-sm font-semibold text-white/70 hover:text-white">← Eventos de alquiler</Link>
      <FichaAlquiler id={null} />
    </>
  );
}
