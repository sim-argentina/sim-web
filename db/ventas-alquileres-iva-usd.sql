-- ============================================================================
-- Ventas y alquileres · IVA, productos en dólares y cotización — migración INCREMENTAL.
-- ----------------------------------------------------------------------------
-- Requiere db/ventas-alquileres.sql aplicado (B0–B3). Aditiva e idempotente: se puede
-- volver a aplicar entera. No borra columnas, no cambia ids ni importes existentes y no
-- depende de ningún otro archivo de db/. Definiciones: docs/ventas-alquileres/iva-usd.md.
--
-- Qué agrega:
--   · Catálogo y líneas del presupuesto: moneda (ARS o USD), importe base en esa moneda y
--     «Agregar IVA (+21 %)» (el importe cargado NO incluye ese IVA). El costo es
--     base × 1,21 o la base; desmarcar el IVA vuelve a la base, que nunca cambia sola.
--     En el catálogo, va_opciones.costo es el costo EN LA MONEDA de la opción.
--     En la línea, costo_unitario sigue siendo el costo en PESOS (con su IVA de compra);
--     una línea en dólares se pasa a pesos con la cotización del presupuesto.
--   · va_cotizaciones: cada consulta válida del dólar blue VENTA de DolarHoy (la hace el
--     servidor; esta base no consulta la red). Filas inmutables.
--   · Presupuesto: una cotización común para todas sus líneas en dólares (cotizacion_id y
--     su valor copiado). Un cambio del dólar o del catálogo no toca lo guardado: solo
--     «Actualizar dólar del presupuesto» (cotizacion_id nuevo) la cambia, para todas las
--     líneas en dólares a la vez. Una cotización consultada hace más de 15 minutos (la
--     fuente no respondió) solo se usa con confirmación explícita.
--   · IVA de venta (+21 %), aparte: precio de venta SIN IVA (precio_total, base de la
--     ganancia y del margen), IVA de venta y total al cliente (columnas generadas).
--   · Venta: importe_acordado es la venta SIN IVA; total_cliente = acordado + IVA de venta
--     es lo que se cobra (los cobros y el pendiente van contra el total). Copia del
--     presupuesto la cotización y el IVA de compra estimado; las conserva aunque se anule.
--   · Cobros: va_cobro_iva separa la parte de IVA de lo cobrado en forma proporcional y
--     ACUMULADA, así cierra exacto al completar el pago.
--
-- Qué NO hace: no liquida impuestos (el IVA de compra integra el costo; no se descuenta
-- como crédito fiscal), no toca Eventos de alquiler (sin IVA ni dólares), no infiere IVA
-- de los importes anteriores y no recalcula nada guardado con el dólar actual.
-- Permisos: igual que el resto del módulo (RLS sin policies, service_role solo LEE las
-- tablas; escribe por RPC). Verificación: db/ventas-alquileres.verificacion.sql (34 controles).
-- Por tramos (una sección «── N.» por tramo, en orden): las RPC reemplazadas aceptan la forma
-- anterior y lo obligatorio va en el último tramo, así que la app publicada funciona igual con la
-- migración completa o interrumpida en cualquier tramo (scripts/ventas-alquileres/prueba-migracion-iva-usd.mjs).
-- ============================================================================

-- ── 1. Tablas ──────────────────────────────────────────────────────────────
create table if not exists public.va_cotizaciones (
  id uuid primary key default gen_random_uuid(),
  fuente text not null check (fuente = 'dolarhoy_blue_venta'),
  url text not null check (url = 'https://dolarhoy.com/cotizaciondolarblue'),
  venta numeric(12,2) not null check (venta >= 100 and venta <= 100000),
  compra numeric(12,2) check (compra is null or (compra > 0 and compra <= venta)),
  publicada_texto text check (publicada_texto is null or char_length(publicada_texto) between 1 and 120),
  publicada_en timestamptz,
  consultada_en timestamptz not null default now()
);
create index if not exists va_cotizaciones_consultada_idx on public.va_cotizaciones (consultada_en desc);

-- Mientras se aplican los tramos, la app publicada sigue guardando con las RPC ANTERIORES, que no
-- conocen estas columnas: acá solo se agregan (con un valor por omisión o vacías). Lo obligatorio y
-- las restricciones nuevas van en el último tramo (11), después de reemplazar todas las RPC; así,
-- si la migración se interrumpe en cualquier tramo, la app publicada sigue funcionando igual.

-- Catálogo: la moneda, la base y el IVA de cada opción. Las existentes quedan en pesos, sin IVA
-- agregado y con base = su costo (el mismo importe: no se infiere ni se extrae IVA).
alter table public.va_opciones add column if not exists moneda text not null default 'ARS';
alter table public.va_opciones add column if not exists importe_base numeric(12,2);
alter table public.va_opciones add column if not exists iva_compra boolean not null default false;
update public.va_opciones set importe_base = costo where importe_base is null;

-- Líneas: lo mismo. Las líneas están protegidas contra UPDATE (va_items_bloqueo); para copiar la
-- base de las existentes se apaga ese trigger SOLO dentro de esta transacción.
alter table public.va_presupuesto_items add column if not exists moneda text not null default 'ARS';
alter table public.va_presupuesto_items add column if not exists importe_base numeric(12,2);
alter table public.va_presupuesto_items add column if not exists iva_compra boolean not null default false;
do $do$
begin
  if exists (select 1 from public.va_presupuesto_items where importe_base is null) then
    alter table public.va_presupuesto_items disable trigger va_items_bloqueo;
    update public.va_presupuesto_items set importe_base = costo_unitario where importe_base is null;
    alter table public.va_presupuesto_items enable trigger va_items_bloqueo;
  end if;
end
$do$;

-- Presupuesto: IVA de venta, IVA de compra contenido en los costos y la cotización común.
alter table public.va_presupuestos add column if not exists iva_venta boolean not null default false;
alter table public.va_presupuestos add column if not exists iva_venta_importe numeric(12,2)
  generated always as (case when iva_venta then round(precio_total * 0.21, 2) else 0 end) stored;
alter table public.va_presupuestos add column if not exists total_cliente numeric(12,2)
  generated always as (precio_total + case when iva_venta then round(precio_total * 0.21, 2) else 0 end) stored;
alter table public.va_presupuestos add column if not exists iva_compra_total numeric(12,2) not null default 0;
alter table public.va_presupuestos add column if not exists cotizacion_id uuid references public.va_cotizaciones (id);
alter table public.va_presupuestos add column if not exists cotizacion_usd numeric(12,2);
alter table public.va_presupuestos add column if not exists cotizacion_anterior boolean not null default false;

-- Operación: IVA de venta (solo ventas), total al cliente y las copias del presupuesto.
alter table public.va_operaciones add column if not exists iva_venta boolean not null default false;
alter table public.va_operaciones add column if not exists iva_venta_importe numeric(12,2)
  generated always as (case when iva_venta then round(importe_acordado * 0.21, 2) else 0 end) stored;
alter table public.va_operaciones add column if not exists total_cliente numeric(12,2)
  generated always as (importe_acordado + case when iva_venta then round(importe_acordado * 0.21, 2) else 0 end) stored;
alter table public.va_operaciones add column if not exists iva_compra_estimado numeric(12,2) not null default 0;
alter table public.va_operaciones add column if not exists cotizacion_id uuid references public.va_cotizaciones (id);
alter table public.va_operaciones add column if not exists cotizacion_usd numeric(12,2);

-- ── 2. Cálculo (la misma definición que lib/ventasAlquileres.ts) ───────────
create or replace function public.va_moneda(p jsonb, p_clave text)
returns text
language plpgsql
immutable
set search_path = ''
as $fn$
begin
  if p is null or not (p ? p_clave) or jsonb_typeof(p -> p_clave) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p -> p_clave) <> 'string' or (p ->> p_clave) not in ('ARS', 'USD') then
    raise exception 'datos_invalidos:%', p_clave using errcode = '22023';
  end if;
  return p ->> p_clave;
end
$fn$;

-- Costo en la moneda del producto: la base, o la base + 21 % de IVA de compra (al centavo).
create or replace function public.va_con_iva_compra(p_base numeric, p_iva boolean)
returns numeric
language sql
immutable
strict
set search_path = ''
as $fn$
  select case when p_iva then round(p_base * 1.21, 2) else round(p_base, 2) end
$fn$;

-- Dólares a pesos con la cotización del presupuesto, al centavo.
create or replace function public.va_a_pesos(p_dolares numeric, p_cotizacion numeric)
returns numeric
language sql
immutable
strict
set search_path = ''
as $fn$
  select round(p_dolares * p_cotizacion, 2)
$fn$;

-- IVA de venta: 21 % del precio de venta sin IVA, al centavo (la misma regla que las columnas generadas).
create or replace function public.va_iva_venta(p_precio numeric)
returns numeric
language sql
immutable
strict
set search_path = ''
as $fn$
  select round(p_precio * 0.21, 2)
$fn$;

-- Parte de IVA de lo cobrado: IVA × cobrado / total, redondeada al centavo SOBRE LO ACUMULADO
-- (mitades hacia arriba, en enteros). Con todo cobrado da exactamente el IVA.
create or replace function public.va_cobro_iva(p_cobrado numeric, p_total numeric, p_iva numeric)
returns numeric
language sql
immutable
strict
set search_path = ''
as $fn$
  select case when p_total <= 0 or p_iva <= 0 or p_cobrado <= 0 then 0::numeric(12,2)
    else round(div(2 * round(p_cobrado * 100) * round(p_iva * 100) + round(p_total * 100), 2 * round(p_total * 100)) / 100, 2) end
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
  v_con_iva boolean;
  v_costo_total numeric;
  v_objetivo numeric;
  v_total numeric;
  v_fijos numeric;
  v_iva numeric;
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
  v_con_iva := coalesce(public.va_bool(p, 'iva_venta'), false);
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
  v_iva := case when v_con_iva then public.va_iva_venta(v_total) else 0 end;
  if v_total + v_iva > c_max then
    raise exception 'fuera_de_rango:total_cliente' using errcode = '22003';
  end if;
  return jsonb_build_object(
    'costo_lineas', round(v_lineas, 2),
    'costo_servicios', round(v_tr_costo + v_in_costo, 2),
    'costo_total', round(v_costo_total, 2),
    'precio_objetivo', round(v_objetivo, 2),
    'precio_total', round(v_total, 2),
    'cobro_servicios_fijos', round(v_fijos, 2),
    'precio_equipos', round(v_total - v_fijos, 2),
    'iva_venta', round(v_iva, 2),
    'total_cliente', round(v_total + v_iva, 2));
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
    'cobrado_iva', public.va_cobro_iva(m.cobrado, o.total_cliente, o.iva_venta_importe),
    'cobrado_sin_iva', round(m.cobrado - public.va_cobro_iva(m.cobrado, o.total_cliente, o.iva_venta_importe), 2),
    'costos_reales', round(m.costos, 2),
    'iva_venta', round(o.iva_venta_importe, 2),
    'total_cliente', round(o.total_cliente, 2),
    'pendiente', round(o.total_cliente - m.cobrado, 2),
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
  select (to_jsonb(p) - 'clave') || jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.orden) from public.va_presupuesto_items i where i.presupuesto_id = p.id), '[]'::jsonb),
    'cotizacion', (select to_jsonb(c) from public.va_cotizaciones c where c.id = p.cotizacion_id))
  from public.va_presupuestos p
  where p.id = p_presupuesto
$fn$;

create or replace function public.va_operacion_json(p_operacion uuid)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select (to_jsonb(o) - 'clave') || jsonb_build_object(
    'cifras', public.va_operacion_cifras(o.id),
    'cotizacion', (select to_jsonb(c) from public.va_cotizaciones c where c.id = o.cotizacion_id))
  from public.va_operaciones o
  where o.id = p_operacion
$fn$;

-- ── 3. Integridad (defensa en profundidad: las RPC ya lo validan) ─────────
create or replace function public.va_presupuesto_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.estado in ('vendido', 'descartado') and (new.clave, new.referencia, new.cliente, new.fecha, new.margen_objetivo, new.traslado_costo,
       new.traslado_cobro, new.instalacion_costo, new.instalacion_cobro, new.precio_final, new.notas, new.duplicado_de, new.costo_total,
       new.precio_objetivo, new.precio_total, new.creado_en, new.iva_venta, new.iva_compra_total, new.cotizacion_id, new.cotizacion_usd,
       new.cotizacion_anterior)
     is distinct from (old.clave, old.referencia, old.cliente, old.fecha, old.margen_objetivo, old.traslado_costo,
       old.traslado_cobro, old.instalacion_costo, old.instalacion_cobro, old.precio_final, old.notas, old.duplicado_de, old.costo_total,
       old.precio_objetivo, old.precio_total, old.creado_en, old.iva_venta, old.iva_compra_total, old.cotizacion_id, old.cotizacion_usd,
       old.cotizacion_anterior) then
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

create or replace function public.va_operacion_bloqueo()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if old.anulada_en is not null then
    raise exception 'operacion_anulada' using errcode = '55000';
  end if;
  if (new.clave, new.tipo, new.presupuesto_id, new.precio_objetivo, new.precio_final, new.margen_objetivo, new.creado_en,
      new.iva_compra_estimado, new.cotizacion_id, new.cotizacion_usd)
     is distinct from (old.clave, old.tipo, old.presupuesto_id, old.precio_objetivo, old.precio_final, old.margen_objetivo, old.creado_en,
      old.iva_compra_estimado, old.cotizacion_id, old.cotizacion_usd)
     or (old.tipo = 'venta' and new.costo_estimado is distinct from old.costo_estimado) then
    raise exception 'operacion_inmutable' using errcode = '55000';
  end if;
  if old.estado = 'finalizada' and new.estado = 'finalizada'
     and (new.nombre, new.cliente, new.fecha, new.importe_acordado, new.costo_estimado, new.lugar, new.simuladores, new.notas, new.iva_venta)
     is distinct from (old.nombre, old.cliente, old.fecha, old.importe_acordado, old.costo_estimado, old.lugar, old.simuladores, old.notas, old.iva_venta) then
    raise exception 'operacion_finalizada' using errcode = '55000';
  end if;
  -- Con cobros vigentes, el IVA de venta queda fijo: los cobros se registraron contra ese total.
  -- La alícuota (21 %) no es un dato de la fila: está en la definición de las columnas generadas.
  if new.iva_venta is distinct from old.iva_venta and exists (
       select 1 from public.va_movimientos where operacion_id = old.id and tipo = 'ingreso' and anulado_en is null) then
    raise exception 'iva_con_cobros' using errcode = '55000';
  end if;
  if new.anulada_en is not null and exists (
       select 1 from public.va_movimientos where operacion_id = new.id and anulado_en is null) then
    raise exception 'operacion_con_movimientos' using errcode = '55000';
  end if;
  return new;
end
$fn$;

-- Lo cobrado nunca supera el TOTAL al cliente (venta sin IVA + IVA de venta; en alquileres, el acordado).
create or replace function public.va_operacion_verificar()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_op uuid;
  v_total numeric;
  v_cobrado numeric;
  v_costos numeric;
begin
  if tg_table_name = 'va_operaciones' then
    v_op := new.id;
  else
    v_op := new.operacion_id;
  end if;
  select total_cliente into v_total from public.va_operaciones where id = v_op;
  select coalesce(sum(importe) filter (where tipo = 'ingreso'), 0), coalesce(sum(importe) filter (where tipo = 'costo'), 0)
    into v_cobrado, v_costos
  from public.va_movimientos where operacion_id = v_op and anulado_en is null;
  if v_cobrado > v_total then
    raise exception 'integridad:cobrado_supera_acordado' using errcode = '23514';
  end if;
  if v_costos > 9999999999.99 then
    raise exception 'integridad:costos_fuera_de_rango' using errcode = '23514';
  end if;
  return null;
end
$fn$;
drop trigger if exists va_operacion_verificar_op on public.va_operaciones;
create constraint trigger va_operacion_verificar_op after update of importe_acordado, iva_venta on public.va_operaciones
  deferrable initially deferred for each row execute function public.va_operacion_verificar();

-- Las cotizaciones guardadas no se cambian ni se borran: son la referencia de cada presupuesto y venta.
create or replace function public.va_cotizacion_inmutable()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'cotizacion_inmutable' using errcode = '55000';
end
$fn$;
drop trigger if exists va_cotizacion_inmutable on public.va_cotizaciones;
create trigger va_cotizacion_inmutable before update or delete on public.va_cotizaciones
  for each row execute function public.va_cotizacion_inmutable();

-- ── 4. RPC: cotización ─────────────────────────────────────────────────────
-- La consulta a DolarHoy la hace el servidor (lib/ventasAlquileresCotizacionServer.ts), que ya
-- validó que leyó el dólar blue VENTA. Acá se vuelve a validar el rango y se guarda.
create or replace function public.va_cotizacion_registrar(p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  v_venta numeric;
  v_compra numeric;
  v_texto text;
  v_publicada timestamptz;
  c public.va_cotizaciones%rowtype;
begin
  perform public.va_claves(v_datos, array['venta', 'compra', 'publicada_texto', 'publicada_en']);
  v_venta := public.va_importe(v_datos, 'venta', 100, 100000);
  if v_venta is null then
    raise exception 'datos_invalidos:venta' using errcode = '22023';
  end if;
  v_compra := public.va_importe(v_datos, 'compra', 0.01, 100000);
  if v_compra is not null and v_compra > v_venta then
    raise exception 'datos_invalidos:compra' using errcode = '22023';
  end if;
  v_texto := public.va_texto(v_datos, 'publicada_texto', 120);
  if v_datos ? 'publicada_en' and jsonb_typeof(v_datos -> 'publicada_en') <> 'null' then
    if jsonb_typeof(v_datos -> 'publicada_en') <> 'string' or (v_datos ->> 'publicada_en') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$' then
      raise exception 'datos_invalidos:publicada_en' using errcode = '22023';
    end if;
    begin
      v_publicada := (v_datos ->> 'publicada_en')::timestamptz;
    exception when others then
      raise exception 'datos_invalidos:publicada_en' using errcode = '22023';
    end;
  end if;
  insert into public.va_cotizaciones (fuente, url, venta, compra, publicada_texto, publicada_en)
  values ('dolarhoy_blue_venta', 'https://dolarhoy.com/cotizaciondolarblue', v_venta, v_compra, v_texto, v_publicada)
  returning * into c;
  return to_jsonb(c);
end
$fn$;

-- ── 5. RPC: catálogo ───────────────────────────────────────────────────────
-- Opciones: moneda, importe_base e iva_compra (el costo se calcula). Sigue aceptando «costo»
-- solo (la forma anterior): es una opción en pesos sin IVA agregado.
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
  v_cat uuid;
  v_precio boolean;
  v_moneda text;
  v_base numeric;
  v_iva boolean;
  v_costo numeric;
begin
  if p_accion in ('crear_categoria', 'editar_categoria') then
    perform public.va_claves(v_datos, array['nombre', 'orden']);
  elsif p_accion in ('crear_opcion', 'editar_opcion') then
    perform public.va_claves(v_datos, array['categoria_id', 'nombre', 'costo', 'orden', 'moneda', 'importe_base', 'iva_compra']);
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

  -- Precio de la opción: o «costo» solo (forma anterior: pesos, sin IVA agregado), o
  -- moneda + importe_base + iva_compra, todos juntos.
  v_precio := v_datos ? 'costo' or v_datos ? 'moneda' or v_datos ? 'importe_base' or v_datos ? 'iva_compra';
  if v_datos ? 'costo' then
    if v_datos ? 'moneda' or v_datos ? 'importe_base' or v_datos ? 'iva_compra' then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
    v_moneda := 'ARS';
    v_base := public.va_importe(v_datos, 'costo', 0, c_max);
    v_iva := false;
    if v_base is null then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
  elsif v_precio then
    v_moneda := public.va_moneda(v_datos, 'moneda');
    if v_moneda is null then
      raise exception 'datos_invalidos:moneda' using errcode = '22023';
    end if;
    v_base := public.va_importe(v_datos, 'importe_base', 0, c_max);
    if v_base is null then
      raise exception 'datos_invalidos:importe_base' using errcode = '22023';
    end if;
    v_iva := public.va_bool(v_datos, 'iva_compra');
    if v_iva is null then
      raise exception 'datos_invalidos:iva_compra' using errcode = '22023';
    end if;
  end if;
  if v_precio then
    v_costo := public.va_con_iva_compra(v_base, v_iva);
    if v_costo > c_max then
      raise exception 'datos_invalidos:importe_base' using errcode = '22023';
    end if;
  end if;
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
    if not v_precio then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
    begin
      insert into public.va_opciones (categoria_id, nombre, costo, moneda, importe_base, iva_compra, orden)
      values (v_cat, v_nombre, v_costo, v_moneda, v_base, v_iva,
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
    if v_datos ? 'orden' and v_orden is null then
      raise exception 'datos_invalidos:orden' using errcode = '22023';
    end if;
    if v_datos ? 'categoria_id' and v_cat is null then
      raise exception 'datos_invalidos:categoria_id' using errcode = '22023';
    end if;
    -- «costo» solo (forma anterior) cambia el costo de una opción en pesos sin IVA agregado; no
    -- convierte en pesos una opción en dólares ni le quita el IVA sin decirlo.
    if v_datos ? 'costo' and (o.moneda <> 'ARS' or o.iva_compra) then
      raise exception 'datos_invalidos:costo' using errcode = '22023';
    end if;
    if coalesce(v_nombre, o.nombre) = o.nombre and coalesce(v_orden, o.orden) = o.orden and coalesce(v_cat, o.categoria_id) = o.categoria_id
       and (not v_precio or (v_moneda, v_base, v_iva) is not distinct from (o.moneda, o.importe_base, o.iva_compra)) then
      raise exception 'sin_cambio' using errcode = '55000';
    end if;
    begin
      update public.va_opciones set nombre = coalesce(v_nombre, nombre), orden = coalesce(v_orden, orden), categoria_id = coalesce(v_cat, categoria_id),
        moneda = case when v_precio then v_moneda else moneda end,
        importe_base = case when v_precio then v_base else importe_base end,
        iva_compra = case when v_precio then v_iva else iva_compra end,
        costo = case when v_precio then v_costo else costo end,
        costo_actualizado_en = case when v_precio and (v_moneda, v_base, v_iva) is distinct from (moneda, importe_base, iva_compra) then now()
          else costo_actualizado_en end,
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
-- Cada línea: moneda + importe_base + iva_compra (o «costo_unitario» solo, la forma anterior:
-- pesos sin IVA agregado). El costo en pesos lo calcula la base. Las líneas en dólares usan UNA
-- cotización: la que ya tiene el presupuesto o, si se manda cotizacion_id, esa (alta o
-- «Actualizar dólar del presupuesto»). Consultada hace más de 15 minutos, solo con
-- confirmar_cotizacion_anterior = true.
create or replace function public.va_presupuesto_guardar(p_clave uuid, p_id uuid, p_version integer, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  c_max constant numeric := 9999999999.99;
  v_datos jsonb := coalesce(p_datos, '{}'::jsonb);
  pr public.va_presupuestos%rowtype;
  cot public.va_cotizaciones%rowtype;
  v_calc jsonb;
  v_ref text;
  v_cliente text;
  v_fecha date;
  v_notas text;
  v_iva_venta boolean;
  v_cot_pedida uuid;
  v_confirmar boolean;
  v_items jsonb;
  it jsonb;
  i integer := 0;
  v_nuevo boolean;
  v_cant integer;
  v_moneda text;
  v_base numeric;
  v_iva boolean;
  v_monedas text[] := array[]::text[];
  v_bases numeric[] := array[]::numeric[];
  v_ivas boolean[] := array[]::boolean[];
  v_cants integer[] := array[]::integer[];
  v_costos numeric[] := array[]::numeric[];
  v_hay_usd boolean := false;
  v_cot_id uuid;
  v_cot numeric;
  v_cot_anterior boolean := false;
  v_costo_moneda numeric;
  v_costo numeric;
  v_base_pesos numeric;
  v_iva_compra numeric := 0;
  v_calc_items jsonb := '[]'::jsonb;
  v_cat text;
  v_desc text;
  v_opcion uuid;
begin
  perform public.va_claves(v_datos, array['referencia', 'cliente', 'fecha', 'margen_objetivo', 'traslado_costo', 'traslado_cobro',
    'instalacion_costo', 'instalacion_cobro', 'precio_final', 'notas', 'items', 'iva_venta', 'cotizacion_id', 'confirmar_cotizacion_anterior']);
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
  v_iva_venta := coalesce(public.va_bool(v_datos, 'iva_venta'), false);
  v_cot_pedida := public.va_uuid(v_datos, 'cotizacion_id');
  v_confirmar := coalesce(public.va_bool(v_datos, 'confirmar_cotizacion_anterior'), false);

  -- 1) Importes de cada línea, en su moneda (los mismos códigos de error que va_calcular).
  v_items := coalesce(nullif(v_datos -> 'items', 'null'::jsonb), '[]'::jsonb);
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
    v_nuevo := it ? 'importe_base' or it ? 'moneda' or it ? 'iva_compra';
    if v_nuevo then
      if it ? 'costo_unitario' then
        raise exception 'datos_invalidos:items[%].costo_unitario', i using errcode = '22023';
      end if;
      begin
        v_moneda := public.va_moneda(it, 'moneda');
      exception when sqlstate '22023' then
        v_moneda := null;
      end;
      if v_moneda is null then
        raise exception 'datos_invalidos:items[%].moneda', i using errcode = '22023';
      end if;
      begin
        v_base := public.va_importe(it, 'importe_base', 0, c_max);
      exception when sqlstate '22023' then
        v_base := null;
      end;
      if v_base is null then
        raise exception 'datos_invalidos:items[%].importe_base', i using errcode = '22023';
      end if;
      begin
        v_iva := public.va_bool(it, 'iva_compra');
      exception when sqlstate '22023' then
        v_iva := null;
      end;
      if v_iva is null then
        raise exception 'datos_invalidos:items[%].iva_compra', i using errcode = '22023';
      end if;
    else
      begin
        v_base := public.va_importe(it, 'costo_unitario', 0, c_max);
      exception when sqlstate '22023' then
        v_base := null;
      end;
      if v_base is null then
        raise exception 'datos_invalidos:items[%].costo_unitario', i using errcode = '22023';
      end if;
      v_moneda := 'ARS';
      v_iva := false;
    end if;
    if public.va_con_iva_compra(v_base, v_iva) > c_max then
      raise exception 'datos_invalidos:items[%].importe_base', i using errcode = '22023';
    end if;
    v_hay_usd := v_hay_usd or v_moneda = 'USD';
    v_cants := v_cants || v_cant;
    v_monedas := v_monedas || v_moneda;
    v_bases := v_bases || v_base;
    v_ivas := v_ivas || v_iva;
  end loop;

  -- 2) Alta (idempotente por clave) o edición (estado y versión).
  if p_id is null then
    if p_clave is null then
      raise exception 'datos_invalidos:clave' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('va_presupuesto:' || p_clave::text, 0));
    select * into pr from public.va_presupuestos where clave = p_clave;
    if found then
      return public.va_presupuesto_json(pr.id) || jsonb_build_object('repetida', true);
    end if;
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
  end if;

  -- 3) La cotización común de las líneas en dólares.
  v_cot_id := pr.cotizacion_id;
  v_cot := pr.cotizacion_usd;
  v_cot_anterior := coalesce(pr.cotizacion_anterior, false);
  if v_hay_usd and v_cot_pedida is not null and v_cot_pedida is distinct from pr.cotizacion_id then
    select * into cot from public.va_cotizaciones where id = v_cot_pedida;
    if not found then
      raise exception 'datos_invalidos:cotizacion_id' using errcode = '22023';
    end if;
    if cot.consultada_en < now() - interval '15 minutes' and not v_confirmar then
      raise exception 'cotizacion_no_vigente' using errcode = '55000';
    end if;
    v_cot_id := cot.id;
    v_cot := cot.venta;
    v_cot_anterior := cot.consultada_en < now() - interval '15 minutes';
  end if;
  if v_hay_usd and v_cot is null then
    raise exception 'cotizacion_requerida' using errcode = '55000';
  end if;

  -- 4) Costo en pesos de cada línea y el cálculo del presupuesto.
  for i in 1 .. coalesce(array_length(v_cants, 1), 0) loop
    v_costo_moneda := public.va_con_iva_compra(v_bases[i], v_ivas[i]);
    if v_monedas[i] = 'USD' then
      v_costo := public.va_a_pesos(v_costo_moneda, v_cot);
      v_base_pesos := public.va_a_pesos(v_bases[i], v_cot);
    else
      v_costo := v_costo_moneda;
      v_base_pesos := v_bases[i];
    end if;
    if v_costo > c_max then
      raise exception 'datos_invalidos:items[%].importe_base', i using errcode = '22023';
    end if;
    v_costos := v_costos || v_costo;
    v_iva_compra := v_iva_compra + v_cants[i] * (v_costo - v_base_pesos);
    v_calc_items := v_calc_items || jsonb_build_array(jsonb_build_object('cantidad', v_cants[i], 'costo_unitario', v_costo));
  end loop;
  v_calc := public.va_calcular((v_datos - 'items' - 'cotizacion_id' - 'confirmar_cotizacion_anterior') || jsonb_build_object('items', v_calc_items));

  -- 5) Textos de las líneas (las mismas reglas de antes).
  i := 0;
  for it in select value from jsonb_array_elements(v_items) loop
    i := i + 1;
    begin
      perform public.va_claves(it, array['categoria', 'opcion_id', 'descripcion', 'cantidad', 'costo_unitario', 'moneda', 'importe_base', 'iva_compra']);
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
  end loop;

  -- 6) Guardar.
  if p_id is null then
    insert into public.va_presupuestos (clave, referencia, cliente, fecha, margen_objetivo, traslado_costo, traslado_cobro,
      instalacion_costo, instalacion_cobro, precio_final, notas, costo_total, precio_objetivo, precio_total,
      iva_venta, iva_compra_total, cotizacion_id, cotizacion_usd, cotizacion_anterior)
    values (p_clave, v_ref, v_cliente, v_fecha, public.va_margen(v_datos, 'margen_objetivo'),
      public.va_importe(v_datos, 'traslado_costo', 0, 9999999999.99), public.va_importe(v_datos, 'traslado_cobro', 0, 9999999999.99),
      public.va_importe(v_datos, 'instalacion_costo', 0, 9999999999.99), public.va_importe(v_datos, 'instalacion_cobro', 0, 9999999999.99),
      public.va_importe(v_datos, 'precio_final', 0.01, 9999999999.99), v_notas,
      (v_calc ->> 'costo_total')::numeric, (v_calc ->> 'precio_objetivo')::numeric, (v_calc ->> 'precio_total')::numeric,
      v_iva_venta, round(v_iva_compra, 2), v_cot_id, v_cot, v_cot_anterior)
    returning * into pr;
  else
    delete from public.va_presupuesto_items where presupuesto_id = pr.id;
    update public.va_presupuestos set referencia = v_ref, cliente = v_cliente, fecha = v_fecha,
      margen_objetivo = public.va_margen(v_datos, 'margen_objetivo'),
      traslado_costo = public.va_importe(v_datos, 'traslado_costo', 0, 9999999999.99),
      traslado_cobro = public.va_importe(v_datos, 'traslado_cobro', 0, 9999999999.99),
      instalacion_costo = public.va_importe(v_datos, 'instalacion_costo', 0, 9999999999.99),
      instalacion_cobro = public.va_importe(v_datos, 'instalacion_cobro', 0, 9999999999.99),
      precio_final = public.va_importe(v_datos, 'precio_final', 0.01, 9999999999.99), notas = v_notas,
      costo_total = (v_calc ->> 'costo_total')::numeric, precio_objetivo = (v_calc ->> 'precio_objetivo')::numeric,
      precio_total = (v_calc ->> 'precio_total')::numeric, iva_venta = v_iva_venta, iva_compra_total = round(v_iva_compra, 2),
      cotizacion_id = v_cot_id, cotizacion_usd = v_cot, cotizacion_anterior = v_cot_anterior,
      version = version + 1, actualizado_en = now()
    where id = pr.id returning * into pr;
  end if;

  i := 0;
  for it in select value from jsonb_array_elements(v_items) loop
    i := i + 1;
    insert into public.va_presupuesto_items (presupuesto_id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario,
      moneda, importe_base, iva_compra)
    values (pr.id, i, public.va_texto(it, 'categoria', 60), public.va_uuid(it, 'opcion_id'), public.va_texto(it, 'descripcion', 120),
      v_cants[i], v_costos[i], v_monedas[i], v_bases[i], v_ivas[i]);
  end loop;
  return public.va_presupuesto_json(pr.id);
end
$fn$;

-- Duplicar copia también la moneda, la base y el IVA de cada línea, el IVA de venta y la
-- cotización fijada (la copia no toma el dólar de hoy: se actualiza a mano, como cualquier otro).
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
      'margen_objetivo', pr.margen_objetivo, 'precio_final', null, 'iva_venta', pr.iva_venta));
    insert into public.va_presupuestos (clave, referencia, cliente, fecha, margen_objetivo, traslado_costo, traslado_cobro,
      instalacion_costo, instalacion_cobro, precio_final, notas, duplicado_de, costo_total, precio_objetivo, precio_total,
      iva_venta, iva_compra_total, cotizacion_id, cotizacion_usd, cotizacion_anterior)
    values (p_clave, left('Copia de ' || pr.referencia, 120), pr.cliente, public.va_hoy(), pr.margen_objetivo, pr.traslado_costo,
      pr.traslado_cobro, pr.instalacion_costo, pr.instalacion_cobro, null, pr.notas, pr.id,
      (v_calc ->> 'costo_total')::numeric, (v_calc ->> 'precio_objetivo')::numeric, (v_calc ->> 'precio_total')::numeric,
      pr.iva_venta, pr.iva_compra_total, pr.cotizacion_id, pr.cotizacion_usd, pr.cotizacion_anterior)
    returning * into nuevo;
    insert into public.va_presupuesto_items (presupuesto_id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario,
      moneda, importe_base, iva_compra)
    select nuevo.id, orden, categoria, opcion_id, descripcion, cantidad, costo_unitario, moneda, importe_base, iva_compra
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

-- ── 7. RPC: venta ──────────────────────────────────────────────────────────
-- importe_acordado es la venta SIN IVA. iva_venta (opcional) agrega el 21 %; sin él, el del
-- presupuesto. Los cobros iniciales van contra el total al cliente. Copia del presupuesto la
-- cotización y el IVA de compra estimado, además de lo que ya copiaba.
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
  v_iva_venta boolean;
  v_total numeric;
  v_finalizar boolean;
  v_cobrado numeric;
  v_costos numeric;
begin
  perform public.va_claves(v_datos, array['fecha', 'importe_acordado', 'notas', 'finalizar', 'ingresos', 'costos', 'iva_venta']);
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
  v_iva_venta := coalesce(public.va_bool(v_datos, 'iva_venta'), pr.iva_venta);
  v_total := v_importe + case when v_iva_venta then public.va_iva_venta(v_importe) else 0 end;
  if v_total > 9999999999.99 then
    raise exception 'fuera_de_rango:total_cliente' using errcode = '22003';
  end if;
  v_finalizar := coalesce(public.va_bool(v_datos, 'finalizar'), false);

  insert into public.va_operaciones (clave, tipo, nombre, cliente, fecha, importe_acordado, costo_estimado, presupuesto_id,
    precio_objetivo, precio_final, margen_objetivo, notas, iva_venta, iva_compra_estimado, cotizacion_id, cotizacion_usd)
  values (p_clave, 'venta', pr.referencia, pr.cliente, v_fecha, v_importe, pr.costo_total, pr.id, pr.precio_objetivo, pr.precio_final,
    pr.margen_objetivo, v_notas, v_iva_venta, pr.iva_compra_total, pr.cotizacion_id, pr.cotizacion_usd)
  returning * into op;
  v_cobrado := public.va_movimientos_alta(op.id, v_datos -> 'ingresos', 'ingreso', 'ingresos');
  v_costos := public.va_movimientos_alta(op.id, v_datos -> 'costos', 'costo', 'costos');
  if v_cobrado > v_total then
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

-- ── 8. RPC: gestión de una operación ───────────────────────────────────────
-- Venta: además, iva_venta (agregar o quitar el IVA de venta) mientras está en curso y SIN cobros
-- vigentes (iva_con_cobros; el trigger va_operacion_bloqueo lo repite). El total al cliente nunca
-- puede quedar por debajo de lo cobrado. Quitar el IVA no es un ajuste del importe acordado (la
-- venta sin IVA no cambia): no pide motivo. Con el mismo IVA, el importe acordado se sigue
-- ajustando (con motivo si baja): los cobros no cambian; su parte de IVA se recalcula con el total.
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
  v_iva_venta boolean;
  v_total numeric;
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
      perform public.va_claves(v_datos, array['nombre', 'cliente', 'fecha', 'notas', 'importe_acordado', 'motivo_ajuste', 'iva_venta']);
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
    v_iva_venta := op.iva_venta;
    if v_datos ? 'iva_venta' then
      v_iva_venta := public.va_bool(v_datos, 'iva_venta');
      if v_iva_venta is null then
        raise exception 'datos_invalidos:iva_venta' using errcode = '22023';
      end if;
    end if;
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
    if (v_nombre, v_cliente, v_fecha, v_notas, v_importe, v_lugar, v_sim, v_estimado, v_iva_venta)
       is not distinct from (op.nombre, op.cliente, op.fecha, op.notas, op.importe_acordado, op.lugar, op.simuladores, op.costo_estimado, op.iva_venta) then
      raise exception 'sin_cambio' using errcode = '55000';
    end if;
    if v_iva_venta <> op.iva_venta and exists (
         select 1 from public.va_movimientos where operacion_id = op.id and tipo = 'ingreso' and anulado_en is null) then
      raise exception 'iva_con_cobros' using errcode = '55000';
    end if;
    v_total := v_importe + case when v_iva_venta then public.va_iva_venta(v_importe) else 0 end;
    if v_total > 9999999999.99 then
      raise exception 'fuera_de_rango:total_cliente' using errcode = '22003';
    end if;
    if v_importe <> op.importe_acordado or v_iva_venta <> op.iva_venta then
      select coalesce(sum(importe), 0) into v_cobrado from public.va_movimientos
      where operacion_id = op.id and tipo = 'ingreso' and anulado_en is null;
      if v_total < v_cobrado then
        raise exception 'acordado_menor_que_cobrado' using errcode = '55000';
      end if;
    end if;
    if v_importe <> op.importe_acordado then
      if v_importe < op.importe_acordado and v_motivo is null then
        raise exception 'datos_invalidos:motivo_ajuste' using errcode = '22023';
      end if;
      insert into public.va_importe_ajustes (operacion_id, importe_anterior, importe_nuevo, motivo)
      values (op.id, op.importe_acordado, v_importe, v_motivo);
    end if;
    update public.va_operaciones set nombre = v_nombre, cliente = v_cliente, fecha = v_fecha, notas = v_notas, importe_acordado = v_importe,
      lugar = v_lugar, simuladores = v_sim, costo_estimado = v_estimado, iva_venta = v_iva_venta, version = version + 1, actualizado_en = now()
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

-- ── 9. RPC: ingresos y costos (los cobros, contra el total al cliente) ─────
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
  if v_tipo = 'ingreso' and v_suma + v_importe > op.total_cliente then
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
  if m.tipo = 'ingreso' and v_suma + v_importe > op.total_cliente then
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

-- ── 10. Permisos ───────────────────────────────────────────────────────────
alter table public.va_cotizaciones enable row level security;
revoke all on table public.va_cotizaciones from public, anon, authenticated, service_role;
grant select on table public.va_cotizaciones to service_role;
-- Las columnas nuevas de las tablas existentes heredan sus permisos (service_role solo lee).

revoke all on function public.va_moneda(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.va_con_iva_compra(numeric, boolean) from public, anon, authenticated, service_role;
revoke all on function public.va_a_pesos(numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function public.va_iva_venta(numeric) from public, anon, authenticated, service_role;
revoke all on function public.va_cobro_iva(numeric, numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function public.va_cotizacion_inmutable() from public, anon, authenticated, service_role;
-- Las reemplazadas conservan sus permisos (create or replace no los cambia); se repiten por las dudas.
revoke all on function public.va_calcular(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_cifras(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_presupuesto_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.va_presupuesto_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_bloqueo() from public, anon, authenticated, service_role;
revoke all on function public.va_operacion_verificar() from public, anon, authenticated, service_role;

revoke all on function public.va_cotizacion_registrar(jsonb) from public, anon, authenticated;
revoke all on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_presupuesto_estado(uuid, integer, text, uuid) from public, anon, authenticated;
revoke all on function public.va_venta_registrar(uuid, uuid, integer, jsonb) from public, anon, authenticated;
revoke all on function public.va_operacion_gestionar(uuid, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.va_movimiento_registrar(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.va_movimiento_corregir(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.va_cotizacion_registrar(jsonb) to service_role;
grant execute on function public.va_catalogo_gestionar(text, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_guardar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_presupuesto_estado(uuid, integer, text, uuid) to service_role;
grant execute on function public.va_venta_registrar(uuid, uuid, integer, jsonb) to service_role;
grant execute on function public.va_operacion_gestionar(uuid, integer, text, jsonb) to service_role;
grant execute on function public.va_movimiento_registrar(uuid, uuid, jsonb) to service_role;
grant execute on function public.va_movimiento_corregir(uuid, uuid, jsonb) to service_role;

-- ── 11. Obligatorios y restricciones (al final: después de reemplazar todas las RPC) ──────
-- Hasta acá la app publicada pudo seguir guardando con las RPC anteriores (si la migración se
-- aplicó por tramos con la app en uso). Lo que haya guardado así queda como lo existente: en pesos,
-- sin IVA agregado y con base = su costo. Una opción en pesos sin IVA cuyo costo cambió con la RPC
-- anterior realinea su base con ese costo (la RPC nueva nunca deja base ≠ costo sin IVA).
update public.va_opciones set importe_base = costo
where importe_base is null or (moneda = 'ARS' and not iva_compra and importe_base <> costo);
do $do$
begin
  if exists (select 1 from public.va_presupuesto_items where importe_base is null) then
    alter table public.va_presupuesto_items disable trigger va_items_bloqueo;
    update public.va_presupuesto_items set importe_base = costo_unitario where importe_base is null;
    alter table public.va_presupuesto_items enable trigger va_items_bloqueo;
  end if;
end
$do$;
alter table public.va_opciones alter column importe_base set not null;
alter table public.va_presupuesto_items alter column importe_base set not null;

-- Restricciones nuevas (se agregan una sola vez; validan también las filas existentes).
do $do$
declare
  r record;
begin
  for r in select * from (values
    ('va_opciones', 'va_opciones_moneda_chk', 'check (moneda in (''ARS'', ''USD''))'),
    ('va_opciones', 'va_opciones_base_chk', 'check (importe_base >= 0)'),
    ('va_opciones', 'va_opciones_costo_iva_chk', 'check (costo = case when iva_compra then round(importe_base * 1.21, 2) else importe_base end)'),
    ('va_presupuesto_items', 'va_presupuesto_items_moneda_chk', 'check (moneda in (''ARS'', ''USD''))'),
    ('va_presupuesto_items', 'va_presupuesto_items_base_chk', 'check (importe_base >= 0)'),
    ('va_presupuesto_items', 'va_presupuesto_items_pesos_chk',
      'check (moneda = ''USD'' or costo_unitario = case when iva_compra then round(importe_base * 1.21, 2) else importe_base end)'),
    ('va_presupuestos', 'va_presupuestos_iva_compra_chk', 'check (iva_compra_total >= 0 and iva_compra_total <= costo_total)'),
    ('va_presupuestos', 'va_presupuestos_cotizacion_chk',
      'check ((cotizacion_id is null) = (cotizacion_usd is null) and (cotizacion_usd is null or cotizacion_usd > 0) and (cotizacion_id is not null or not cotizacion_anterior))'),
    ('va_operaciones', 'va_operaciones_iva_compra_chk', 'check (iva_compra_estimado >= 0 and (costo_estimado is null or iva_compra_estimado <= costo_estimado))'),
    ('va_operaciones', 'va_operaciones_cotizacion_chk', 'check ((cotizacion_id is null) = (cotizacion_usd is null) and (cotizacion_usd is null or cotizacion_usd > 0))'),
    ('va_operaciones', 'va_operaciones_alquiler_iva_chk', 'check (tipo = ''venta'' or (not iva_venta and cotizacion_id is null and iva_compra_estimado = 0))')
  ) as t(tabla, nombre, definicion) loop
    if not exists (select 1 from pg_constraint where conrelid = ('public.' || r.tabla)::regclass and conname = r.nombre) then
      execute format('alter table public.%I add constraint %I %s', r.tabla, r.nombre, r.definicion);
    end if;
  end loop;
end
$do$;
