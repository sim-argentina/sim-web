-- ============================================================================
-- ¿Se puede volver al despliegue ANTERIOR a IVA y dólares? — SOLO LECTURA.
-- ----------------------------------------------------------------------------
-- La app anterior (sin IVA ni dólares) funciona con db/ventas-alquileres-iva-usd.sql aplicado
-- (completo o a medias) MIENTRAS no haya datos que solo entiende la app nueva. Con alguno, la
-- anterior los mostraría o los guardaría mal: una venta con IVA, como si el acordado fuera el
-- total (y su pendiente, sin el IVA); una opción en dólares, como pesos; un presupuesto reeditado
-- perdería su IVA de venta y sus líneas en dólares pasarían a pesos.
--
-- Cada fila cuenta un tipo de esos datos; la última dice si volver atrás es seguro:
--   "VUELTA ATRÁS SEGURA | t | …" → se puede volver al despliegue anterior;
--   "VUELTA ATRÁS SEGURA | f | …" → NO: recuperar hacia adelante o pausar el módulo
--                                    (docs/ventas-alquileres/iva-usd.md, «Recuperación»).
-- Las cotizaciones guardadas se informan pero no cuentan: la app anterior no las lee.
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -f - < db/ventas-alquileres-iva-usd.vuelta-atras.sql
-- ============================================================================
with
datos(n, tipo, cantidad) as (values
  (1, 'opciones en dólares o con IVA de compra',
    (select count(*) from public.va_opciones where moneda <> 'ARS' or iva_compra)),
  (2, 'líneas de presupuesto en dólares o con IVA de compra',
    (select count(*) from public.va_presupuesto_items where moneda <> 'ARS' or iva_compra)),
  (3, 'presupuestos con IVA de venta, IVA de compra o cotización',
    (select count(*) from public.va_presupuestos where iva_venta or iva_compra_total <> 0 or cotizacion_id is not null)),
  (4, 'ventas con IVA de venta, IVA de compra o cotización',
    (select count(*) from public.va_operaciones where iva_venta or iva_compra_estimado <> 0 or cotizacion_id is not null))),
filas as (
  select n, tipo as control, cantidad = 0 as ok, cantidad::text as detalle from datos
  union all
  select 8, 'cotizaciones guardadas (no cuentan: la app anterior no las lee)', true,
    (select count(*) from public.va_cotizaciones)::text
)
select control, ok, detalle from (
  select n, control, ok, detalle from filas
  union all
  select 99, 'VUELTA ATRÁS SEGURA', bool_and(ok),
    coalesce(string_agg(case when not ok then detalle || ' ' || control end, '; ' order by n), 'ningún dato nuevo') from filas
) r
order by n;
