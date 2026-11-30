import { redirect } from "next/navigation";

// Entrada del módulo: lleva al listado de ventas (B3).
export default function VentasAlquileresPage() {
  redirect("/admin/ventas-alquileres/ventas");
}
