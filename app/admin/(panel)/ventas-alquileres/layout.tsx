import { redirect } from "next/navigation";
import { getCurrentAdminRole } from "@/lib/adminGuards";
import NavVentasAlquileres from "@/components/ventas-alquileres/Nav";

// Ventas y alquileres. Solo admin: el middleware ya redirige al staff (/admin/ventas-alquileres
// está en su lista solo-admin), acá se vuelve a validar en el servidor y cada API usa requireAdmin.
// Sin loading.tsx en este segmento: la guarda tiene que responder antes de mostrar nada.
export default async function VentasAlquileresLayout({ children }: { children: React.ReactNode }) {
  if ((await getCurrentAdminRole()) !== "admin") redirect("/admin/calendario");
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-28 md:px-8">
      <p className="text-xs font-bold tracking-[0.3em] text-red-500">VENTAS Y ALQUILERES</p>
      <NavVentasAlquileres />
      {children}
    </div>
  );
}
