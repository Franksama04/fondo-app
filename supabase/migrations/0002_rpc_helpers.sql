-- FONDO — RPC Fase 2, parte 1: helpers y vista de saldos
-- Ejecutar después de 0001_esquema_rls.sql.

begin;

alter table public.solicitudes_fondo
  add column if not exists ocurrio_en timestamptz not null default now();

create or replace function public.rpc_require_org()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
begin
  v_org := public.current_org_id();
  if v_org is null then
    raise exception 'SIN_ORGANIZACION' using errcode = 'P0001';
  end if;
  return v_org;
end;
$$;

create or replace function public.rpc_require_boss()
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_boss() then
    raise exception 'SOLO_JEFE' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.rpc_require_trabajador(p_org uuid, p_trabajador uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_trabajador is null or not exists (
    select 1
    from public.perfiles p
    where p.id = p_trabajador
      and p.org_id = p_org
      and p.rol = 'trabajador'
      and p.estado = 'activo'
  ) then
    raise exception 'TRABAJADOR_INVALIDO' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.rpc_cuenta(p_org uuid, p_moneda uuid, p_trabajador uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_cuenta uuid;
begin
  select c.id into v_cuenta
  from public.cuentas c
  where c.org_id = p_org
    and c.moneda_id = p_moneda
    and c.activa
    and (
      (p_trabajador is null and c.tipo = 'central')
      or (
        p_trabajador is not null
        and c.tipo = 'trabajador'
        and c.trabajador_id = p_trabajador
      )
    );

  if v_cuenta is null then
    raise exception 'CUENTA_NO_EXISTE' using errcode = 'P0001';
  end if;
  return v_cuenta;
end;
$$;

create or replace function public.rpc_saldo(p_cuenta uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(sum(m.monto), 0)::bigint
  from public.movimientos m
  where m.cuenta_id = p_cuenta;
$$;

create or replace function public.rpc_lock_cuenta(p_cuenta uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform 1
  from public.cuentas
  where id = p_cuenta
  for update;
end;
$$;

create or replace function public.rpc_moneda(p_org uuid, p_moneda uuid)
returns public.monedas
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select *
  from public.monedas
  where id = p_moneda and org_id = p_org and activa;
$$;

create or replace function public.rpc_moneda_base(p_org uuid)
returns public.monedas
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select *
  from public.monedas
  where org_id = p_org and es_base and activa;
$$;

create or replace function public.rpc_resultado_operacion(p_id uuid, p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'ok', true,
    'operacion_id', o.id,
    'estado', o.estado,
    'total_cup', o.total_cup,
    'tasa', o.tasa_valor,
    'motivo_revision', o.motivo_revision,
    'duplicada', true
  )
  from public.operaciones o
  where o.id = p_id
    and o.org_id = p_org
    and (public.is_boss() or o.trabajador_id = auth.uid());
$$;

create or replace function public.rpc_auditar(
  p_org uuid,
  p_actor uuid,
  p_accion text,
  p_entidad text,
  p_entidad_id uuid,
  p_datos jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.auditoria (org_id, actor_id, accion, entidad, entidad_id, datos)
  values (p_org, p_actor, p_accion, p_entidad, p_entidad_id, coalesce(p_datos, '{}'::jsonb));
$$;

create or replace view public.v_saldos_cuenta
with (security_invoker = true)
as
select
  c.id as cuenta_id,
  c.org_id,
  c.tipo,
  c.trabajador_id,
  c.moneda_id,
  m.codigo as moneda_codigo,
  m.simbolo,
  m.decimales,
  c.nombre,
  coalesce(sum(mv.monto), 0)::bigint as saldo
from public.cuentas c
join public.monedas m on m.id = c.moneda_id
left join public.movimientos mv on mv.cuenta_id = c.id
group by
  c.id, c.org_id, c.tipo, c.trabajador_id,
  c.moneda_id, m.codigo, m.simbolo, m.decimales, c.nombre;

revoke all on function public.rpc_require_org() from public, anon, authenticated;
revoke all on function public.rpc_require_boss() from public, anon, authenticated;
revoke all on function public.rpc_require_trabajador(uuid, uuid) from public, anon, authenticated;
revoke all on function public.rpc_cuenta(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.rpc_saldo(uuid) from public, anon, authenticated;
revoke all on function public.rpc_lock_cuenta(uuid) from public, anon, authenticated;
revoke all on function public.rpc_moneda(uuid, uuid) from public, anon, authenticated;
revoke all on function public.rpc_moneda_base(uuid) from public, anon, authenticated;
revoke all on function public.rpc_resultado_operacion(uuid, uuid) from public, anon, authenticated;
revoke all on function public.rpc_auditar(uuid, uuid, text, text, uuid, jsonb) from public, anon, authenticated;

revoke all on public.v_saldos_cuenta from anon, authenticated;
grant select on public.v_saldos_cuenta to authenticated, service_role;

commit;
