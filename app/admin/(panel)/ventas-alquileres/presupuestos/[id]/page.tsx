import Link from "next/link";
import EditorPresupuesto from "@/components/ventas-alquileres/EditorPresupuesto";

// Ventas y alquileres · Un presupuesto: edición en borrador y enviado; solo lectura vendido o descartado.
export default async function PresupuestoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <Link href="/admin/ventas-alquileres/presupuestos" className="mb-3 inline-flex min-h-11 items-center text-sm font-semibold text-white/70 hover:text-white">← Presupuestos</Link>
      <EditorPresupuesto key={id} id={id} />
    </>
  );
}
