-- FONDO — Corrección 0010: registrar_jefe contra el esquema real.
-- La 0008 asumía organizaciones sin slug y perfiles con email/activo,
-- pero el esquema real tiene organizaciones.slug NOT NULL sin default
-- y perfiles con nombre/estado (sin email ni activo). Todo registro de
-- jefe nuevo fallaba. También listar_codigos_activacion leía
-- perfiles.email y devolvía varchar donde se declaró text.
-- Ejecutar después de 0009, una sola vez, en Supabase SQL Editor.
-- Ya aplicada y probada en fondo-prod el 2026-12-12 con datos falsos
-- y rollback (registro, activación, invitación, operaciones, órdenes).

begin;

create or replace function public.registrar_jefe(p_nombre_fondo text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_nombre text := trim(coalesce(p_nombre_fondo, ''));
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
  if exists (select 1 from public.perfiles where id = v_uid) then
    raise exception 'YA_TIENE_FONDO' using errcode = 'P0001';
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
  insert into public.perfiles (id, org_id, rol, nombre, estado)
  values (v_uid, v_org_id, 'jefe',
          coalesce(nullif(split_part(coalesce(v_email, ''), '@', 1), ''), 'Jefe'),
          'activo');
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

create or replace function public.mi_estado_activacion()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_org_id uuid;
  v_activado boolean;
  v_creada_en timestamptz;
  v_dias integer;
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '42501';
  end if;
  select p.org_id, o.activado, o.creada_en
  into v_org_id, v_activado, v_creada_en
  from public.perfiles p
  join public.organizaciones o on o.id = p.org_id
  where p.id = v_uid and p.rol = 'jefe' and p.estado = 'activo';
  if v_org_id is null then
    return jsonb_build_object('ok', false, 'motivo', 'SIN_FONDO');
  end if;
  if v_activado then
    return jsonb_build_object('ok', true, 'activado', true, 'org_id', v_org_id);
  end if;
  if now() > v_creada_en + interval '7 days' then
    perform public.purgar_organizacion(v_org_id);
    return jsonb_build_object('ok', false, 'activado', false,
                              'motivo', 'EXPIRADO_ELIMINADO');
  end if;
  v_dias := greatest(0, 7 - floor(extract(epoch from (now() - v_creada_en)) / 86400)::integer);
  return jsonb_build_object('ok', true, 'activado', false,
                            'org_id', v_org_id, 'dias_restantes', v_dias);
end;
$$;

create or replace function public.canjear_codigo_activacion(p_codigo text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_org_id uuid;
  v_activado boolean;
  v_act public.activaciones_jefe;
begin
  if v_uid is null then
    raise exception 'NO_AUTENTICADO' using errcode = '42501';
  end if;
  select p.org_id, o.activado into v_org_id, v_activado
  from public.perfiles p
  join public.organizaciones o on o.id = p.org_id
  where p.id = v_uid and p.rol = 'jefe' and p.estado = 'activo';
  if v_org_id is null then
    raise exception 'SIN_FONDO' using errcode = 'P0001';
  end if;
  if v_activado then
    return jsonb_build_object('ok', true, 'activado', true, 'ya_estaba', true);
  end if;
  select * into v_act from public.activaciones_jefe
  where org_id = v_org_id for update;
  if not found then
    raise exception 'SIN_CODIGO' using errcode = 'P0001';
  end if;
  if v_act.estado = 'usada' then
    return jsonb_build_object('ok', true, 'activado', true, 'ya_estaba', true);
  end if;
  if upper(trim(coalesce(p_codigo, ''))) <> v_act.codigo then
    raise exception 'CODIGO_INVALIDO' using errcode = 'P0001';
  end if;
  update public.organizaciones set activado = true, activado_en = now()
  where id = v_org_id;
  update public.activaciones_jefe
  set estado = 'usada', activada_en = now(), actualizado_en = now()
  where id = v_act.id;
  return jsonb_build_object('ok', true, 'activado', true, 'ya_estaba', false);
end;
$$;

create or replace function public.listar_codigos_activacion()
returns table (org_id uuid, fondo text, email text, codigo text,
               estado text, creada_en timestamptz, dias_restantes integer)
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
  select a.org_id, o.nombre, u.email::text, a.codigo, a.estado, a.creada_en,
         greatest(0, 7 - floor(extract(epoch from (now() - o.creada_en)) / 86400)::integer)
  from public.activaciones_jefe a
  join public.organizaciones o on o.id = a.org_id
  join auth.users u on u.id = a.user_id
  order by a.seq desc;
end;
$$;

revoke all on function public.registrar_jefe(text) from public, anon;
grant execute on function public.registrar_jefe(text) to authenticated;
revoke all on function public.mi_estado_activacion() from public, anon;
grant execute on function public.mi_estado_activacion() to authenticated;
revoke all on function public.canjear_codigo_activacion(text) from public, anon;
grant execute on function public.canjear_codigo_activacion(text) to authenticated;
revoke all on function public.listar_codigos_activacion() from public, anon;
grant execute on function public.listar_codigos_activacion() to authenticated;

commit;
