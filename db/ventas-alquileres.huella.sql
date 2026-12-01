-- ============================================================================
-- Huella de Ventas y alquileres — SOLO LECTURA.
-- ----------------------------------------------------------------------------
-- Una consulta SELECT que resume en md5 cada parte del esquema va_* (funciones con su
-- cuerpo sin CR, seguridad, search_path y permisos; columnas; restricciones; índices;
-- triggers; RLS y permisos de las tablas, sin el rol que los otorgó). Sirve para comparar la base local con
-- Producción ANTES de migrar (en Producción todo tiene que dar 0 objetos) y DESPUÉS
-- (cada parte tiene que coincidir con la local recién migrada).
--
--   docker exec -i supabase_db_sim-web-pruebas psql -U postgres -d postgres -X -f - < db/ventas-alquileres.huella.sql
--
-- No lee datos: solo el catálogo de Postgres.
-- ============================================================================
with
funcs as (
  select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as firma,
         md5(replace(p.prosrc, chr(13), '')) as cuerpo, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') as config,
         regexp_replace(coalesce(array_to_string(p.proacl, ','), ''), '/[^,]+', '', 'g') as acl
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'va\_%'),
rels as (
  select c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, regexp_replace(coalesce(array_to_string(c.relacl, ','), ''), '/[^,]+', '', 'g') as acl
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'va\_%'),
partes(n, parte, cantidad, huella) as (
  select 1, 'funciones (cuerpo, security definer, search_path, permisos)', count(*),
    md5(coalesce(string_agg(firma || '|' || cuerpo || '|' || prosecdef || '|' || config || '|' || acl, E'\n' order by firma), ''))
  from funcs
  union all
  select 2, 'columnas (tipo, nulos, default)', count(*),
    md5(coalesce(string_agg(r.relname || '.' || a.attname || '|' || format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|'
      || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), E'\n' order by r.relname, a.attnum), ''))
  from rels r join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = r.oid and d.adnum = a.attnum
  union all
  select 3, 'restricciones (pk, fk, check, unique)', count(*),
    md5(coalesce(string_agg(r.relname || '.' || co.conname || '|' || pg_get_constraintdef(co.oid), E'\n' order by r.relname, co.conname), ''))
  from rels r join pg_constraint co on co.conrelid = r.oid
  union all
  select 4, 'índices', count(*),
    md5(coalesce(string_agg(i.indexname || '|' || i.indexdef, E'\n' order by i.indexname), ''))
  from pg_indexes i where i.schemaname = 'public' and i.tablename like 'va\_%'
  union all
  select 5, 'triggers', count(*),
    md5(coalesce(string_agg(r.relname || '.' || t.tgname || '|' || pg_get_triggerdef(t.oid), E'\n' order by r.relname, t.tgname), ''))
  from rels r join pg_trigger t on t.tgrelid = r.oid and not t.tgisinternal
  union all
  select 6, 'tablas (RLS y permisos)', count(*),
    md5(coalesce(string_agg(relname || '|' || relrowsecurity || '|' || relforcerowsecurity || '|' || acl, E'\n' order by relname), ''))
  from rels
  union all
  select 7, 'policies (tienen que ser 0)', count(*),
    md5(coalesce(string_agg(pol.polname, E'\n' order by pol.polname), ''))
  from pg_policy pol join rels r on r.oid = pol.polrelid
)
select n, parte, cantidad, huella from partes
union all
select 99, 'HUELLA TOTAL', sum(cantidad), md5(string_agg(huella, '|' order by n)) from partes
order by n;
