-- FONDO — Fase 7 real, rebanada 1: invitaciones de trabajadores
-- Ejecutar después de 0006_rpc_ordenes.sql, en Supabase → SQL Editor.
-- No contiene secretos. Frank la ejecuta a mano después de revisarla.

begin;

-- ---------------------------------------------------------------------------
-- 1. Invitaciones
-- ---------------------------------------------------------------------------
-- El trabajador activa su invitación con teléfono + código + PIN. El PIN se
-- guarda solo como hash bcrypt (pgcrypto), nunca en texto plano.

create table if not exists public.invitaciones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizaciones(id) on delete cascade,
  telefono text not null,
  nombre text not null,
  codigo text not null,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'usada', 'expirada')),
  expira_en timestamptz not null default (now() + interval '7 days'),
  usada_en timestamptz,
  pin_hash text,
  creada_por uuid not null references public.perfiles(id) on delete restrict,
  creada_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  seq bigint not null,
  constraint invitaciones_telefono_formato check (telefono ~ '^[0-9]{8}$'),
  constraint invitaciones_codigo_formato check (codigo ~ '^[A-HJ-NP-Z2-9]{6}$')
);

create unique index if not exists invitaciones_codigo_uidx
  on public.invitaciones (codigo);

create index if not exists invitaciones_org_telefono_idx
  on public.invitaciones (org_id, telefono, creada_en desc);

create index if not exists invitaciones_org_estado_idx
  on public.invitaciones (org_id, estado, expira_en);

create or replace trigger invitaciones_sync_seq
  before insert or update on public.invitaciones
  for each row execute function public.tg_sync_seq();

alter table public.invitaciones enable row level security;

-- Solo el jefe puede leer las invitaciones de su organización. Las escrituras
-- se hacen exclusivamente por las RPC de abajo.
drop policy if exists invitaciones_select on public.invitaciones;
create policy invitaciones_select on public.invitaciones
  for select to authenticated
  using (
    org_id = public.current_org_id()
    and public.is_boss()
  );

revoke all on public.invitaciones from anon, authenticated;
grant select on public.invitaciones to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Crear invitación (solo jefe)
-- ---------------------------------------------------------------------------

create or replace function public.crear_invitacion(
  p_telefono text,
  p_nombre text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_telefono text := trim(coalesce(p_telefono, ''));
  v_nombre text := trim(coalesce(p_nombre, ''));
  v_alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_codigo text;
  v_bytes bytea;
  v_intento integer := 0;
  i integer;
begin
  perform public.rpc_require_boss();

  if v_telefono !~ '^[0-9]{8}$' then
    raise exception 'TELEFONO_INVALIDO' using errcode = 'P0001';
  end if;
  if v_nombre = '' then
    raise exception 'NOMBRE_REQUERIDO' using errcode = 'P0001';
  end if;

  -- Deja marcadas como expiradas las invitaciones vencidas de la organización.
  update public.invitaciones
  set estado = 'expirada',
      actualizado_en = now()
  where org_id = v_org
    and estado = 'pendiente'
    and expira_en <= now();

  -- Alfabeto sin 0, O, 1, I para que el código se pueda dictar sin confusión.
  loop
    v_bytes := gen_random_bytes(6);
    v_codigo := '';

    for i in 1..6 loop
      v_codigo := v_codigo || substr(
        v_alfabeto,
        (get_byte(v_bytes, i - 1) % length(v_alfabeto)) + 1,
        1
      );
    end loop;

    exit when not exists (
      select 1 from public.invitaciones where codigo = v_codigo
    );

    v_intento := v_intento + 1;
    if v_intento >= 50 then
      raise exception 'NO_SE_PUDO_GENERAR_CODIGO' using errcode = 'P0001';
    end if;
  end loop;

  insert into public.invitaciones (
    org_id, telefono, nombre, codigo, estado, expira_en, creada_por
  ) values (
    v_org, v_telefono, v_nombre, v_codigo, 'pendiente',
    now() + interval '7 days', auth.uid()
  );

  perform public.rpc_auditar(
    v_org, auth.uid(), 'crear_invitacion', 'invitaciones', null,
    jsonb_build_object('telefono', v_telefono, 'nombre', v_nombre)
  );

  return v_codigo;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Canjear invitación (ejecutable por anon, antes de tener usuario)
-- ---------------------------------------------------------------------------

create or replace function public.canjear_invitacion(
  p_telefono text,
  p_codigo text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_telefono text := trim(coalesce(p_telefono, ''));
  v_codigo text := upper(trim(coalesce(p_codigo, '')));
  v_pin text := trim(coalesce(p_pin, ''));
  v_invitacion public.invitaciones;
begin
  if v_telefono !~ '^[0-9]{8}$'
     or v_codigo !~ '^[A-HJ-NP-Z2-9]{6}$'
     or v_pin !~ '^[0-9]{4}$' then
    raise exception 'INVITACION_INVALIDA' using errcode = 'P0001';
  end if;

  select * into v_invitacion
  from public.invitaciones
  where telefono = v_telefono
    and codigo = v_codigo
  for update;

  if v_invitacion.id is null
     or v_invitacion.estado <> 'pendiente'
     or v_invitacion.expira_en <= now() then
    raise exception 'INVITACION_INVALIDA' using errcode = 'P0001';
  end if;

  update public.invitaciones
  set pin_hash = crypt(v_pin, gen_salt('bf')),
      estado = 'usada',
      usada_en = now(),
      actualizado_en = now()
  where id = v_invitacion.id;

  return jsonb_build_object(
    'ok', true,
    'nombre', v_invitacion.nombre
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Completar perfil del trabajador (authenticated, tras crear su usuario)
-- ---------------------------------------------------------------------------

create or replace function public.completar_perfil_trabajador(
  p_telefono text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_telefono text := trim(coalesce(p_telefono, ''));
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_perfil public.perfiles;
  v_invitacion public.invitaciones;
  v_cajas integer := 0;
begin
  if v_uid is null then
    raise exception 'SIN_SESION' using errcode = 'P0001';
  end if;
  if v_telefono !~ '^[0-9]{8}$' then
    raise exception 'TELEFONO_INVALIDO' using errcode = 'P0001';
  end if;

  select * into v_perfil
  from public.perfiles
  where id = v_uid;

  if v_perfil.id is not null then
    return jsonb_build_object(
      'ok', true,
      'perfil_id', v_perfil.id,
      'org_id', v_perfil.org_id,
      'rol', v_perfil.rol,
      'nombre', v_perfil.nombre,
      'telefono', v_perfil.telefono,
      'duplicado', true
    );
  end if;

  -- El correo creado por Frank debe corresponder al teléfono de la invitación.
  if v_email <> '' and v_email <> ('t' || v_telefono || '@fondo.local') then
    raise exception 'TELEFONO_NO_COINCIDE' using errcode = 'P0001';
  end if;

  select * into v_invitacion
  from public.invitaciones
  where telefono = v_telefono
    and estado = 'usada'
    and usada_en is not null
  order by usada_en desc
  limit 1;

  if v_invitacion.id is null then
    raise exception 'INVITACION_NO_USADA' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.perfiles p
    where p.org_id = v_invitacion.org_id
      and p.telefono = v_telefono
  ) then
    raise exception 'TELEFONO_YA_REGISTRADO' using errcode = 'P0001';
  end if;

  insert into public.perfiles (
    id, org_id, rol, nombre, telefono, estado
  ) values (
    v_uid, v_invitacion.org_id, 'trabajador', v_invitacion.nombre,
    v_telefono, 'activo'
  )
  returning * into v_perfil;

  insert into public.cuentas (
    org_id, tipo, trabajador_id, moneda_id, nombre
  )
  select
    v_invitacion.org_id, 'trabajador', v_uid, m.id,
    v_invitacion.nombre || ' / ' || m.codigo
  from public.monedas m
  where m.org_id = v_invitacion.org_id
    and m.activa
  on conflict do nothing;

  get diagnostics v_cajas = row_count;

  perform public.rpc_auditar(
    v_invitacion.org_id, v_uid, 'completar_perfil_trabajador', 'perfiles', v_uid,
    jsonb_build_object(
      'telefono', v_telefono,
      'invitacion_id', v_invitacion.id,
      'cajas', v_cajas
    )
  );

  return jsonb_build_object(
    'ok', true,
    'perfil_id', v_perfil.id,
    'org_id', v_perfil.org_id,
    'rol', v_perfil.rol,
    'nombre', v_perfil.nombre,
    'telefono', v_perfil.telefono,
    'duplicado', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privilegios
-- ---------------------------------------------------------------------------

revoke all on function public.crear_invitacion(text, text) from public, anon, authenticated;
revoke all on function public.canjear_invitacion(text, text, text) from public, anon, authenticated;
revoke all on function public.completar_perfil_trabajador(text) from public, anon, authenticated;

grant execute on function public.canjear_invitacion(text, text, text) to anon, service_role;
grant execute on function public.crear_invitacion(text, text) to authenticated, service_role;
grant execute on function public.completar_perfil_trabajador(text) to authenticated, service_role;

commit;
