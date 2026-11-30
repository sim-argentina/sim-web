import Link from "next/link";
import FichaVenta from "@/components/ventas-alquileres/FichaVenta";

// Ventas y alquileres · Ficha de una venta: cifras contra su presupuesto, cobros y costos, datos,
// cambios del importe y estado.
export default async function VentaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <Link href="/admin/ventas-alquileres/ventas" className="mb-3 inline-flex min-h-11 items-center text-sm font-semibold text-white/70 hover:text-white">← Ventas</Link>
      <FichaVenta key={id} id={id} />
    </>
  );
}
