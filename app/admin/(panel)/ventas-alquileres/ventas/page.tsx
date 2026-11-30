import ListaOperaciones from "@/components/ventas-alquileres/ListaOperaciones";

// Ventas y alquileres · Ventas de simuladores: listado con filtros por período (fecha de venta),
// estado y texto, y el resumen de lo listado. Las ventas se registran desde su presupuesto.
// Solo admin (lo valida el layout del módulo y la API).
export default function VentasPage() {
  return <ListaOperaciones tipo="venta" />;
}
