-- ============================================================================
-- Verificación de Ventas y alquileres · B0 — SOLO LECTURA.
-- ----------------------------------------------------------------------------
-- Una sola consulta SELECT: no escribe nada (va_calcular es immutable), así que se
-- puede correr también en Producción después de migrar, como poscontrol.
-- Cada fila es un control (ok = true/false); la última es el resumen:
--   "RESULTADO VA-B0 | t | 25 de 25" (T25, las correcciones, llegó con B2).
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -f - < db/ventas-alquileres.verificacion.sql
--
-- Lo que escribe (flujos, reglas, concurrencia, contrato con TypeScript, la API
-- real de PostgREST con cada rol) está en lib/ventasAlquileres.integration.ts y
-- corre solo contra la base local.
-- ============================================================================
with
tablas(nombre) as (values
  ('va_categorias'), ('va_opciones'), ('va_presupuestos'), ('va_presupuesto_items'),
  ('va_operaciones'), ('va_movimientos'), ('va_importe_ajustes')),
rpc(firma) as (values
  ('va_catalogo_gestionar(text, uuid, integer, jsonb)'),
  ('va_presupuesto_guardar(uuid, uuid, integer, jsonb)'),
  ('va_presupuesto_estado(uuid, integer, text, uuid)'),
  ('va_venta_registrar(uuid, uuid, integer, jsonb)'),
  ('va_alquiler_crear(uuid, jsonb)'),
  ('va_operacion_gestionar(uuid, integer, text, jsonb)'),
  ('va_movimiento_registrar(uuid, uuid, jsonb)'),
  ('va_movimiento_anular(uuid, text)'),
  ('va_movimiento_corregir(uuid, uuid, jsonb)')),
funcs as (
  select p.oid, p.proname, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as firma, p.prosecdef, p.proconfig,
         coalesce(p.proacl, acldefault('f', p.proowner)) as acl, p.prosrc
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname like 'va\_%'),
rels as (
  select c.oid, c.relname, c.relrowsecurity, coalesce(c.relacl, acldefault('r', c.relowner)) as acl
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'va\_%'),
-- Cálculo con los ejemplos aprobados (docs/ventas-alquileres/diseno.md §6).
ej as (
  select
    public.va_calcular('{"items":[{"cantidad":1,"costo_unitario":"850000"}],"traslado_costo":"0","instalacion_costo":"0","margen_objetivo":"15"}') as e1,
    public.va_calcular('{"items":[{"cantidad":1,"costo_unitario":"400000"},{"cantidad":1,"costo_unitario":"180000"},{"cantidad":1,"costo_unitario":"950000"},{"cantidad":1,"costo_unitario":"300000"},{"cantidad":1,"costo_unitario":"570000"},{"cantidad":1,"costo_unitario":"50000"}],"traslado_costo":"60000","instalacion_costo":"40000","margen_objetivo":"15"}') as incluido,
    public.va_calcular('{"items":[{"cantidad":1,"costo_unitario":"2450000"}],"traslado_costo":"60000","traslado_cobro":"80000","instalacion_costo":"40000","instalacion_cobro":"70000","margen_objetivo":"15"}') as fijos,
    public.va_calcular('{"items":[{"cantidad":1,"costo_unitario":"2450000"}],"traslado_costo":"60000","traslado_cobro":"80000","instalacion_costo":"40000","instalacion_cobro":"70000","margen_objetivo":"15","precio_final":"2900000"}') as negociado,
    public.va_calcular('{"items":[{"cantidad":1,"costo_unitario":"1234567"}],"traslado_costo":"0","instalacion_costo":"0","margen_objetivo":"15"}') as redondeo,
    public.va_calcular('{"items":[{"cantidad":3,"costo_unitario":"0.01"}],"traslado_costo":"0","instalacion_costo":"0","margen_objetivo":"33.33"}') as centavos,
    public.va_calcular('{"items":[{"cantidad":999,"costo_unitario":"10010010"}],"traslado_costo":"9","instalacion_costo":"0","margen_objetivo":"0"}') as tope,
    public.va_calcular('{"items":[],"traslado_costo":"0","instalacion_costo":"0","margen_objetivo":"90"}') as vacio),
-- Foto de cada presupuesto guardado contra lo que da hoy la misma función con sus ítems.
fotos as (
  select p.id, p.costo_total, p.precio_objetivo, p.precio_total, public.va_calcular(jsonb_build_object(
      'items', coalesce((select jsonb_agg(jsonb_build_object('cantidad', i.cantidad, 'costo_unitario', i.costo_unitario) order by i.orden)
        from public.va_presupuesto_items i where i.presupuesto_id = p.id), '[]'::jsonb),
      'traslado_costo', p.traslado_costo, 'traslado_cobro', p.traslado_cobro, 'instalacion_costo', p.instalacion_costo,
      'instalacion_cobro', p.instalacion_cobro, 'margen_objetivo', p.margen_objetivo, 'precio_final', p.precio_final)) as calc
  from public.va_presupuestos p),
cifras as (
  select o.*, coalesce(sum(m.importe) filter (where m.tipo = 'ingreso' and m.anulado_en is null), 0) as cobrado,
         coalesce(sum(m.importe) filter (where m.tipo = 'costo' and m.anulado_en is null), 0) as costos
  from public.va_operaciones o left join public.va_movimientos m on m.operacion_id = o.id
  group by o.id),
controles(n, control, ok, detalle) as (
  -- ── Estructura ──
  select 1, 'T1 siete tablas va_*, todas con RLS',
    (select count(*) from rels r join tablas t on t.nombre = r.relname where r.relrowsecurity) = 7
      and (select count(*) from rels) = 7,
    (select count(*) from rels where relrowsecurity) || ' con RLS de ' || (select count(*) from rels)
  union all
  select 2, 'T2 sin policies (deny by default)',
    not exists (select 1 from pg_policy pol join rels r on r.oid = pol.polrelid),
    (select count(*) from pg_policy pol join rels r on r.oid = pol.polrelid) || ' policies'
  union all
  select 3, 'T3 ocho triggers de integridad',
    (select count(*) from pg_trigger tg join rels r on r.oid = tg.tgrelid where not tg.tgisinternal) = 8,
    (select count(*) from pg_trigger tg join rels r on r.oid = tg.tgrelid where not tg.tgisinternal) || ' triggers'
  -- ── Permisos de tablas ──
  union all
  select 4, 'T4 anon y authenticated no leen ni escriben ninguna tabla',
    not exists (select 1 from rels r cross join (values ('anon'), ('authenticated')) g(rol)
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
      where has_table_privilege(g.rol, r.oid, p.priv)),
    'has_table_privilege por rol y privilegio'
  union all
  select 5, 'T5 PUBLIC sin privilegios sobre las tablas',
    not exists (select 1 from rels r cross join lateral aclexplode(r.acl) a where a.grantee = 0),
    'aclexplode(relacl), grantee PUBLIC'
  union all
  select 6, 'T6 service_role solo SELECT sobre las tablas',
    (select bool_and(has_table_privilege('service_role', r.oid, 'SELECT')) from rels r)
      and not exists (select 1 from rels r cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
        where has_table_privilege('service_role', r.oid, p.priv)),
    'escribe solo por RPC'
  -- ── Funciones ──
  union all
  select 7, 'T7 las nueve RPC existen y son SECURITY DEFINER',
    (select count(*) from funcs f join rpc on rpc.firma = f.firma where f.prosecdef) = 9,
    (select count(*) from funcs f join rpc on rpc.firma = f.firma where f.prosecdef) || ' de 9'
  union all
  select 8, 'T8 ninguna otra función va_* es SECURITY DEFINER',
    not exists (select 1 from funcs f where f.prosecdef and f.firma not in (select firma from rpc)),
    (select count(*) from funcs) || ' funciones va_*'
  union all
  select 9, 'T9 todas las funciones va_* con search_path vacío',
    not exists (select 1 from funcs f where f.proconfig is distinct from array['search_path=""']),
    coalesce((select string_agg(f.proname, ', ') from funcs f where f.proconfig is distinct from array['search_path=""']), 'todas')
  union all
  select 10, 'T10 RPC: EXECUTE solo service_role (ni PUBLIC, ni anon, ni authenticated)',
    (select bool_and(has_function_privilege('service_role', f.oid, 'EXECUTE')
        and not has_function_privilege('anon', f.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', f.oid, 'EXECUTE')
        and not exists (select 1 from aclexplode(f.acl) a where a.grantee = 0))
     from funcs f join rpc on rpc.firma = f.firma),
    'has_function_privilege + aclexplode(proacl)'
  union all
  select 11, 'T11 funciones internas: no las ejecuta ningún rol de la API',
    (select bool_and(not has_function_privilege('service_role', f.oid, 'EXECUTE')
        and not has_function_privilege('anon', f.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', f.oid, 'EXECUTE')
        and not exists (select 1 from aclexplode(f.acl) a where a.grantee = 0))
     from funcs f where f.firma not in (select firma from rpc)),
    (select count(*) from funcs f where f.firma not in (select firma from rpc)) || ' internas'
  -- ── Independencia (Finanzas y demás módulos) ──
  union all
  select 12, 'T12 ninguna clave foránea cruza entre va_* y otro módulo',
    not exists (select 1 from pg_constraint c join pg_class a on a.oid = c.conrelid join pg_class b on b.oid = c.confrelid
      where c.contype = 'f' and (a.relname like 'va\_%') <> (b.relname like 'va\_%')),
    'pg_constraint contype f'
  union all
  select 13, 'T13 las funciones va_* solo nombran objetos va_*',
    not exists (select 1 from funcs f cross join lateral regexp_matches(f.prosrc, 'public\.([a-z0-9_]+)', 'g') r(m)
      where r.m[1] not like 'va\_%'),
    coalesce((select string_agg(distinct r.m[1], ', ') from funcs f cross join lateral regexp_matches(f.prosrc, 'public\.([a-z0-9_]+)', 'g') r(m)
      where r.m[1] not like 'va\_%'), 'ninguna referencia ajena')
  union all
  select 14, 'T14 ninguna función, vista ni trigger de otro módulo usa va_*',
    not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname not like 'va\_%'
        and p.prosrc ~ '\mva_(categorias|opciones|presupuestos|presupuesto_items|operaciones|movimientos|importe_ajustes|calcular)\M')
      and not exists (select 1 from pg_views v where v.schemaname = 'public' and v.definition ~ '\mva_[a-z_]+')
      and not exists (select 1 from pg_trigger tg join pg_class c on c.oid = tg.tgrelid
        where not tg.tgisinternal and c.relname not like 'va\_%' and tg.tgfoid in (select oid from funcs)),
    'pg_proc, pg_views, pg_trigger'
  -- ── Cálculo: ejemplos aprobados (pesos) ──
  union all
  select 15, 'T15 ejemplo base: costo 850.000 al 15 % → 1.000.000',
    (select (e1 ->> 'precio_objetivo')::numeric = 1000000 and (e1 ->> 'precio_total')::numeric = 1000000 from ej),
    (select e1::text from ej)
  union all
  select 16, 'T16 servicios incluidos: costos 2.550.000 → 3.000.000',
    (select (incluido ->> 'costo_lineas')::numeric = 2450000 and (incluido ->> 'costo_total')::numeric = 2550000
       and (incluido ->> 'precio_total')::numeric = 3000000 and (incluido ->> 'precio_equipos')::numeric = 3000000 from ej),
    (select incluido::text from ej)
  union all
  select 17, 'T17 servicios fijos dentro del total: equipos 2.850.000 + 80.000 + 70.000',
    (select (fijos ->> 'precio_total')::numeric = 3000000 and (fijos ->> 'cobro_servicios_fijos')::numeric = 150000
       and (fijos ->> 'precio_equipos')::numeric = 2850000 from ej),
    (select fijos::text from ej)
  union all
  select 18, 'T18 precio final 2.900.000: equipos 2.750.000, precio objetivo intacto',
    (select (negociado ->> 'precio_total')::numeric = 2900000 and (negociado ->> 'precio_objetivo')::numeric = 3000000
       and (negociado ->> 'precio_equipos')::numeric = 2750000 from ej),
    (select negociado::text from ej)
  union all
  select 19, 'T19 redondeo hacia arriba al peso: 1.234.567 → 1.452.432',
    (select (redondeo ->> 'precio_objetivo')::numeric = 1452432 from ej),
    (select redondeo::text from ej)
  union all
  select 20, 'T20 centavos y márgenes con decimales: 0,03 al 33,33 % → 1 peso',
    (select (centavos ->> 'costo_total')::numeric = 0.03 and (centavos ->> 'precio_objetivo')::numeric = 1 from ej),
    (select centavos::text from ej)
  union all
  select 21, 'T21 tope del rango: 999 × 10.010.010 + 9 = 9.999.999.999 al 0 %',
    (select (tope ->> 'costo_total')::numeric = 9999999999 and (tope ->> 'precio_objetivo')::numeric = 9999999999 from ej),
    (select tope::text from ej)
  union all
  select 22, 'T22 sin ítems ni costos: precio objetivo 0',
    (select (vacio ->> 'precio_objetivo')::numeric = 0 and (vacio ->> 'precio_total')::numeric = 0 from ej),
    (select vacio::text from ej)
  -- ── Integridad de lo guardado (en Producción: los datos reales) ──
  union all
  select 23, 'T23 cada presupuesto conserva la foto que da su cálculo',
    not exists (select 1 from fotos where costo_total <> (calc ->> 'costo_total')::numeric
      or precio_objetivo <> (calc ->> 'precio_objetivo')::numeric or precio_total <> (calc ->> 'precio_total')::numeric),
    (select count(*) from fotos) || ' presupuestos'
  union all
  select 24, 'T24 operaciones: cobrado ≤ acordado, vendido ⇔ venta vigente y copias del presupuesto vendido',
    not exists (select 1 from cifras where cobrado > importe_acordado or costos > 9999999999.99)
      and not exists (select 1 from public.va_presupuestos p where (p.estado = 'vendido')
        <> exists (select 1 from public.va_operaciones o where o.presupuesto_id = p.id and o.anulada_en is null))
      and not exists (select 1 from public.va_operaciones o join public.va_presupuestos p on p.id = o.presupuesto_id
        where o.anulada_en is null and (o.costo_estimado <> p.costo_total or o.precio_objetivo <> p.precio_objetivo
          or o.precio_final is distinct from p.precio_final or o.margen_objetivo <> p.margen_objetivo)),
    (select count(*) from cifras) || ' operaciones'
  union all
  select 25, 'T25 cada corrección reemplaza un movimiento anulado de la misma operación y tipo',
    not exists (select 1 from public.va_movimientos n left join public.va_movimientos o on o.id = n.reemplaza_id
      where n.reemplaza_id is not null
        and (o.id is null or o.anulado_en is null or o.operacion_id <> n.operacion_id or o.tipo <> n.tipo)),
    (select count(*) from public.va_movimientos where reemplaza_id is not null) || ' correcciones'
)
select control, ok, detalle from (
  select n, control, ok, detalle from controles
  union all
  select 99, 'RESULTADO VA-B0', bool_and(ok), count(*) filter (where ok) || ' de ' || count(*) from controles
) r
order by n;
