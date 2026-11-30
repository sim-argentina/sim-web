import Link from "next/link";
import FichaAlquiler from "@/components/ventas-alquileres/FichaAlquiler";

// Ventas y alquileres · Ficha de un evento: datos, cifras, cobros y costos, ajustes y estado.
export default async function AlquilerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <Link href="/admin/ventas-alquileres/alquileres" className="mb-3 inline-flex min-h-11 items-center text-sm font-semibold text-white/70 hover:text-white">← Eventos de alquiler</Link>
      <FichaAlquiler key={id} id={id} />
    </>
  );
}
