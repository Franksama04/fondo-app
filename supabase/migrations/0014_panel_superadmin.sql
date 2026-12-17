-- FONDO — Migración 0014: panel del administrador del sistema.
-- Pedido de Frank (2026-12-17): su panel debe mostrar SOLO la gestión
-- de registros/activación, organizado por persona: nombre, teléfono,
-- correo, fondo y código de activación, separando ACTIVADOS (pagaron)
-- de NO activados (sin pagar). Él entrega el código cuando le pagan
-- físicamente, así que el código solo lo ve el platform_admin.
--
-- 1) registrar_jefe gana p_telefono (default null): el teléfono del
--    jefe se guarda en perfiles.telefono (la columna ya existe desde
--    0001). En la app es OBLIGATORIO para registros nuevos; en la base
--    es opcional para no romper cuentas viejas sin teléfono ni la
--    recuperación de una cuenta cuyo fondo no se creó (app vieja en
--    caché llama solo con p_nombre y sigue funcionando). Si viene,
--    se normaliza (acepta +53/espacios) y debe ser móvil cubano de
--    8 dígitos empezando por 5; si no, TELEFONO_INVALIDO.
--    El perfil guarda el nombre del registro (antes guardaba el
--    prefijo del correo). Si el perfil de jefe ya existe, la llamada
--    es idempotente: devuelve el fondo existente y completa el
--    teléfono si faltaba (recuperación sin problemitas).
-- 2) listar_registros_jefe(): SOLO platform_admin. Devuelve TODOS
--    los jefes registrados (también los activados y los anteriores
--    a la 0008 sin fila de código) con nombre, teléfono, correo,
--    fondo, código, estado, fechas y días restantes si pendiente.
--    listar_codigos_activacion queda como estaba, por compatibilidad.
-- Ejecutar después de 0013, una sola vez, en Supabase -> SQL Editor,
-- pegando este archivo completo sin editarlo a mano.

begin;

-- La firma vieja registrar_jefe(text) se borra para que PostgREST no
-- tenga ambigüedad; la llamada vieja con p_nombre sigue resolviendo
-- contra la nueva gracias al default de p_telefono.
drop function if exists public.registrar_jefe(text);

create function public.registrar_jefe(p_nombre text, p_telefono text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_nombre text := trim(coalesce(p_nombre, ''));
  v_telefono text := nullif(regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g'), '');
  v_perfil public.perfiles;
  v_org_id uuid;
  v_codigo text;
  v_slug text;
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '42501';
  end if;
  if length(v_nombre) < 2 or length(v_nombre) > 80 then
    raise exception 'NOMBRE_INVALIDO' using errcode = 'P0001';
  end if;
  -- Normalizar móvil cubano: +53 5XXX XXXX -> 5XXXXXXX.
  if v_telefono is not null then
    if length(v_telefono) = 10 and left(v_telefono, 2) = '53' then
      v_telefono := substr(v_telefono, 3);
    end if;
    if v_telefono !~ '^5[0-9]{7}$' then
      raise exception 'TELEFONO_INVALIDO' using errcode = 'P0001';
    end if;
  end if;

  select * into v_perfil from public.perfiles where id = v_uid;
  if found then
    if v_perfil.rol <> 'jefe' then
      raise exception 'YA_TIENE_FONDO' using errcode = 'P0001';
    end if;
    -- Idempotente (recuperación): completar el teléfono si faltaba.
    if v_telefono is not null and v_perfil.telefono is distinct from v_telefono then
      update public.perfiles set telefono = v_telefono where id = v_uid;
    end if;
    return jsonb_build_object(
      'ok', true,
      'org_id', v_perfil.org_id,
      'activado', coalesce((select activado from public.organizaciones
                              where id = v_perfil.org_id), false),
      'ya_existia', true
    );
  end if;

  select email into v_email from auth.users where id = v_uid;
  loop
    v_slug := trim(both '-' from regexp_replace(lower(v_nombre), '[^a-z0-9]+', '-', 'g'))
      || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
    exit when not exists (select 1 from public.organizaciones where slug = v_slug);
  end loop;
  insert into public.organizaciones (nombre, slug, activado)
  values (v_nombre, v_slug, false)
  returning id into v_org_id;
  insert into public.perfiles (id, org_id, rol, nombre, telefono, estado)
  values (v_uid, v_org_id, 'jefe', v_nombre, v_telefono, 'activo');
  insert into public.monedas (org_id, codigo, nombre, simbolo, decimales, es_base, activa)
  values
    (v_org_id, 'CUP', 'Peso cubano', '$', 2, true, true),
    (v_org_id, 'USD', 'Dólar estadounidense', '$', 2, false, true),
    (v_org_id, 'EUR', 'Euro', '€', 2, false, true)
  on conflict (org_id, codigo) do nothing;
  insert into public.cuentas (org_id, moneda_id, tipo, trabajador_id, nombre)
  select v_org_id, m.id, 'central', null, 'Central ' || m.codigo
  from public.monedas m
  where m.org_id = v_org_id and m.codigo in ('CUP', 'USD', 'EUR');
  loop
    select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
                             1 + floor(random() * 32)::integer, 1), '')
    into v_codigo from generate_series(1, 8);
    exit when not exists (select 1 from public.activaciones_jefe where codigo = v_codigo);
  end loop;
  insert into public.activaciones_jefe (org_id, user_id, codigo)
  values (v_org_id, v_uid, v_codigo);
  return jsonb_build_object('ok', true, 'org_id', v_org_id,
                            'activado', false, 'dias_para_activar', 7);
end;
$$;

revoke all on function public.registrar_jefe(text, text) from public, anon;
grant execute on function public.registrar_jefe(text, text) to authenticated;

create or replace function public.listar_registros_jefe()
returns table (
  org_id uuid,
  nombre text,
  telefono text,
  email text,
  fondo text,
  codigo text,
  estado text,
  activado boolean,
  registrada_en timestamptz,
  activada_en timestamptz,
  dias_restantes integer
)
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
  return query
  select
    o.id,
    p.nombre,
    p.telefono,
    u.email::text,
    o.nombre,
    a.codigo,
    case when o.activado then 'activado' else 'pendiente' end,
    o.activado,
    o.creada_en,
    coalesce(a.activada_en, o.activado_en),
    case when o.activado then null
         else greatest(0, 7 - floor(extract(epoch from (now() - o.creada_en)) / 86400)::integer)
    end
  from public.perfiles p
  join public.organizaciones o on o.id = p.org_id
  join auth.users u on u.id = p.id
  left join public.activaciones_jefe a on a.org_id = o.id
  where p.rol = 'jefe'
  order by o.activado asc, o.creada_en desc;
end;
$$;

revoke all on function public.listar_registros_jefe() from public, anon;
grant execute on function public.listar_registros_jefe() to authenticated;

commit;

notify pgrst, 'reload schema';
