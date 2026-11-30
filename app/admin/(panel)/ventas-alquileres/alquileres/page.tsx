import ListaOperaciones from "@/components/ventas-alquileres/ListaOperaciones";

// Ventas y alquileres · Eventos de alquiler: listado con filtros por período (fecha del evento),
// estado y texto, y el resumen de lo listado. Solo admin (lo valida el layout del módulo y la API).
export default function AlquileresPage() {
  return <ListaOperaciones tipo="alquiler" />;
}
