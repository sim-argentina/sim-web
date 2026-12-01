-- ============================================================================
-- PAUSA de Ventas y alquileres — NO toca datos.
-- ----------------------------------------------------------------------------
-- Para detener el módulo sin borrar ni cambiar ningún registro (por ejemplo, si después de
-- publicar IVA y dólares aparece un problema grave y ya hay datos que la app anterior no
-- entiende, ver db/ventas-alquileres-iva-usd.vuelta-atras.sql): el servidor (service_role) deja
-- de LEER las tablas va_* y de EJECUTAR sus RPC. Con cualquier versión de la app, las pantallas y
-- la API del módulo responden con un error en lugar de cifras, y nada se puede guardar. El resto
-- del sitio no usa estas tablas (lo exigen las pruebas de aislamiento de B1–B3).
--
-- Solo cambia permisos: filas, ids, importes, cobros e historial quedan exactamente igual.
-- Se deshace con db/ventas-alquileres.reanudar.sql (vuelve la huella publicada).
-- Requiere db/ventas-alquileres-iva-usd.sql aplicado. En una sola transacción:
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -1 -v ON_ERROR_STOP=1 -f - < db/ventas-alquileres.pausa.sql
-- ============================================================================
revoke select on table public.va_categorias, public.va_opciones, public.va_presupuestos, public.va_presupuesto_items,
  public.va_operaciones, public.va_movimientos, public.va_importe_ajustes, public.va_cotizaciones from service_role;

revoke execute on function public.va_cotizacion_registrar(jsonb) from service_role;
revoke execute on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) from service_role;
revoke execute on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) from service_role;
revoke execute on function public.va_presupuesto_estado(uuid, integer, text, uuid) from service_role;
revoke execute on function public.va_venta_registrar(uuid, uuid, integer, jsonb) from service_role;
revoke execute on function public.va_alquiler_crear(uuid, jsonb) from service_role;
revoke execute on function public.va_operacion_gestionar(uuid, integer, text, jsonb) from service_role;
revoke execute on function public.va_movimiento_registrar(uuid, uuid, jsonb) from service_role;
revoke execute on function public.va_movimiento_anular(uuid, text) from service_role;
revoke execute on function public.va_movimiento_corregir(uuid, uuid, jsonb) from service_role;
