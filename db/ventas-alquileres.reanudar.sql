-- ============================================================================
-- REANUDAR Ventas y alquileres después de db/ventas-alquileres.pausa.sql — NO toca datos.
-- ----------------------------------------------------------------------------
-- Vuelve a dar al servidor (service_role) exactamente lo que le dan db/ventas-alquileres.sql y
-- db/ventas-alquileres-iva-usd.sql: LEER las tablas va_* y EJECUTAR las 10 RPC del módulo. Nada
-- más (las funciones internas siguen cerradas). Después, db/ventas-alquileres.huella.sql tiene que
-- dar la huella publicada y db/ventas-alquileres.verificacion.sql, 34 de 34. En una transacción:
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -1 -v ON_ERROR_STOP=1 -f - < db/ventas-alquileres.reanudar.sql
-- ============================================================================
grant select on table public.va_categorias, public.va_opciones, public.va_presupuestos, public.va_presupuesto_items,
  public.va_operaciones, public.va_movimientos, public.va_importe_ajustes, public.va_cotizaciones to service_role;

grant execute on function public.va_cotizacion_registrar(jsonb) to service_role;
grant execute on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_estado(uuid, integer, text, uuid) to service_role;
grant execute on function public.va_venta_registrar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_alquiler_crear(uuid, jsonb) to service_role;
grant execute on function public.va_operacion_gestionar(uuid, integer, text, jsonb) to service_role;
grant execute on function public.va_movimiento_registrar(uuid, uuid, jsonb) to service_role;
grant execute on function public.va_movimiento_anular(uuid, text) to service_role;
grant execute on function public.va_movimiento_corregir(uuid, uuid, jsonb) to service_role;
