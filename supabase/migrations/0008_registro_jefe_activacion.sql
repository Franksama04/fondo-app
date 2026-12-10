-- FONDO — Migración 0008: registro de jefe nuevo + modo lectura + código
-- de activación (opción B, aprobada por Frank 2026-12-10).
-- Ejecutar DESPUÉS de 0007_invitaciones.sql, en Supabase → SQL Editor,
-- una sola vez, y verificar con el SELECT del final.
-- No contiene secretos. Frank la ejecuta a mano después de revisarla.
--
-- Resumen:
-- 1. organizaciones.activado (false = modo lectura, true = modo completo).
--    Los fondos que ya existen (el de Frank) quedan activados.
-- 2. Tabla activaciones_jefe: UN código único por jefe nuevo, sin
--    vencimiento (de por vida mientras su registro exista). Nadie puede
--    leer los códigos por PostgREST: solo la RPC listar_codigos_activacion,
--    que exige ser platform_admin (Frank).
-- 3. registrar_jefe: el jefe se registra solo (correo + contraseña) y en
--    la misma llamada se crea su fondo con CUP/USD/EUR y cajas centrales
--    en 0, sin tasas de ejemplo. NO devuelve el código.
-- 4. mi_estado_activacion: dice si el fondo está activado y cuántos días
--    quedan. Si lleva más de 7 días sin activar, borra solo la
--    organización y el usuario Auth y devuelve expirado/eliminado.
-- 5. canjear_codigo_activacion: al pegar el código, el fondo pasa solo
--    de lectura a completo. purgar_jefes_sin_activar: limpieza de todos
--    los vencidos (para llamar desde un job diario; solo borra jefes sin
--    activar con más de 7 días, nada más).
-- 6. rpc_require_boss ahora exige fondo activado: un jefe en modo lectura
--    no puede crear invitaciones, mover caja, cambiar tasas, operar ni
--    crear órdenes aunque llame a las RPC directo. Leer (saldos, tasas)
--    sigue permitido: eso es el modo lectura.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Flag de activación en la organización
-- ---------------------------------------------------------------------------

alter table public.organizaciones
  add column if not exists activado boolean not null default false,
  add column if not exists activado_en timestamptz;

-- Los fondos que ya existen (Frank) quedan activados: no caen en lectura.
update public.organizaciones
set activado = true,
    activado_en = now()
where activado = false;

-- ---------------------------------------------------------------------------
-- 2. Tabla de códigos de activación (sin lectura directa por clientes)
-- ---------------------------------------------------------------------------

create table if not exists public.activaciones_jefe (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null unique references public.organizaciones(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  codigo text not null unique,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'usada')),
  creada_en timestamptz not null default now(),
  activada_en timestamptz,
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint activaciones_codigo_formato check (codigo ~ '^[A-HJ-NP-Z2-9]{8}$')
);

create or replace trigger activaciones_jefe_sync_seq
  before insert or update on public.activaciones_jefe
  for each row execute function public.tg_sync_seq();

alter table public.activaciones_jefe enable row level security;

-- Sin políticas para clientes: nadie lee esta tabla por PostgREST.
-- Solo las RPC security definer de abajo la tocan.
revoke all on public.activaciones_jefe from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Registrar jefe nuevo (authenticated, justo después de signUp)
-- ---------------------------------------------------------------------------

create or replace function public.registrar_jefe(
  p_nombre text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_nombre text := trim(coalesce(p_nombre, ''));
  v_org uuid;
  v_slug_base text;
  v_slug text;
  v_codigo text;
  v_alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_intento integer := 0;
  i integer;
  v_existente jsonb;
begin
  if v_user is null then
    raise exception 'SIN_SESION' using errcode = 'P0001';
  end if;
  if v_nombre = '' then
    raise exception 'NOMBRE_REQUERIDO' using errcode = 'P0001';
  end if;

  -- Idempotente: si el perfil ya existe, devolver su fondo sin crear otro.
  select jsonb_build_object(
    'ok', true,
    'org_id', p.org_id,
    'activado', o.activado,
    'duplicada', true
  )
  into v_existente
  from public.perfiles p
  join public.organizaciones o on o.id = p.org_id
  where p.id = v_user;

  if v_existente is not null then
    return v_existente;
  end if;

  select lower(email) into v_email
  from auth.users
  where id = v_user;

  if v_email is null then
    raise exception 'SIN_SESION' using errcode = 'P0001';
  end if;

  -- Slug único a partir del correo, sin datos personales legibles enteros.
  v_slug_base := 'fondo-' || regexp_replace(
    split_part(v_email, '@', 1), '[^a-z0-9]+', '-', 'g'
  );
  v_slug_base := trim(both '-' from left(v_slug_base, 24));
  if v_slug_base = '' or v_slug_base = 'fondo-' then
    v_slug_base := 'fondo-nuevo';
  end if;

  v_slug := v_slug_base;
  while exists (select 1 from public.organizaciones where slug = v_slug) loop
    v_slug := left(v_slug_base, 24) || '-' || substr(md5(gen_random_uuid()::text), 1, 6);
  end loop;

  insert into public.organizaciones (nombre, slug, activado)
  values ('Fondo ' || v_nombre, v_slug, false)
  returning id into v_org;

  insert into public.perfiles (id, org_id, rol, nombre, estado)
  values (v_user, v_org, 'jefe', v_nombre, 'activo');

  insert into public.monedas (org_id, codigo, nombre, simbolo, decimales, es_base)
  values
    (v_org, 'CUP', 'Peso cubano', '$', 2, true),
    (v_org, 'USD', 'Dólar estadounidense', 'US$', 2, false),
    (v_org, 'EUR', 'Euro', '€', 2, false)
  on conflict (org_id, codigo) do nothing;

  insert into public.cuentas (org_id, tipo, moneda_id, nombre)
  select v_org, 'central', m.id, 'Caja central ' || m.codigo
  from public.monedas m
  where m.org_id = v_org
  on conflict do nothing;

  -- Un código único, solo para esta persona, sin vencimiento.
  loop
    v_bytes := gen_random_bytes(8);
    v_codigo := '';
    for i in 1..8 loop
      v_codigo := v_codigo || substr(
        v_alfabeto,
        (get_byte(v_bytes, i - 1) % length(v_alfabeto)) + 1,
        1
      );
    end loop;

    exit when not exists (
      select 1 from public.activaciones_jefe where codigo = v_codigo
    );

    v_intento := v_intento + 1;
    if v_intento >= 50 then
      raise exception 'NO_SE_PUDO_GENERAR_CODIGO' using errcode = 'P0001';
    end if;
  end loop;

  insert into public.activaciones_jefe (org_id, user_id, codigo)
  values (v_org, v_user, v_codigo);

  perform public.rpc_auditar(
    v_org, v_user, 'registrar_jefe', 'organizaciones', v_org,
    jsonb_build_object('email', v_email)
  );

  -- OJO: el código NO se devuelve. Solo Frank lo ve (listar_codigos_activacion).
  return jsonb_build_object(
    'ok', true,
    'org_id', v_org,
    'activado', false,
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Estado de activación (y purga propia si venció la semana)
-- ---------------------------------------------------------------------------
-- OJO (bug encontrado en la validación PGlite 2026-12-10): borrar una
-- organización en cascada choca con el trigger de inmutabilidad de la
-- 0001: la fila de auditoría que crea registrar_jefe referencia a la org
-- (ON DELETE CASCADE) y a su perfil (actor_id, ON DELETE RESTRICT), y el
-- trigger auditoria_inmutable rechaza CUALQUIER delete de auditoria con
-- REGISTRO_INMUTABLE. Por eso la purga NO puede ser un simple
-- `delete from organizaciones`: primero hay que borrar las filas de
-- auditoría de esa org con los triggers de inmutabilidad desactivados
-- solo dentro de esta transacción, y reactivarlos antes de salir. Si algo
-- falla en medio, la transacción se aborta y el DISABLE se revierte solo.

create or replace function public.purgar_organizacion(p_org uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_jefes uuid[];
begin
  select array_agg(id) into v_jefes
  from public.perfiles
  where org_id = p_org and rol = 'jefe';

  begin
    alter table public.auditoria disable trigger auditoria_inmutable;
    alter table public.movimientos disable trigger movimientos_inmutables;
    alter table public.orden_eventos disable trigger orden_eventos_inmutables;

    -- Sin estas filas, el borrado de la org fallaría dos veces: por el
    -- trigger de inmutabilidad y por actor_id ON DELETE RESTRICT.
    delete from public.auditoria where org_id = p_org;

    delete from public.organizaciones where id = p_org;

    alter table public.auditoria enable trigger auditoria_inmutable;
    alter table public.movimientos enable trigger movimientos_inmutables;
    alter table public.orden_eventos enable trigger orden_eventos_inmutables;
  exception when others then
    alter table public.auditoria enable trigger auditoria_inmutable;
    alter table public.movimientos enable trigger movimientos_inmutables;
    alter table public.orden_eventos enable trigger orden_eventos_inmutables;
    raise;
  end;

  if v_jefes is not null then
    delete from auth.users where id = any(v_jefes);
  end if;
end;
$$;

create or replace function public.mi_estado_activacion()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.current_org_id();
  v_activado boolean;
  v_creada timestamptz;
  v_vence timestamptz;
begin
  if v_org is null then
    return jsonb_build_object('sin_perfil', true, 'activado', false);
  end if;

  select activado, creada_en into v_activado, v_creada
  from public.organizaciones
  where id = v_org;

  if v_activado is null then
    return jsonb_build_object('sin_perfil', true, 'activado', false);
  end if;

  v_vence := v_creada + interval '7 days';

  if v_activado then
    return jsonb_build_object(
      'activado', true,
      'creada_en', v_creada,
      'vence_en', v_vence,
      'dias_restantes', null,
      'expirado', false,
      'eliminado', false
    );
  end if;

  if v_vence <= now() then
    -- Más de una semana en lectura: borrar organización y usuario Auth
    -- (ver purgar_organizacion: primero la auditoría, por el trigger
    -- de inmutabilidad de la 0001).
    perform public.purgar_organizacion(v_org);

    return jsonb_build_object(
      'activado', false,
      'creada_en', v_creada,
      'vence_en', v_vence,
      'dias_restantes', 0,
      'expirado', true,
      'eliminado', true
    );
  end if;

  return jsonb_build_object(
    'activado', false,
    'creada_en', v_creada,
    'vence_en', v_vence,
    'dias_restantes', extract(epoch from (v_vence - now())) / 86400.0,
    'expirado', false,
    'eliminado', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Canjear el código de activación (pasa de lectura a completo, solo)
-- ---------------------------------------------------------------------------

create or replace function public.canjear_codigo_activacion(
  p_codigo text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_codigo text := upper(trim(coalesce(p_codigo, '')));
  v_activacion public.activaciones_jefe;
  v_activado boolean;
begin
  if v_codigo !~ '^[A-HJ-NP-Z2-9]{8}$' then
    raise exception 'CODIGO_INVALIDO' using errcode = 'P0001';
  end if;

  select activado into v_activado
  from public.organizaciones
  where id = v_org;

  if v_activado then
    raise exception 'YA_ACTIVADO' using errcode = 'P0001';
  end if;

  select * into v_activacion
  from public.activaciones_jefe
  where org_id = v_org
  for update;

  if v_activacion.id is null
     or v_activacion.estado <> 'pendiente'
     or v_activacion.codigo <> v_codigo then
    raise exception 'CODIGO_INVALIDO' using errcode = 'P0001';
  end if;

  update public.activaciones_jefe
  set estado = 'usada',
      activada_en = now(),
      actualizado_en = now()
  where id = v_activacion.id;

  update public.organizaciones
  set activado = true,
      activado_en = now(),
      actualizado_en = now()
  where id = v_org;

  perform public.rpc_auditar(
    v_org, auth.uid(), 'canjear_codigo_activacion', 'activaciones_jefe',
    v_activacion.id, jsonb_build_object('org_id', v_org)
  );

  return jsonb_build_object('ok', true, 'activado', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Lista de códigos pendientes (SOLO Frank, platform_admin)
-- ---------------------------------------------------------------------------

create or replace function public.listar_codigos_activacion()
returns table (
  org_id uuid,
  org_nombre text,
  jefe_email text,
  jefe_nombre text,
  codigo text,
  estado text,
  creada_en timestamptz,
  dias_restantes numeric
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'SOLO_ADMIN' using errcode = 'P0001';
  end if;

  return query
  select
    o.id,
    o.nombre,
    u.email,
    p.nombre,
    a.codigo,
    a.estado,
    a.creada_en,
    greatest(0, extract(epoch from ((a.creada_en + interval '7 days') - now())) / 86400.0)
  from public.activaciones_jefe a
  join public.organizaciones o on o.id = a.org_id
  join public.perfiles p on p.id = a.user_id
  left join auth.users u on u.id = a.user_id
  where a.estado = 'pendiente'
    and o.activado = false
  order by a.creada_en asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Purga de todos los jefes vencidos (job diario; solo borra sin activar)
-- ---------------------------------------------------------------------------

create or replace function public.purgar_jefes_sin_activar()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org record;
  v_total integer := 0;
begin
  for v_org in
    select id
    from public.organizaciones
    where activado = false
      and creada_en < now() - interval '7 days'
  loop
    perform public.purgar_organizacion(v_org.id);
    v_total := v_total + 1;
  end loop;

  return jsonb_build_object('ok', true, 'eliminados', v_total);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Modo lectura también en el servidor: el jefe sin activar no puede
--    ejecutar ninguna acción de jefe, aunque llame a las RPC directo.
-- ---------------------------------------------------------------------------

create or replace function public.rpc_require_boss()
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
begin
  if not public.is_boss() then
    raise exception 'SOLO_JEFE' using errcode = 'P0001';
  end if;

  v_org := public.current_org_id();
  if v_org is not null and exists (
    select 1 from public.organizaciones where id = v_org and activado = false
  ) then
    raise exception 'NO_ACTIVADO' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------

revoke all on function public.registrar_jefe(text) from public, anon;
revoke all on function public.purgar_organizacion(uuid) from public, anon, authenticated;
revoke all on function public.mi_estado_activacion() from public, anon;
revoke all on function public.canjear_codigo_activacion(text) from public, anon;
revoke all on function public.listar_codigos_activacion() from public, anon;
revoke all on function public.purgar_jefes_sin_activar() from public, anon;
revoke all on function public.rpc_require_boss() from public, anon, authenticated;

grant execute on function public.registrar_jefe(text) to authenticated, service_role;
grant execute on function public.mi_estado_activacion() to authenticated, service_role;
grant execute on function public.canjear_codigo_activacion(text) to authenticated, service_role;
grant execute on function public.listar_codigos_activacion() to authenticated, service_role;
grant execute on function public.purgar_jefes_sin_activar() to anon, authenticated, service_role;

commit;

-- Verificación (leer el resultado en el SQL Editor):
-- select id, nombre, slug, activado from public.organizaciones;
-- select count(*) as codigos_pendientes from public.activaciones_jefe;
-- Debe salir: el fondo de Frank activado = true, y 0 códigos pendientes
-- (los códigos solo aparecen cuando un jefe nuevo se registra).
