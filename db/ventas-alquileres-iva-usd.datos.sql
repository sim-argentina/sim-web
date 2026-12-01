-- ============================================================================
-- Huella de los DATOS de Ventas y alquileres para migrar IVA y dólares — SOLO LECTURA.
-- ----------------------------------------------------------------------------
-- Se corre ANTES de aplicar db/ventas-alquileres-iva-usd.sql y DESPUÉS de aplicarla: tiene que dar
-- exactamente lo mismo, fila por fila. Cada tabla se resume con la cantidad de filas y el md5 de
-- TODAS sus columnas de antes (ids, importes, cobros, saldos, versiones, fechas, motivos…); las
-- columnas que agrega la migración se dejan afuera, así la consulta es la misma en los dos
-- momentos. La última fila suma importes legibles (vigentes) para leerla de un vistazo.
-- Después de migrar, además: db/ventas-alquileres-iva-usd.vuelta-atras.sql en «t» (lo nuevo quedó
-- neutro: pesos, sin IVA, sin cotización) y db/ventas-alquileres.verificacion.sql en 34 de 34.
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -f - < db/ventas-alquileres-iva-usd.datos.sql
-- ============================================================================
with
filas(n, tabla, cantidad, huella) as (
  select 1, 'va_categorias', count(*), md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), ''))
  from public.va_categorias x
  union all
  select 2, 'va_opciones', count(*), md5(coalesce(string_agg((to_jsonb(x) - array['moneda', 'importe_base', 'iva_compra'])::text, '|' order by x.id), ''))
  from public.va_opciones x
  union all
  select 3, 'va_presupuestos', count(*), md5(coalesce(string_agg((to_jsonb(x) - array['iva_venta', 'iva_venta_importe', 'total_cliente',
    'iva_compra_total', 'cotizacion_id', 'cotizacion_usd', 'cotizacion_anterior'])::text, '|' order by x.id), ''))
  from public.va_presupuestos x
  union all
  select 4, 'va_presupuesto_items', count(*), md5(coalesce(string_agg((to_jsonb(x) - array['moneda', 'importe_base', 'iva_compra'])::text, '|' order by x.id), ''))
  from public.va_presupuesto_items x
  union all
  select 5, 'va_operaciones', count(*), md5(coalesce(string_agg((to_jsonb(x) - array['iva_venta', 'iva_venta_importe', 'total_cliente',
    'iva_compra_estimado', 'cotizacion_id', 'cotizacion_usd'])::text, '|' order by x.id), ''))
  from public.va_operaciones x
  union all
  select 6, 'va_movimientos', count(*), md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), ''))
  from public.va_movimientos x
  union all
  select 7, 'va_importe_ajustes', count(*), md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by x.id), ''))
  from public.va_importe_ajustes x
)
select n, tabla, cantidad, huella from filas
union all
select 99, 'IMPORTES VIGENTES',
  (select count(*) from public.va_operaciones where anulada_en is null),
  'acordado ' || (select coalesce(sum(importe_acordado), 0) from public.va_operaciones where anulada_en is null)
  || ' · cobrado ' || (select coalesce(sum(m.importe), 0) from public.va_movimientos m join public.va_operaciones o on o.id = m.operacion_id
       where m.tipo = 'ingreso' and m.anulado_en is null and o.anulada_en is null)
  || ' · costos ' || (select coalesce(sum(m.importe), 0) from public.va_movimientos m join public.va_operaciones o on o.id = m.operacion_id
       where m.tipo = 'costo' and m.anulado_en is null and o.anulada_en is null)
  || ' · presupuestos ' || (select coalesce(sum(precio_total), 0) from public.va_presupuestos)
order by n;
