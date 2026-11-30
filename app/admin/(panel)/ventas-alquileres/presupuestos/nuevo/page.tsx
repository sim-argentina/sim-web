import Link from "next/link";
import EditorPresupuesto from "@/components/ventas-alquileres/EditorPresupuesto";

// Ventas y alquileres · Presupuesto nuevo (se crea como borrador al guardar por primera vez).
export default function NuevoPresupuestoPage() {
  return (
    <>
      <Link href="/admin/ventas-alquileres/presupuestos" className="mb-3 inline-flex min-h-11 items-center text-sm font-semibold text-white/70 hover:text-white">← Presupuestos</Link>
      <EditorPresupuesto id={null} />
    </>
  );
}
