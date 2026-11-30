import { redirect } from "next/navigation";

// Entrada del módulo: lleva a la primera sección disponible. Cuando esté el resumen de ventas
// (B3), esta entrada pasa a /admin/ventas-alquileres/ventas.
export default function VentasAlquileresPage() {
  redirect("/admin/ventas-alquileres/presupuestos");
}
