-- ============================================================================
-- Ventas y alquileres · Bloque 0 — Esquema, cálculo y RPC.
-- ----------------------------------------------------------------------------
-- Módulo privado de Administración (solo admin): catálogo con costos, presupuestos
-- de venta de simuladores, ventas y eventos de alquiler con sus ingresos y costos
-- reales, para comparar lo esperado con lo real. Carga manual.
-- Definiciones: docs/ventas-alquileres/diseno.md. Aditivo e idempotente; no
-- depende de ningún otro archivo de db/ (se puede aplicar en una base vacía).
--
-- Qué NO hace: no lee ni escribe Finanzas (fin_*), CRM (crm_*), Colectivo
-- (colectivo_*), Empresas ni ninguna otra tabla del sistema; no entra en la
-- facturación canónica; no calcula ni discrimina impuestos (los importes van tal
-- como se cargan). Ninguna clave foránea sale de va_* ni llega a va_*.
--
-- Piezas:
--   · va_categorias / va_opciones   catálogo editable. Nada se borra: se desactiva.
--   · va_presupuestos / _items      presupuesto con COPIA de sus conceptos y costos.
--                                   costo_total, precio_objetivo y precio_total son
--                                   la foto que calcula va_calcular al guardar.
--   · va_operaciones                venta (desde un presupuesto) o evento de alquiler. La venta
--                                   copia del presupuesto el costo total (costo_estimado) y el
--                                   PRECIO OBJETIVO (precio_objetivo), la referencia para
--                                   comparar contra el presupuesto original. También copia el
--                                   precio final y el margen objetivo (B3): si la venta se anula y
--                                   el presupuesto se vuelve a editar, la venta conserva todo.
--                                   El precio final del presupuesto y el importe acordado, aparte.
--   · va_movimientos                ingresos recibidos y costos reales. No se editan: se anulan con
--                                   motivo, o se corrigen (B2: anular y cargar el reemplazo, con
--                                   reemplaza_id, en una sola transacción).
--   · va_importe_ajustes            cada cambio del importe acordado (la baja, con motivo).
--
-- Reglas que viven acá:
--   · Margen objetivo = ganancia sobre el precio TOTAL de venta, de 0 a 90 con dos
--     decimales. Precio objetivo = costo total / (1 − m/100), hacia arriba al peso entero,
--     en aritmética entera (sin divisiones inexactas). Los cobros fijos de traslado
--     e instalación son parte del total: equipos = total − cobros fijos.
--   · Presupuesto: editable en borrador y enviado; vendido y descartado, congelados.
--     Actualizar el catálogo nunca toca las líneas copiadas.
--   · Operación: lo cobrado nunca supera lo acordado. Finalizar NO exige saldo cero:
--     "finalizada" = terminó y sus costos reales están completos. Finalizada, se
--     siguen registrando y anulando cobros; los costos y los datos se cambian
--     reabriéndola. Bajar el importe acordado exige un motivo (descuento o ajuste real).
--   · Anular una operación exige no tener movimientos vigentes; anular una venta
--     devuelve su presupuesto a enviado (o a borrador si nunca se envió).
--   · Fechas de venta y de movimientos: hasta hoy en Argentina, nunca futuras.
--
-- Permisos: RLS sin policies; service_role solo LEE las tablas; las escrituras van
-- por las 9 RPC SECURITY DEFINER, que ejecuta solo service_role (las APIs del panel,
-- detrás de requireAdmin). Las funciones internas no las ejecuta nadie más que su
-- dueño. Todas con search_path vacío y nombres calificados.
-- Verificación: db/ventas-alquileres.verificacion.sql. Los cuerpos de las funciones
-- no llevan comentarios.
-- ============================================================================

-- ── 1. Tablas ──────────────────────────────────────────────────────────────
create table if not exists public.va_categorias (
  id uuid primary key default gen_random_uuid(),
  nombre text not null check (char_length(nombre) between 1 and 60 and nombre = btrim(nombre)),
  orden integer not null default 0 check (orden between 0 and 9999),
  activa boolean not null default true,
  version integer not null default 1 check (version >= 1),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create unique index if not exists va_categorias_nombre_uq on public.va_categorias (lower(nombre));

create table if not exists public.va_opciones (
  id uuid primary key default gen_random_uuid(),
  categoria_id uuid not null references public.va_categorias (id),
  nombre text not null check (char_length(nombre) between 1 and 120 and nombre = btrim(nombre)),
  costo numeric(12,2) not null check (costo >= 0),
  orden integer not null default 0 check (orden between 0 and 9999),
  activa boolean not null default true,
  costo_actualizado_en timestamptz not null default now(),
  version integer not null default 1 check (version >= 1),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
create unique index if not exists va_opciones_nombre_uq on public.va_opciones (categoria_id, lower(nombre));

create table if not exists public.va_presupuestos (
  id uuid primary key default gen_random_uuid(),
  clave uuid not null unique,
  referencia text not null check (char_length(referencia) between 1 and 120 and referencia = btrim(referencia)),
  cliente text check (cliente is null or (char_length(cliente) between 1 and 120 and cliente = btrim(cliente))),
  fecha date not null,
  estado text not null default 'borrador' check (estado in ('borrador', 'enviado', 'vendido', 'descartado')),
  margen_objetivo numeric(5,2) not null default 15 check (margen_objetivo >= 0 and margen_objetivo <= 90),
  traslado_costo numeric(12,2) not null default 0 check (traslado_costo >= 0),
  traslado_cobro numeric(12,2) check (traslado_cobro is null or traslado_cobro >= 0),
  instalacion_costo numeric(12,2) not null default 0 check (instalacion_costo >= 0),
  instalacion_cobro numeric(12,2) check (instalacion_cobro is null or instalacion_cobro >= 0),
  precio_final numeric(12,2) check (precio_final is null or precio_final > 0),
  notas text check (notas is null or char_length(notas) between 1 and 2000),
  duplicado_de uuid references public.va_presupuestos (id),
  costo_total numeric(12,2) not null default 0 check (costo_total >= 0),
  precio_objetivo numeric(12,2) not null default 0 check (precio_objetivo >= 0),
  precio_total numeric(12,2) not null default 0 check (precio_total >= 0),
  version integer not null default 1 check (version >= 1),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  enviado_en timestamptz,
  descartado_en timestamptz,
  constraint va_presupuestos_total_chk check (precio_total = coalesce(precio_final, precio_objetivo)),
  constraint va_presupuestos_servicios_chk check (coalesce(traslado_cobro, 0) + coalesce(instalacion_cobro, 0) <= precio_total),
  constraint va_presupuestos_descartado_chk check ((estado = 'descartado') = (descartado_en is not null))
);
create index if not exists va_presupuestos_fecha_idx on public.va_presupuestos (fecha);

create table if not exists public.va_presupuesto_items (
  id uuid primary key default gen_random_uuid(),
  presupuesto_id uuid not null references public.va_presupuestos (id),
  orden integer not null check (orden between 1 and 200),
  categoria text check (categoria is null or (char_length(categoria) between 1 and 60 and categoria = btrim(categoria))),
  opcion_id uuid references public.va_opciones (id),
  descripcion text not null check (char_length(descripcion) between 1 and 120 and descripcion = btrim(descripcion)),
  cantidad integer not null check (cantidad between 1 and 999),
  costo_unitario numeric(12,2) not null check (costo_unitario >= 0),
  unique (presupuesto_id, orden)
);

create table if not exists public.va_operaciones (
  id uuid primary key default gen_random_uuid(),
  clave uuid not null unique,
  tipo text not null check (tipo in ('venta', 'alquiler')),
  nombre text not null check (char_length(nombre) between 1 and 120 and nombre = btrim(nombre)),
  cliente text check (cliente is null or (char_length(cliente) between 1 and 120 and cliente = btrim(cliente))),
  fecha date not null,
  importe_acordado numeric(12,2) not null check (importe_acordado > 0),
  costo_estimado numeric(12,2) check (costo_estimado is null or costo_estimado >= 0),
  presupuesto_id uuid references public.va_presupuestos (id),
  precio_objetivo numeric(12,2) check (precio_objetivo is null or precio_objetivo > 0),
  -- B3: copias del presupuesto al vender (el presupuesto vuelve a editarse si se anula la venta).
  precio_final numeric(12,2) check (precio_final is null or precio_final > 0),
  margen_objetivo numeric(5,2) check (margen_objetivo is null or (margen_objetivo >= 0 and margen_objetivo <= 90)),
  lugar text check (lugar is null or (char_length(lugar) between 1 and 160 and lugar = btrim(lugar))),
  simuladores integer check (simuladores is null or simuladores between 1 and 50),
  notas text check (notas is null or char_length(notas) between 1 and 2000),
  estado text not null default 'en_curso' check (estado in ('en_curso', 'finalizada')),
  finalizada_en timestamptz,
  anulada_en timestamptz,
  anulada_motivo text check (anulada_motivo is null or char_length(anulada_motivo) between 1 and 300),
  version integer not null default 1 check (version >= 1),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint va_operaciones_tipo_chk check (
    (tipo = 'venta' and presupuesto_id is not null and costo_estimado is not null and precio_objetivo is not null
      and margen_objetivo is not null and lugar is null and simuladores is null)
    or (tipo = 'alquiler' and presupuesto_id is null and precio_objetivo is null and precio_final is null and margen_objetivo is null
      and simuladores is not null)),
  constraint va_operaciones_finalizada_chk check ((estado = 'finalizada') = (finalizada_en is not null)),
  constraint va_operaciones_anulada_chk check ((anulada_en is null) = (anulada_motivo is null))
);
create unique index if not exists va_operaciones_presupuesto_uq on public.va_operaciones (presupuesto_id) where anulada_en is null;
create index if not exists va_operaciones_fecha_idx on public.va_operaciones (tipo, fecha);

create table if not exists public.va_movimientos (
  id uuid primary key default gen_random_uuid(),
  clave uuid not null unique,
  operacion_id uuid not null references public.va_operaciones (id),
  tipo text not null check (tipo in ('ingreso', 'costo')),
  fecha date not null,
  concepto text not null check (char_length(concepto) between 1 and 120 and concepto = btrim(concepto)),
  importe numeric(12,2) not null check (importe > 0),
  anulado_en timestamptz,
  anulado_motivo text check (anulado_motivo is null or char_length(anulado_motivo) between 1 and 300),
  -- B2: la corrección anula el original y carga este reemplazo en la misma transacción.
  reemplaza_id uuid references public.va_movimientos (id),
  creado_en timestamptz not null default now(),
  constraint va_movimientos_anulado_chk check ((anulado_en is null) = (anulado_motivo is null)),
  constraint va_movimientos_reemplazo_chk check (reemplaza_id is null or reemplaza_id <> id)
);
create index if not exists va_movimientos_operacion_idx on public.va_movimientos (operacion_id);
create unique index if not exists va_movimientos_reemplaza_uq on public.va_movimientos (reemplaza_id) where reemplaza_id is not null;

create table if not exists public.va_importe_ajustes (
  id uuid primary key default gen_random_uuid(),
  operacion_id uuid not null references public.va_operaciones (id),
  importe_anterior numeric(12,2) not null check (importe_anterior > 0),
  importe_nuevo numeric(12,2) not null check (importe_nuevo > 0),
  motivo text check (motivo is null or char_length(motivo) between 1 and 300),
  creado_en timestamptz not null default now(),
  constraint va_importe_ajustes_cambio_chk check (importe_nuevo <> importe_anterior),
  constraint va_importe_ajustes_motivo_chk check (importe_nuevo > importe_anterior or motivo is not null)
);
create index if not exists va_importe_ajustes_operacion_idx on public.va_importe_ajustes (operacion_id);

-- ── 2. Lectura estricta de datos (internas) ────────────────────────────────
create or replace function public.va_hoy()
returns date
language sql
stable
set search_path = ''
as $fn$
  select (now() at time zone 'America/Argentina/Buenos_Aires')::date
$fn$;

create or replace function public.va_claves(p jsonb, p_permitidas text[])
returns void
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  k text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'datos_invalidos:datos' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(p) loop
    if not (k = any (p_permitidas)) then
      raise exception 'datos_invalidos:%', left(k, 40) using errcode = '22023';
    end if;
  end loop;
end
$fn$;

create or replace function public.va_texto(p jsonb, p_clave text, p_max integer)
returns text
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  t text;
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) <> 'string' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  t := btrim(p ->> p_clave);
  if t = '' then
    return null;
  end if;
  if char_length(t) > p_max then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return t;
end
$fn$;

create or replace function public.va_importe(p jsonb, p_clave text, p_minimo numeric, p_maximo numeric)
returns numeric
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  t text;
  v numeric;
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) not in ('number', 'string') then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  t := btrim(p ->> p_clave);
  if t !~ '^\d{1,10}(\.\d{1,2})?$' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  v := t::numeric;
  if v < p_minimo or v > p_maximo then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return round(v, 2);
end
$fn$;

create or replace function public.va_entero(p jsonb, p_clave text, p_minimo integer, p_maximo integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  t text;
  v integer;
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) not in ('number', 'string') then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  t := btrim(p ->> p_clave);
  if t !~ '^\d{1,6}$' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  v := t::integer;
  if v < p_minimo or v > p_maximo then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return v;
end
$fn$;

create or replace function public.va_margen(p jsonb, p_clave text)
returns numeric
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  t text;
  v numeric;
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) not in ('number', 'string') then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  t := btrim(p ->> p_clave);
  if t !~ '^\d{1,2}(\.\d{1,2})?$' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  v := t::numeric;
  if v > 90 then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return round(v, 2);
end
$fn$;

create or replace function public.va_fecha(p jsonb, p_clave text)
returns date
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  t text;
  v date;
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) <> 'string' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  t := p ->> p_clave;
  if t !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  begin
    v := t::date;
  exception when others then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end;
  if extract(year from v) not between 2000 and 2100 then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return v;
end
$fn$;

create or replace function public.va_uuid(p jsonb, p_clave text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $fn$
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) <> 'string'
     or (p ->> p_clave) !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return (p ->> p_clave)::uuid;
end
$fn$;

create or replace function public.va_bool(p jsonb, p_clave text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $fn$
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) <> 'boolean' then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return (p -> p_clave)::boolean;
end
$fn$;

-- ── 3. Cálculo (la misma definición que lib/ventasAlquileres.ts) ───────────
-- Pesos = ⌈costo_centavos × 100 / (10000 − margen_bp)⌉ con división entera exacta.
create or replace function public.va_precio_objetivo(p_costo numeric, p_margen numeric)
returns numeric
language sql
immutable
strict
set search_path = ''
as $fn$
  select round(div(round(p_costo * 100) * 100 + (10000 - round(p_margen * 100)) - 1, 10000 - round(p_margen * 100)), 2)
$fn$;

create or replace function public.va_calcular(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $fn$
declare
  c_max constant numeric := 9999999999.99;
  v_items jsonb;
  it jsonb;
  i integer := 0;
  v_cant integer;
  v_costo numeric;
  v_lineas numeric := 0;
  v_tr_costo numeric;
  v_in_costo numeric;
  v_tr_cobro numeric;
  v_in_cobro numeric;
  v_margen numeric;
  v_final numeric;
  v_costo_total numeric;
  v_objetivo numeric;
  v_total numeric;
  v_fijos numeric;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'datos_invalidos:datos' using errcode = '22023';
  end if;
  v_items := coalesce(p -> 'items', 'null'::jsonb);
  if jsonb_typeof(v_items) = 'null' then
    v_items := '[]'::jsonb;
  end if;
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) > 200 then
    raise exception 'datos_invalidos:items' using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(v_items) loop
    i := i + 1;
    if jsonb_typeof(it) <> 'object' then
      raise exception 'datos_invalidos:items[%]', i using errcode = '22023';
    end if;
    begin
      v_cant := public.va_entero(it, 'cantidad', 1, 999);
    exception when sqlstate '22023' then
      v_cant := null;
    end;
    if v_cant is null then
      raise exception 'datos_invalidos:items[%].cantidad', i using errcode = '22023';
    end if;
    begin
      v_costo := public.va_importe(it, 'costo_unitario', 0, c_max);
    exception when sqlstate '22023' then
      v_costo := null;
    end;
    if v_costo is null then
      raise exception 'datos_invalidos:items[%].costo_unitario', i using errcode = '22023';
    end if;
    v_lineas := v_lineas + v_cant * v_costo;
  end loop;
  v_tr_costo := public.va_importe(p, 'traslado_costo', 0, c_max);
  if v_tr_costo is null then
    raise exception 'datos_invalidos:traslado_costo' using errcode = '22023';
  end if;
  v_in_costo := public.va_importe(p, 'instalacion_costo', 0, c_max);
  if v_in_costo is null then
    raise exception 'datos_invalidos:instalacion_costo' using errcode = '22023';
  end if;
  v_tr_cobro := public.va_importe(p, 'traslado_cobro', 0, c_max);
  v_in_cobro := public.va_importe(p, 'instalacion_cobro', 0, c_max);
  v_margen := public.va_margen(p, 'margen_objetivo');
  if v_margen is null then
    raise exception 'datos_invalidos:margen_objetivo' using errcode = '22023';
  end if;
  v_final := public.va_importe(p, 'precio_final', 0.01, c_max);
  v_costo_total := v_lineas + v_tr_costo + v_in_costo;
  if v_costo_total > c_max then
    raise exception 'fuera_de_rango:costo_total' using errcode = '22003';
  end if;
  v_objetivo := public.va_precio_objetivo(v_costo_total, v_margen);
  if v_objetivo > c_max then
    raise exception 'fuera_de_rango:precio_objetivo' using errcode = '22003';
  end if;
  v_total := coalesce(v_final, v_objetivo);
  v_fijos := coalesce(v_tr_cobro, 0) + coalesce(v_in_cobro, 0);
  if v_fijos > v_total then
    raise exception 'servicios_superan_total' using errcode = '55000';
  end if;
  return jsonb_build_object(
    'costo_lineas', round(v_lineas, 2),
    'costo_servicios', round(v_tr_costo + v_in_costo, 2),
    'costo_total', round(v_costo_total, 2),
    'precio_objetivo', round(v_objetivo, 2),
    'precio_total', round(v_total, 2),
    'cobro_servicios_fijos', round(v_fijos, 2),
    'precio_equipos', round(v_total - v_fijos, 2));
end
$fn$;

create or replace function public.va_operacion_cifras(p_operacion uuid)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select jsonb_build_object(
    'cobrado', round(m.cobrado, 2),
    'costos_reales', round(m.costos, 2),
    'pendiente', round(o.importe_acordado - m.cobrado, 2),
    'resultado', round(o.importe_acordado - m.costos, 2))
  from public.va_operaciones o
  cross join lateral (
    select coalesce(sum(importe) filter (where tipo = 'ingreso'), 0) as cobrado,
           coalesce(sum(importe) filter (where tipo = 'costo'), 0) as costos
    from public.va_movimientos where operacion_id = o.id and anulado_en is null) m
  where o.id = p_operacion
$fn$;

create or replace function public.va_presupuesto_json(p_presupuesto uuid)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select (to_jsonb(p) - 'clave') || jsonb_build_object('items', coalesce(
    (select jsonb_agg(to_jsonb(i) order by i.orden) from public.va_presupuesto_items i where i.presupuesto_id = p.id), '[]'::jsonb))
  from public.va_presupuestos p
  where p.id = p_presupuesto
$fn$;

create or replace function public.va_operacion_json(p_operacion uuid)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select (to_jsonb(o) - 'clave') || jsonb_build_object('cifras', public.va_operacion_cifras(o.id))
  from public.va_operaciones o
  where o.id = p_operacion
$fn$;

-- Movimientos que llegan en una lista (al registrar una venta). Valida todo antes de insertar.
create or replace function public.va_movimientos_alta(p_operacion uuid, p_lista jsonb, p_tipo text, p_etiqueta text)
returns numeric
language plpgsql
volatile
set search_path = ''
as $fn$
declare
  c_max constant numeric := 9999999999.99;
  it jsonb;
  i integer := 0;
  v_fecha date;
  v_concepto text;
  v_importe numeric;
  v_total numeric := 0;
  v_hoy date := public.va_hoy();
begin
  if p_lista is null or jsonb_typeof(p_lista) = 'null' then
    return 0;
  end if;
  if jsonb_typeof(p_lista) <> 'array' or jsonb_array_length(p_lista) > 50 then
    raise exception 'datos_invalidos:%', p_etiqueta using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(p_lista) loop
    i := i + 1;
    begin
      perform public.va_claves(it, array['fecha', 'concepto', 'importe']);
      v_fecha := public.va_fecha(it, 'fecha');
      v_concepto := public.va_texto(it, 'concepto', 120);
      v_importe := public.va_importe(it, 'importe', 0.01, c_max);
    exception when sqlstate '22023' then
      raise exception 'datos_invalidos:%[%].%', p_etiqueta, i, split_part(sqlerrm, ':', 2) using errcode = '22023';
    end;
    if v_fecha is null or v_fecha > v_hoy then
      raise exception 'datos_invalidos:%[%].fecha', p_etiqueta, i using errcode = '22023';
    end if;
    if v_concepto is null then
      raise exception 'datos_invalidos:%[%].concepto', p_etiqueta, i using errcode = '22023';
    end if;
    if v_importe is null then
      raise exception 'datos_invalidos:%[%].importe', p_etiqueta, i using errcode = '22023';
    end if;
    insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe)
    values (gen_random_uuid(), p_operacion, p_tipo, v_fecha, v_concepto, v_importe);
    v_total := v_total + v_importe;
  end loop;
  return v_total;
end
$fn$;

-- ── 4. Integridad (defensa en profundidad: las RPC ya lo validan) ─────────
create or replace function public.va_presupuesto_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.estado in ('vendido', 'descartado') and (new.clave, new.referencia, new.cliente, new.fecha, new.margen_objetivo, new.traslado_costo,
       new.traslado_cobro, new.instalacion_costo, new.instalacion_cobro, new.precio_final, new.notas, new.duplicado_de, new.costo_total,
       new.precio_objetivo, new.precio_total, new.creado_en)
     is distinct from (old.clave, old.referencia, old.cliente, old.fecha, old.margen_objetivo, old.traslado_costo,
       old.traslado_cobro, old.instalacion_costo, old.instalacion_cobro, old.precio_final, old.notas, old.duplicado_de, old.costo_total,
       old.precio_objetivo, old.precio_total, old.creado_en) then
    raise exception 'presupuesto_no_editable' using errcode = '55000';
  end if;
  if new.estado is distinct from old.estado and not (
       (old.estado = 'borrador' and new.estado in ('enviado', 'vendido', 'descartado'))
    or (old.estado = 'enviado' and new.estado in ('borrador', 'vendido', 'descartado'))
    or (old.estado = 'vendido' and new.estado in ('enviado', 'borrador'))
    or (old.estado = 'descartado' and new.estado = 'borrador')) then
    raise exception 'transicion_invalida' using errcode = '55000';
  end if;
  return new;
end
$fn$;
drop trigger if exists va_presupuesto_bloqueo on public.va_presupuestos;
create trigger va_presupuesto_bloqueo before update on public.va_presupuestos
  for each row execute function public.va_presupuesto_bloqueo();

create or replace function public.va_items_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_estado text;
begin
  if tg_op = 'UPDATE' then
    raise exception 'items_inmutables' using errcode = '55000';
  end if;
  select estado into v_estado from public.va_presupuestos
  where id = case when tg_op = 'DELETE' then old.presupuesto_id else new.presupuesto_id end;
  if v_estado in ('vendido', 'descartado') then
    raise exception 'presupuesto_no_editable' using errcode = '55000';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$fn$;
drop trigger if exists va_items_bloqueo on public.va_presupuesto_items;
create trigger va_items_bloqueo before insert or update or delete on public.va_presupuesto_items
  for each row execute function public.va_items_bloqueo();

create or replace function public.va_operacion_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if (new.clave, new.tipo, new.presupuesto_id, new.precio_objetivo, new.precio_final, new.margen_objetivo, new.creado_en)
     is distinct from (old.clave, old.tipo, old.presupuesto_id, old.precio_objetivo, old.precio_final, old.margen_objetivo, old.creado_en)
     or (old.tipo = 'venta' and new.costo_estimado is distinct from old.costo_estimado) then
    raise exception 'operacion_inmutable' using errcode = '55000';
  end if;
  if old.estado = 'finalizada' and new.estado = 'finalizada'
     and (new.nombre, new.cliente, new.fecha, new.importe_acordado, new.costo_estimado, new.lugar, new.simuladores, new.notas)
     is distinct from (old.nombre, old.cliente, old.fecha, old.importe_acordado, old.costo_estimado, old.lugar, old.simuladores, old.notas) then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  if new.anulada_en is not null and exists (
       select 1 from public.va_movimientos where operacion_id = new.id and anulado_en is null) then
    raise exception 'operacion_con_movimientos' using errcode = '55000';
  end if;
  return new;
end
$fn$;
drop trigger if exists va_operacion_bloqueo on public.va_operaciones;
create trigger va_operacion_bloqueo before update on public.va_operaciones
  for each row execute function public.va_operacion_bloqueo();

create or replace function public.va_movimiento_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_estado text;
  v_anulada timestamptz;
begin
  if tg_op = 'UPDATE' and ((new.clave, new.operacion_id, new.tipo, new.fecha, new.concepto, new.importe, new.reemplaza_id, new.creado_en)
       is distinct from (old.clave, old.operacion_id, old.tipo, old.fecha, old.concepto, old.importe, old.reemplaza_id, old.creado_en)
     or old.anulado_en is not null) then
    raise exception 'movimiento_inmutable' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' and new.reemplaza_id is not null and (new.anulado_en is not null or not exists (
       select 1 from public.va_movimientos o
       where o.id = new.reemplaza_id and o.operacion_id = new.operacion_id and o.tipo = new.tipo and o.anulado_en is not null)) then
    raise exception 'movimiento_reemplazo_invalido' using errcode = '55000';
  end if;
  select estado, anulada_en into v_estado, v_anulada from public.va_operaciones where id = new.operacion_id;
  if v_anulada is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if new.tipo = 'costo' and v_estado = 'finalizada' then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  return new;
end
$fn$;
drop trigger if exists va_movimiento_bloqueo on public.va_movimientos;
create trigger va_movimiento_bloqueo before insert or update on public.va_movimientos
  for each row execute function public.va_movimiento_bloqueo();

create or replace function public.va_operacion_verificar()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_op uuid;
  v_acordado numeric;
  v_cobrado numeric;
  v_costos numeric;
begin
  if tg_table_name = 'va_operaciones' then
    v_op := new.id;
  else
    v_op := new.operacion_id;
  end if;
  select importe_acordado into v_acordado from public.va_operaciones where id = v_op;
  select coalesce(sum(importe) filter (where tipo = 'ingreso'), 0), coalesce(sum(importe) filter (where tipo = 'costo'), 0)
    into v_cobrado, v_costos
  from public.va_movimientos where operacion_id = v_op and anulado_en is null;
  if v_cobrado > v_acordado then
    raise exception 'integridad:cobrado_supera_acordado' using errcode = '23514';
  end if;
  if v_costos > 9999999999.99 then
    raise exception 'integridad:costos_fuera_de_rango' using errcode = '23514';
  end if;
  return null;
end
$fn$;
drop trigger if exists va_operacion_verificar_mov on public.va_movimientos;
create constraint trigger va_operacion_verificar_mov after insert or update on public.va_movimientos
  deferrable initially deferred for each row execute function public.va_operacion_verificar();
drop trigger if exists va_operacion_verificar_op on public.va_operaciones;
create constraint trigger va_operacion_verificar_op after update of importe_acordado on public.va_operaciones
  deferrable initially deferred for each row execute function public.va_operacion_verificar();

create or replace function public.va_venta_verificar()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_pres uuid;
begin
  if tg_table_name = 'va_presupuestos' then
    v_pres := new.id;
  else
    v_pres := new.presupuesto_id;
  end if;
  if v_pres is null then
    return null;
  end if;
  if (select estado = 'vendido' from public.va_presupuestos where id = v_pres)
     is distinct from exists (select 1 from public.va_operaciones where presupuesto_id = v_pres and anulada_en is null) then
    raise exception 'integridad:vendido' using errcode = '23514';
  end if;
  return null;
end
$fn$;
drop trigger if exists va_venta_verificar_presupuesto on public.va_presupuestos;
create constraint trigger va_venta_verificar_presupuesto after update of estado on public.va_presupuestos
  deferrable initially deferred for each row when (old.estado = 'vendido' or new.estado = 'vendido') execute function public.va_venta_verificar();
drop trigger if exists va_venta_verificar_operacion on public.va_operaciones;
create constraint trigger va_venta_verificar_operacion after insert or update on public.va_operaciones
  deferrable initially deferred for each row when (new.tipo = 'venta') execute function public.va_venta_verificar();

-- ── 5. RPC: catálogo ───────────────────────────────────────────────────────
create or replace function public.va_catalogo_gestionar(p_accion text, p_id uuid, p_version integer, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max constant numeric := 9999999999.99;
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  c public.va_categorias%rowtype;
  o public.va_opciones%rowtype;
  v_nombre text;
  v_orden integer;
  v_costo numeric;
  v_cat uuid;
begin
  if p_accion in ('crear_categoria', 'editar_categoria') then
    perform public.va_claves(v_datos, array['nombre', 'orden']);
  elsif p_accion in ('crear_opcion', 'editar_opcion') then
    perform public.va_claves(v_datos, array['categoria_id', 'nombre', 'costo', 'orden']);
  elsif p_accion in ('desactivar_categoria', 'reactivar_categoria', 'desactivar_opcion', 'reactivar_opcion') then
    perform public.va_claves(v_datos, array[]::text[]);
  else
    raise exception 'datos_invalidos:accion' using errcode = '22023';
  end if;
  v_nombre := public.va_texto(v_datos, 'nombre', case when p_accion like '%categoria' then 60 else 120 end);
  v_orden := public.va_entero(v_datos, 'orden', 0, 9999);

  if p_accion = 'crear_categoria' then
    if v_nombre is null then
      raise exception 'datos_invalidos:nombre' using errcode = '22023';
    end if;
    begin
      insert into public.va_categorias (nombre, orden)
      values (v_nombre, coalesce(v_orden, (select coalesce(max(orden) + 1, 0) from public.va_categorias where orden < 9999)))
      returning * into c;
    exception when unique_violation then
      raise exception 'nombre_repetido' using errcode = '23505';
    end;
    return to_jsonb(c);
  end if;

  if p_accion like '%categoria' then
    select * into c from public.va_categorias where id = p_id for update;
    if not found then
      raise exception 'categoria_no_encontrada' using errcode = 'P0002';
    end if;
    if p_version is distinct from c.version then
      raise exception 'version_desactualizada' using errcode = '40001';
    end if;
    if p_accion = 'editar_categoria' then
      if v_datos ? 'nombre' and v_nombre is null then
        raise exception 'datos_invalidos:nombre' using errcode = '22023';
      end if;
      if v_datos ? 'orden' and v_orden is null then
        raise exception 'datos_invalidos:orden' using errcode = '22023';
      end if;
      if coalesce(v_nombre, c.nombre) = c.nombre and coalesce(v_orden, c.orden) = c.orden then
        raise exception 'sin_cambio' using errcode = '55000';
      end if;
      begin
        update public.va_categorias set nombre = coalesce(v_nombre, nombre), orden = coalesce(v_orden, orden),
          version = version + 1, actualizado_en = now()
        where id = c.id returning * into c;
      exception when unique_violation then
        raise exception 'nombre_repetido' using errcode = '23505';
      end;
    else
      if c.activa = (p_accion = 'reactivar_categoria') then
        raise exception 'sin_cambio' using errcode = '55000';
      end if;
      update public.va_categorias set activa = (p_accion = 'reactivar_categoria'), version = version + 1, actualizado_en = now()
      where id = c.id returning * into c;
    end if;
    return to_jsonb(c);
  end if;

  v_costo := public.va_importe(v_datos, 'costo', 0, c_max);
  v_cat := public.va_uuid(v_datos, 'categoria_id');
  if v_cat is not null and not exists (select 1 from public.va_categorias where id = v_cat and activa) then
    raise exception 'categoria_no_disponible' using errcode = '55000';
  end if;

  if p_accion = 'crear_opcion' then
    if v_cat is null then
      raise exception 'datos_invalidos:categoria_id' using errcode = '22023';
    end if;
    if v_nombre is null then
      raise exception 'datos_invalidos:nombre' using errcode = '22023';
    end if;
    if v_costo is null then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
    begin
      insert into public.va_opciones (categoria_id, nombre, costo, orden)
      values (v_cat, v_nombre, v_costo,
        coalesce(v_orden, (select coalesce(max(orden) + 1, 0) from public.va_opciones where categoria_id = v_cat and orden < 9999)))
      returning * into o;
    exception when unique_violation then
      raise exception 'nombre_repetido' using errcode = '23505';
    end;
    return to_jsonb(o);
  end if;

  select * into o from public.va_opciones where id = p_id for update;
  if not found then
    raise exception 'opcion_no_encontrada' using errcode = 'P0002';
  end if;
  if p_version is distinct from o.version then
    raise exception 'version_desactualizada' using errcode = '40001';
  end if;
  if p_accion = 'editar_opcion' then
    if v_datos ? 'nombre' and v_nombre is null then
      raise exception 'datos_invalidos:nombre' using errcode = '22023';
    end if;
    if v_datos ? 'costo' and v_costo is null then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
    if v_datos ? 'orden' and v_orden is null then
      raise exception 'datos_invalidos:orden' using errcode = '22023';
    end if;
    if v_datos ? 'categoria_id' and v_cat is null then
      raise exception 'datos_invalidos:categoria_id' using errcode = '22023';
    end if;
    if coalesce(v_nombre, o.nombre) = o.nombre and coalesce(v_costo, o.costo) = o.costo
       and coalesce(v_orden, o.orden) = o.orden and coalesce(v_cat, o.categoria_id) = o.categoria_id then
      raise exception 'sin_cambio' using errcode = '55000';
    end if;
    begin
      update public.va_opciones set nombre = coalesce(v_nombre, nombre), costo = coalesce(v_costo, costo),
        orden = coalesce(v_orden, orden), categoria_id = coalesce(v_cat, categoria_id),
        costo_actualizado_en = case when coalesce(v_costo, costo) <> costo then now() else costo_actualizado_en end,
        version = version + 1, actualizado_en = now()
      where id = o.id returning * into o;
    exception when unique_violation then
      raise exception 'nombre_repetido' using errcode = '23505';
    end;
  else
    if o.activa = (p_accion = 'reactivar_opcion') then
      raise exception 'sin_cambio' using errcode = '55000';
    end if;
    if p_accion = 'reactivar_opcion' and not exists (select 1 from public.va_categorias where id = o.categoria_id and activa) then
      raise exception 'categoria_no_disponible' using errcode = '55000';
    end if;
    update public.va_opciones set activa = (p_accion = 'reactivar_opcion'), version = version + 1, actualizado_en = now()
    where id = o.id returning * into o;
  end if;
  return to_jsonb(o);
end
$fn$;

-- ── 6. RPC: presupuestos ───────────────────────────────────────────────────
create or replace function public.va_presupuesto_guardar(p_clave uuid, p_id uuid, p_version integer, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  pr public.va_presupuestos%rowtype;
  v_calc jsonb;
  v_ref text;
  v_cliente text;
  v_fecha date;
  v_notas text;
  it jsonb;
  i integer := 0;
  v_cat text;
  v_desc text;
  v_opcion uuid;
begin
  perform public.va_claves(v_datos, array['referencia', 'cliente', 'fecha', 'margen_objetivo', 'traslado_costo', 'traslado_cobro',
    'instalacion_costo', 'instalacion_cobro', 'precio_final', 'notas', 'items']);
  v_ref := public.va_texto(v_datos, 'referencia', 120);
  if v_ref is null then
    raise exception 'datos_invalidos:referencia' using errcode = '22023';
  end if;
  v_cliente := public.va_texto(v_datos, 'cliente', 120);
  v_fecha := public.va_fecha(v_datos, 'fecha');
  if v_fecha is null then
    raise exception 'datos_invalidos:fecha' using errcode = '22023';
  end if;
  v_notas := public.va_texto(v_datos, 'notas', 2000);
  v_calc := public.va_calcular(v_datos);

  if p_id is null then
    if p_clave is null then
      raise exception 'datos_invalidos:clave' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('va_presupuesto:' || p_clave::text, 0));
    select * into pr from public.va_presupuestos where clave = p_clave;
    if found then
      return public.va_presupuesto_json(pr.id) || jsonb_build_object('repetida', true);
    end if;
    insert into public.va_presupuestos (clave, referencia, cliente, fecha, margen_objetivo, traslado_costo, traslado_cobro,
      instalacion_costo, instalacion_cobro, precio_final, notas, costo_total, precio_objetivo, precio_total)
    values (p_clave, v_ref, v_cliente, v_fecha, public.va_margen(v_datos, 'margen_objetivo'),
      public.va_importe(v_datos, 'traslado_costo', 0, 9999999999.99), public.va_importe(v_datos, 'traslado_cobro', 0, 9999999999.99),
      public.va_importe(v_datos, 'instalacion_costo', 0, 9999999999.99), public.va_importe(v_datos, 'instalacion_cobro', 0, 9999999999.99),
      public.va_importe(v_datos, 'precio_final', 0.01, 9999999999.99), v_notas,
      (v_calc ->> 'costo_total')::numeric, (v_calc ->> 'precio_objetivo')::numeric, (v_calc ->> 'precio_total')::numeric)
    returning * into pr;
  else
    select * into pr from public.va_presupuestos where id = p_id for update;
    if not found then
      raise exception 'presupuesto_no_encontrado' using errcode = 'P0002';
    end if;
    if pr.estado not in ('borrador', 'enviado') then
      raise exception 'presupuesto_no_editable' using errcode = '55000';
    end if;
    if p_version is distinct from pr.version then
      raise exception 'version_desactualizada' using errcode = '40001';
    end if;
    delete from public.va_presupuesto_items where presupuesto_id = pr.id;
    update public.va_presupuestos set referencia = v_ref, cliente = v_cliente, fecha = v_fecha,
      margen_objetivo = public.va_margen(v_datos, 'margen_objetivo'),
      traslado_costo = public.va_importe(v_datos, 'traslado_costo', 0, 9999999999.99),
      traslado_cobro = public.va_importe(v_datos, 'traslado_cobro', 0, 9999999999.99),
      instalacion_costo = public.va_importe(v_datos, 'instalacion_costo', 0, 9999999999.99),
      instalacion_cobro = public.va_importe(v_datos, 'instalacion_cobro', 0, 9999999999.99),
      precio_final = public.va_importe(v_datos, 'precio_final', 0.01, 9999999999.99), notas = v_notas,
      costo_total = (v_calc ->> 'costo_total')::numeric, precio_objetivo = (v_calc ->> 'precio_objetivo')::numeric,
      precio_total = (v_calc ->> 'precio_total')::numeric, version = version + 1, actualizado_en = now()
    where id = pr.id returning * into pr;
  end if;

  for it in select value from jsonb_array_elements(coalesce(nullif(v_datos -> 'items', 'null'::jsonb), '[]'::jsonb)) loop
    i := i + 1;
    begin
      perform public.va_claves(it, array['categoria', 'opcion_id', 'descripcion', 'cantidad', 'costo_unitario']);
      v_cat := public.va_texto(it, 'categoria', 60);
      v_desc := public.va_texto(it, 'descripcion', 120);
      v_opcion := public.va_uuid(it, 'opcion_id');
    exception when sqlstate '22023' then
      raise exception 'datos_invalidos:items[%].%', i, split_part(sqlerrm, ':', 2) using errcode = '22023';
    end;
    if v_desc is null then
      raise exception 'datos_invalidos:items[%].descripcion', i using errcode = '22023';
    end if;
    if v_opcion is not null and not exists (select 1 from public.va_opciones where id = v_opcion) then
      raise exception 'datos_invalidos:items[%].opcion_id', i using errcode = '22023';
    end if;
    insert into public.va_presupuesto_items (presupuesto_id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario)
    values (pr.id, i, v_cat, v_opcion, v_desc, public.va_entero(it, 'cantidad', 1, 999),
      public.va_importe(it, 'costo_unitario', 0, 9999999999.99));
  end loop;
  return public.va_presupuesto_json(pr.id);
end
$fn$;

create or replace function public.va_presupuesto_estado(p_id uuid, p_version integer, p_accion text, p_clave uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  pr public.va_presupuestos%rowtype;
  nuevo public.va_presupuestos%rowtype;
  v_calc jsonb;
begin
  if p_accion is null or p_accion not in ('enviar', 'volver_borrador', 'descartar', 'reabrir', 'duplicar') then
    raise exception 'datos_invalidos:accion' using errcode = '22023';
  end if;

  if p_accion = 'duplicar' then
    if p_clave is null then
      raise exception 'datos_invalidos:clave' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('va_presupuesto:' || p_clave::text, 0));
    select * into nuevo from public.va_presupuestos where clave = p_clave;
    if found then
      if nuevo.duplicado_de is distinct from p_id then
        raise exception 'clave_reutilizada' using errcode = '22023';
      end if;
      return public.va_presupuesto_json(nuevo.id) || jsonb_build_object('repetida', true);
    end if;
    select * into pr from public.va_presupuestos where id = p_id;
    if not found then
      raise exception 'presupuesto_no_encontrado' using errcode = 'P0002';
    end if;
    v_calc := public.va_calcular(jsonb_build_object(
      'items', coalesce((select jsonb_agg(jsonb_build_object('cantidad', i.cantidad, 'costo_unitario', i.costo_unitario) order by i.orden)
        from public.va_presupuesto_items i where i.presupuesto_id = pr.id), '[]'::jsonb),
      'traslado_costo', pr.traslado_costo, 'traslado_cobro', pr.traslado_cobro,
      'instalacion_costo', pr.instalacion_costo, 'instalacion_cobro', pr.instalacion_cobro,
      'margen_objetivo', pr.margen_objetivo, 'precio_final', null));
    insert into public.va_presupuestos (clave, referencia, cliente, fecha, margen_objetivo, traslado_costo, traslado_cobro,
      instalacion_costo, instalacion_cobro, precio_final, notas, duplicado_de, costo_total, precio_objetivo, precio_total)
    values (p_clave, left('Copia de ' || pr.referencia, 120), pr.cliente, public.va_hoy(), pr.margen_objetivo, pr.traslado_costo,
      pr.traslado_cobro, pr.instalacion_costo, pr.instalacion_cobro, null, pr.notas, pr.id,
      (v_calc ->> 'costo_total')::numeric, (v_calc ->> 'precio_objetivo')::numeric, (v_calc ->> 'precio_total')::numeric)
    returning * into nuevo;
    insert into public.va_presupuesto_items (presupuesto_id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario)
    select nuevo.id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario
    from public.va_presupuesto_items where presupuesto_id = pr.id;
    return public.va_presupuesto_json(nuevo.id);
  end if;

  select * into pr from public.va_presupuestos where id = p_id for update;
  if not found then
    raise exception 'presupuesto_no_encontrado' using errcode = 'P0002';
  end if;
  if p_version is distinct from pr.version then
    raise exception 'version_desactualizada' using errcode = '40001';
  end if;
  if p_accion = 'enviar' then
    if pr.estado <> 'borrador' then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    if pr.costo_total <= 0 or pr.precio_total <= 0 then
      raise exception 'presupuesto_incompleto' using errcode = '55000';
    end if;
    update public.va_presupuestos set estado = 'enviado', enviado_en = now(), version = version + 1, actualizado_en = now()
    where id = pr.id;
  elsif p_accion = 'volver_borrador' then
    if pr.estado <> 'enviado' then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    update public.va_presupuestos set estado = 'borrador', enviado_en = null, version = version + 1, actualizado_en = now()
    where id = pr.id;
  elsif p_accion = 'descartar' then
    if pr.estado not in ('borrador', 'enviado') then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    update public.va_presupuestos set estado = 'descartado', descartado_en = now(), version = version + 1, actualizado_en = now()
    where id = pr.id;
  else
    if pr.estado <> 'descartado' then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    update public.va_presupuestos set estado = 'borrador', descartado_en = null, enviado_en = null, version = version + 1,
      actualizado_en = now()
    where id = pr.id;
  end if;
  return public.va_presupuesto_json(pr.id);
end
$fn$;

-- ── 7. RPC: venta (desde un presupuesto, en una sola operación) ────────────
create or replace function public.va_venta_registrar(p_clave uuid, p_presupuesto uuid, p_version integer, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  pr public.va_presupuestos%rowtype;
  op public.va_operaciones%rowtype;
  v_fecha date;
  v_importe numeric;
  v_notas text;
  v_finalizar boolean;
  v_cobrado numeric;
  v_costos numeric;
begin
  perform public.va_claves(v_datos, array['fecha', 'importe_acordado', 'notas', 'finalizar', 'ingresos', 'costos']);
  if p_clave is null then
    raise exception 'datos_invalidos:clave' using errcode = '22023';
  end if;
  select * into pr from public.va_presupuestos where id = p_presupuesto for update;
  if not found then
    raise exception 'presupuesto_no_encontrado' using errcode = 'P0002';
  end if;
  select * into op from public.va_operaciones where clave = p_clave;
  if found then
    if op.presupuesto_id is distinct from p_presupuesto then
      raise exception 'clave_reutilizada' using errcode = '22023';
    end if;
    return public.va_operacion_json(op.id) || jsonb_build_object('repetida', true);
  end if;
  if pr.estado not in ('borrador', 'enviado') then
    raise exception 'presupuesto_no_vendible' using errcode = '55000';
  end if;
  if p_version is distinct from pr.version then
    raise exception 'version_desactualizada' using errcode = '40001';
  end if;
  if pr.costo_total <= 0 or pr.precio_total <= 0 then
    raise exception 'presupuesto_incompleto' using errcode = '55000';
  end if;
  v_fecha := public.va_fecha(v_datos, 'fecha');
  if v_fecha is null or v_fecha > public.va_hoy() then
    raise exception 'datos_invalidos:fecha' using errcode = '22023';
  end if;
  v_importe := public.va_importe(v_datos, 'importe_acordado', 0.01, 9999999999.99);
  if v_importe is null then
    raise exception 'datos_invalidos:importe_acordado' using errcode = '22023';
  end if;
  v_notas := public.va_texto(v_datos, 'notas', 2000);
  v_finalizar := coalesce(public.va_bool(v_datos, 'finalizar'), false);

  insert into public.va_operaciones (clave, tipo, nombre, cliente, fecha, importe_acordado, costo_estimado, presupuesto_id,
    precio_objetivo, precio_final, margen_objetivo, notas)
  values (p_clave, 'venta', pr.referencia, pr.cliente, v_fecha, v_importe, pr.costo_total, pr.id, pr.precio_objetivo, pr.precio_final,
    pr.margen_objetivo, v_notas)
  returning * into op;
  v_cobrado := public.va_movimientos_alta(op.id, v_datos -> 'ingresos', 'ingreso', 'ingresos');
  v_costos := public.va_movimientos_alta(op.id, v_datos -> 'costos', 'costo', 'costos');
  if v_cobrado > v_importe then
    raise exception 'cobro_supera_acordado' using errcode = '55000';
  end if;
  if v_costos > 9999999999.99 then
    raise exception 'fuera_de_rango:costos' using errcode = '22003';
  end if;
  if v_finalizar then
    update public.va_operaciones set estado = 'finalizada', finalizada_en = now() where id = op.id;
  end if;
  update public.va_presupuestos set estado = 'vendido', version = version + 1, actualizado_en = now() where id = pr.id;
  return public.va_operacion_json(op.id);
end
$fn$;

-- ── 8. RPC: evento de alquiler ─────────────────────────────────────────────
create or replace function public.va_alquiler_crear(p_clave uuid, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  op public.va_operaciones%rowtype;
  v_nombre text;
  v_fecha date;
  v_sim integer;
  v_importe numeric;
begin
  perform public.va_claves(v_datos, array['nombre', 'cliente', 'fecha', 'lugar', 'simuladores', 'importe_acordado', 'costo_estimado', 'notas']);
  if p_clave is null then
    raise exception 'datos_invalidos:clave' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('va_operacion:' || p_clave::text, 0));
  select * into op from public.va_operaciones where clave = p_clave;
  if found then
    if op.tipo <> 'alquiler' then
      raise exception 'clave_reutilizada' using errcode = '22023';
    end if;
    return public.va_operacion_json(op.id) || jsonb_build_object('repetida', true);
  end if;
  v_nombre := public.va_texto(v_datos, 'nombre', 120);
  if v_nombre is null then
    raise exception 'datos_invalidos:nombre' using errcode = '22023';
  end if;
  v_fecha := public.va_fecha(v_datos, 'fecha');
  if v_fecha is null then
    raise exception 'datos_invalidos:fecha' using errcode = '22023';
  end if;
  v_sim := public.va_entero(v_datos, 'simuladores', 1, 50);
  if v_sim is null then
    raise exception 'datos_invalidos:simuladores' using errcode = '22023';
  end if;
  v_importe := public.va_importe(v_datos, 'importe_acordado', 0.01, 9999999999.99);
  if v_importe is null then
    raise exception 'datos_invalidos:importe_acordado' using errcode = '22023';
  end if;
  insert into public.va_operaciones (clave, tipo, nombre, cliente, fecha, lugar, simuladores, importe_acordado, costo_estimado, notas)
  values (p_clave, 'alquiler', v_nombre, public.va_texto(v_datos, 'cliente', 120), v_fecha, public.va_texto(v_datos, 'lugar', 160), v_sim,
    v_importe, public.va_importe(v_datos, 'costo_estimado', 0, 9999999999.99), public.va_texto(v_datos, 'notas', 2000))
  returning * into op;
  return public.va_operacion_json(op.id);
end
$fn$;

-- ── 9. RPC: gestión de una operación (editar, finalizar, reabrir, anular) ──
create or replace function public.va_operacion_gestionar(p_id uuid, p_version integer, p_accion text, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  op public.va_operaciones%rowtype;
  v_nombre text;
  v_cliente text;
  v_fecha date;
  v_notas text;
  v_importe numeric;
  v_lugar text;
  v_sim integer;
  v_estimado numeric;
  v_motivo text;
  v_cobrado numeric;
begin
  if p_accion is null or p_accion not in ('editar', 'finalizar', 'reabrir', 'anular') then
    raise exception 'datos_invalidos:accion' using errcode = '22023';
  end if;
  select * into op from public.va_operaciones where id = p_id for update;
  if not found then
    raise exception 'operacion_no_encontrada' using errcode = 'P0002';
  end if;
  if op.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if p_version is distinct from op.version then
    raise exception 'version_desactualizada' using errcode = '40001';
  end if;

  if p_accion = 'editar' then
    if op.tipo = 'venta' then
      perform public.va_claves(v_datos, array['nombre', 'cliente', 'fecha', 'notas', 'importe_acordado', 'motivo_ajuste']);
    else
      perform public.va_claves(v_datos, array['nombre', 'cliente', 'fecha', 'notas', 'importe_acordado', 'motivo_ajuste', 'lugar',
        'simuladores', 'costo_estimado']);
    end if;
    if op.estado <> 'en_curso' then
      raise exception 'operacion_finalizada' using errcode = '55000';
    end if;
    v_nombre := op.nombre;
    if v_datos ? 'nombre' then
      v_nombre := public.va_texto(v_datos, 'nombre', 120);
      if v_nombre is null then
        raise exception 'datos_invalidos:nombre' using errcode = '22023';
      end if;
    end if;
    v_cliente := case when v_datos ? 'cliente' then public.va_texto(v_datos, 'cliente', 120) else op.cliente end;
    v_notas := case when v_datos ? 'notas' then public.va_texto(v_datos, 'notas', 2000) else op.notas end;
    v_fecha := op.fecha;
    if v_datos ? 'fecha' then
      v_fecha := public.va_fecha(v_datos, 'fecha');
      if v_fecha is null or (op.tipo = 'venta' and v_fecha > public.va_hoy()) then
        raise exception 'datos_invalidos:fecha' using errcode = '22023';
      end if;
    end if;
    v_importe := op.importe_acordado;
    if v_datos ? 'importe_acordado' then
      v_importe := public.va_importe(v_datos, 'importe_acordado', 0.01, 9999999999.99);
      if v_importe is null then
        raise exception 'datos_invalidos:importe_acordado' using errcode = '22023';
      end if;
    end if;
    v_motivo := public.va_texto(v_datos, 'motivo_ajuste', 300);
    v_lugar := case when v_datos ? 'lugar' then public.va_texto(v_datos, 'lugar', 160) else op.lugar end;
    v_sim := op.simuladores;
    if v_datos ? 'simuladores' then
      v_sim := public.va_entero(v_datos, 'simuladores', 1, 50);
      if v_sim is null then
        raise exception 'datos_invalidos:simuladores' using errcode = '22023';
      end if;
    end if;
    v_estimado := case when v_datos ? 'costo_estimado' then public.va_importe(v_datos, 'costo_estimado', 0, 9999999999.99)
      else op.costo_estimado end;
    if (v_nombre, v_cliente, v_fecha, v_notas, v_importe, v_lugar, v_sim, v_estimado)
       is not distinct from (op.nombre, op.cliente, op.fecha, op.notas, op.importe_acordado, op.lugar, op.simuladores, op.costo_estimado) then
      raise exception 'sin_cambio' using errcode = '55000';
    end if;
    if v_importe <> op.importe_acordado then
      select coalesce(sum(importe), 0) into v_cobrado from public.va_movimientos
      where operacion_id = op.id and tipo = 'ingreso' and anulado_en is null;
      if v_importe < v_cobrado then
        raise exception 'acordado_menor_que_cobrado' using errcode = '55000';
      end if;
      if v_importe < op.importe_acordado and v_motivo is null then
        raise exception 'datos_invalidos:motivo_ajuste' using errcode = '22023';
      end if;
      insert into public.va_importe_ajustes (operacion_id, importe_anterior, importe_nuevo, motivo)
      values (op.id, op.importe_acordado, v_importe, v_motivo);
    end if;
    update public.va_operaciones set nombre = v_nombre, cliente = v_cliente, fecha = v_fecha, notas = v_notas, importe_acordado = v_importe,
      lugar = v_lugar, simuladores = v_sim, costo_estimado = v_estimado, version = version + 1, actualizado_en = now()
    where id = op.id;
  elsif p_accion = 'finalizar' then
    perform public.va_claves(v_datos, array[]::text[]);
    if op.estado <> 'en_curso' then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    update public.va_operaciones set estado = 'finalizada', finalizada_en = now(), version = version + 1, actualizado_en = now()
    where id = op.id;
  elsif p_accion = 'reabrir' then
    perform public.va_claves(v_datos, array[]::text[]);
    if op.estado <> 'finalizada' then
      raise exception 'transicion_invalida' using errcode = '55000';
    end if;
    update public.va_operaciones set estado = 'en_curso', finalizada_en = null, version = version + 1, actualizado_en = now()
    where id = op.id;
  else
    perform public.va_claves(v_datos, array['motivo']);
    v_motivo := public.va_texto(v_datos, 'motivo', 300);
    if v_motivo is null then
      raise exception 'datos_invalidos:motivo' using errcode = '22023';
    end if;
    if exists (select 1 from public.va_movimientos where operacion_id = op.id and anulado_en is null) then
      raise exception 'operacion_con_movimientos' using errcode = '55000';
    end if;
    update public.va_operaciones set anulada_en = now(), anulada_motivo = v_motivo, version = version + 1, actualizado_en = now()
    where id = op.id;
    if op.tipo = 'venta' then
      update public.va_presupuestos set estado = case when enviado_en is not null then 'enviado' else 'borrador' end,
        version = version + 1, actualizado_en = now()
      where id = op.presupuesto_id;
    end if;
  end if;
  return public.va_operacion_json(op.id);
end
$fn$;

-- ── 10. RPC: ingresos y costos ─────────────────────────────────────────────
create or replace function public.va_movimiento_registrar(p_clave uuid, p_operacion uuid, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  op public.va_operaciones%rowtype;
  m public.va_movimientos%rowtype;
  v_tipo text;
  v_fecha date;
  v_concepto text;
  v_importe numeric;
  v_suma numeric;
begin
  perform public.va_claves(v_datos, array['tipo', 'fecha', 'concepto', 'importe']);
  if p_clave is null then
    raise exception 'datos_invalidos:clave' using errcode = '22023';
  end if;
  select * into op from public.va_operaciones where id = p_operacion for update;
  if not found then
    raise exception 'operacion_no_encontrada' using errcode = 'P0002';
  end if;
  select * into m from public.va_movimientos where clave = p_clave;
  if found then
    if m.operacion_id <> p_operacion then
      raise exception 'clave_reutilizada' using errcode = '22023';
    end if;
    return jsonb_build_object('movimiento', to_jsonb(m) - 'clave', 'operacion', public.va_operacion_json(op.id), 'repetida', true);
  end if;
  if op.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  v_tipo := public.va_texto(v_datos, 'tipo', 10);
  if v_tipo is null or v_tipo not in ('ingreso', 'costo') then
    raise exception 'datos_invalidos:tipo' using errcode = '22023';
  end if;
  if v_tipo = 'costo' and op.estado = 'finalizada' then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  v_fecha := public.va_fecha(v_datos, 'fecha');
  if v_fecha is null or v_fecha > public.va_hoy() then
    raise exception 'datos_invalidos:fecha' using errcode = '22023';
  end if;
  v_concepto := public.va_texto(v_datos, 'concepto', 120);
  if v_concepto is null then
    raise exception 'datos_invalidos:concepto' using errcode = '22023';
  end if;
  v_importe := public.va_importe(v_datos, 'importe', 0.01, 9999999999.99);
  if v_importe is null then
    raise exception 'datos_invalidos:importe' using errcode = '22023';
  end if;
  select coalesce(sum(importe), 0) into v_suma from public.va_movimientos
  where operacion_id = op.id and tipo = v_tipo and anulado_en is null;
  if v_tipo = 'ingreso' and v_suma + v_importe > op.importe_acordado then
    raise exception 'cobro_supera_pendiente' using errcode = '55000';
  end if;
  if v_tipo = 'costo' and v_suma + v_importe > 9999999999.99 then
    raise exception 'fuera_de_rango:costos' using errcode = '22003';
  end if;
  insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe)
  values (p_clave, op.id, v_tipo, v_fecha, v_concepto, v_importe)
  returning * into m;
  return jsonb_build_object('movimiento', to_jsonb(m) - 'clave', 'operacion', public.va_operacion_json(op.id));
end
$fn$;

create or replace function public.va_movimiento_anular(p_id uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  m public.va_movimientos%rowtype;
  op public.va_operaciones%rowtype;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
begin
  select * into m from public.va_movimientos where id = p_id;
  if not found then
    raise exception 'movimiento_no_encontrado' using errcode = 'P0002';
  end if;
  select * into op from public.va_operaciones where id = m.operacion_id for update;
  select * into m from public.va_movimientos where id = p_id;
  if m.anulado_en is not null then
    return jsonb_build_object('movimiento', to_jsonb(m) - 'clave', 'operacion', public.va_operacion_json(op.id), 'repetida', true);
  end if;
  if v_motivo is null or char_length(v_motivo) > 300 then
    raise exception 'datos_invalidos:motivo' using errcode = '22023';
  end if;
  if op.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if m.tipo = 'costo' and op.estado = 'finalizada' then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  update public.va_movimientos set anulado_en = now(), anulado_motivo = v_motivo where id = m.id returning * into m;
  return jsonb_build_object('movimiento', to_jsonb(m) - 'clave', 'operacion', public.va_operacion_json(op.id));
end
$fn$;

-- B2: corregir = anular el movimiento con su motivo y cargar el reemplazo (mismo tipo),
-- todo o nada. Idempotente por p_clave (la del reemplazo). Las mismas reglas que anular y
-- registrar: los cobros se corrigen también con la operación finalizada; los costos, no.
create or replace function public.va_movimiento_corregir(p_clave uuid, p_id uuid, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  m public.va_movimientos%rowtype;
  nuevo public.va_movimientos%rowtype;
  op public.va_operaciones%rowtype;
  v_motivo text;
  v_fecha date;
  v_concepto text;
  v_importe numeric;
  v_suma numeric;
begin
  perform public.va_claves(v_datos, array['motivo', 'fecha', 'concepto', 'importe']);
  if p_clave is null then
    raise exception 'datos_invalidos:clave' using errcode = '22023';
  end if;
  select * into m from public.va_movimientos where id = p_id;
  if not found then
    raise exception 'movimiento_no_encontrado' using errcode = 'P0002';
  end if;
  select * into op from public.va_operaciones where id = m.operacion_id for update;
  select * into nuevo from public.va_movimientos where clave = p_clave;
  if found then
    if nuevo.reemplaza_id is distinct from p_id then
      raise exception 'clave_reutilizada' using errcode = '22023';
    end if;
    return jsonb_build_object('movimiento', to_jsonb(nuevo) - 'clave', 'operacion', public.va_operacion_json(op.id), 'repetida', true);
  end if;
  select * into m from public.va_movimientos where id = p_id;
  if m.anulado_en is not null then
    raise exception 'movimiento_anulado' using errcode = '55000';
  end if;
  if op.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if m.tipo = 'costo' and op.estado = 'finalizada' then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  v_motivo := public.va_texto(v_datos, 'motivo', 300);
  if v_motivo is null then
    raise exception 'datos_invalidos:motivo' using errcode = '22023';
  end if;
  v_fecha := public.va_fecha(v_datos, 'fecha');
  if v_fecha is null or v_fecha > public.va_hoy() then
    raise exception 'datos_invalidos:fecha' using errcode = '22023';
  end if;
  v_concepto := public.va_texto(v_datos, 'concepto', 120);
  if v_concepto is null then
    raise exception 'datos_invalidos:concepto' using errcode = '22023';
  end if;
  v_importe := public.va_importe(v_datos, 'importe', 0.01, 9999999999.99);
  if v_importe is null then
    raise exception 'datos_invalidos:importe' using errcode = '22023';
  end if;
  if (v_fecha, v_concepto, v_importe) is not distinct from (m.fecha, m.concepto, m.importe) then
    raise exception 'sin_cambio' using errcode = '55000';
  end if;
  select coalesce(sum(importe), 0) into v_suma from public.va_movimientos
  where operacion_id = op.id and tipo = m.tipo and anulado_en is null and id <> m.id;
  if m.tipo = 'ingreso' and v_suma + v_importe > op.importe_acordado then
    raise exception 'cobro_supera_pendiente' using errcode = '55000';
  end if;
  if m.tipo = 'costo' and v_suma + v_importe > 9999999999.99 then
    raise exception 'fuera_de_rango:costos' using errcode = '22003';
  end if;
  update public.va_movimientos set anulado_en = now(), anulado_motivo = v_motivo where id = m.id;
  insert into public.va_movimientos (clave, operacion_id, tipo, fecha, concepto, importe, reemplaza_id)
  values (p_clave, op.id, m.tipo, v_fecha, v_concepto, v_importe, m.id)
  returning * into nuevo;
  return jsonb_build_object('movimiento', to_jsonb(nuevo) - 'clave', 'operacion', public.va_operacion_json(op.id));
end
$fn$;

-- ── 11. Permisos ───────────────────────────────────────────────────────────
alter table public.va_categorias enable row level security;
alter table public.va_opciones enable row level security;
alter table public.va_presupuestos enable row level security;
alter table public.va_presupuesto_items enable row level security;
alter table public.va_operaciones enable row level security;
alter table public.va_movimientos enable row level security;
alter table public.va_importe_ajustes enable row level security;

revoke all on table public.va_categorias, public.va_opciones, public.va_presupuestos, public.va_presupuesto_items, public.va_operaciones,
  public.va_movimientos, public.va_importe_ajustes from public, anon, authenticated, service_role;
grant select on table public.va_categorias, public.va_opciones, public.va_presupuestos, public.va_presupuesto_items, public.va_operaciones,
  public.va_movimientos, public.va_importe_ajustes to service_role;

revoke all on function public.va_hoy() from public, anon, authenticated, service_role;
revoke all on function public.va_claves(jsonb, text[]) from public, anon, authenticated, service_role;
revoke all on function public.va_texto(jsonb, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.va_importe(jsonb, text, numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function public.va_entero(jsonb, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.va_margen(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.va_fecha(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.va_uuid(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.va_bool(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.va_precio_objetivo(numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function public.va_calcular(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_cifras(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_presupuesto_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_movimientos_alta(uuid, jsonb, text, text) from public, anon, authenticated, service_role;
revoke all on function public.va_presupuesto_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_items_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_movimiento_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_verificar() from public, anon, authenticated, service_role;
revoke all on function public.va_venta_verificar() from public, anon, authenticated, service_role;

revoke all on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_presupuesto_estado(uuid, integer, text, uuid) from public, anon, authenticated;
revoke all on function public.va_venta_registrar(uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_alquiler_crear(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.va_operacion_gestionar(uuid, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.va_movimiento_registrar(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.va_movimiento_anular(uuid, text) from public, anon, authenticated;
revoke all on function public.va_movimiento_corregir(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_estado(uuid, integer, text, uuid) to service_role;
grant execute on function public.va_venta_registrar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_alquiler_crear(uuid, jsonb) to service_role;
grant execute on function public.va_operacion_gestionar(uuid, integer, text, jsonb) to service_role;
grant execute on function public.va_movimiento_registrar(uuid, uuid, jsonb) to service_role;
grant execute on function public.va_movimiento_anular(uuid, text) to service_role;
grant execute on function public.va_movimiento_corregir(uuid, uuid, jsonb) to service_role;
