-- FONDO — RPC Fase 2, parte 5: órdenes, solicitudes de fondo y arqueos
-- Ejecutar después de 0005_rpc_fondo.sql.

begin;

create sequence if not exists public.orden_codigo_seq;

alter table public.solicitudes_fondo
  add column if not exists operacion_id uuid
  references public.operaciones(id) on delete restrict;

revoke all on sequence public.orden_codigo_seq from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Resultado de una orden (uso interno)
-- ---------------------------------------------------------------------------

create or replace function public.rpc_resultado_orden(p_id uuid, p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'ok', true,
    'orden_id', o.id,
    'codigo', o.codigo,
    'estado', o.estado,
    'trabajador_id', o.trabajador_id,
    'moneda_id', o.moneda_id,
    'monto', o.monto,
    'operacion_id', o.operacion_id,
    'conflicto', o.conflicto,
    'motivo_fallo', o.motivo_fallo,
    'motivo_cancelacion', o.motivo_cancelacion,
    'duplicada', true
  )
  from public.ordenes o
  where o.id = p_id and o.org_id = p_org;
$$;

-- ---------------------------------------------------------------------------
-- Crear orden (solo jefe)
-- ---------------------------------------------------------------------------

create or replace function public.crear_orden(
  p_id uuid,
  p_trabajador_id uuid,
  p_beneficiario_nombre text,
  p_beneficiario_telefono text,
  p_beneficiario_direccion text,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_codigo text;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_beneficiario_nombre is null or trim(p_beneficiario_nombre) = ''
     or p_beneficiario_telefono is null or trim(p_beneficiario_telefono) = ''
     or p_beneficiario_direccion is null or trim(p_beneficiario_direccion) = '' then
    raise exception 'BENEFICIARIO_INCOMPLETO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);

  if not exists (
    select 1
    from public.monedas m
    where m.id = p_moneda_id
      and m.org_id = v_org
      and m.activa
  ) then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  perform public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);

  if exists (select 1 from public.ordenes where id = p_id and org_id = v_org) then
    return public.rpc_resultado_orden(p_id, v_org);
  end if;
  if exists (select 1 from public.ordenes where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_codigo := 'ORD-' || to_char(v_ocurrio, 'YYMMDD') || '-' ||
              lpad(nextval('public.orden_codigo_seq')::text, 4, '0');

  insert into public.ordenes (
    id, org_id, codigo, creada_por, trabajador_id,
    beneficiario_nombre, beneficiario_telefono, beneficiario_direccion,
    moneda_id, monto, nota, estado, ocurrio_en, device_id
  ) values (
    p_id, v_org, v_codigo, v_actor, p_trabajador_id,
    trim(p_beneficiario_nombre), trim(p_beneficiario_telefono), trim(p_beneficiario_direccion),
    p_moneda_id, p_monto, p_nota, 'pendiente', v_ocurrio, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_orden(p_id, v_org);
  end if;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (v_org, p_id, 'pendiente', v_actor, 'Orden creada', v_ocurrio);

  perform public.rpc_auditar(
    v_org, v_actor, 'crear_orden', 'ordenes', p_id,
    jsonb_build_object(
      'codigo', v_codigo,
      'trabajador_id', p_trabajador_id,
      'moneda_id', p_moneda_id,
      'monto', p_monto
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_id,
    'codigo', v_codigo,
    'estado', 'pendiente',
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Confirmar entrega (jefe o trabajador asignado)
-- El dinero sale de la caja del trabajador asignado.
-- ---------------------------------------------------------------------------

create or replace function public.confirmar_entrega_orden(
  p_id uuid,
  p_orden_id uuid,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_orden public.ordenes;
  v_cuenta uuid;
  v_saldo bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_conflicto boolean := false;
  v_operacion_estado text := 'confirmada';
  v_motivo_revision text;
  v_rows integer;
begin
  if p_id is null or p_orden_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;

  select * into v_orden
  from public.ordenes
  where id = p_orden_id and org_id = v_org
  for update;

  if v_orden.id is null then
    raise exception 'ORDEN_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_orden.trabajador_id <> v_actor then
    raise exception 'SOLO_TRABAJADOR_ASIGNADO' using errcode = 'P0001';
  end if;

  if v_orden.estado = 'completada' then
    return jsonb_build_object(
      'ok', true,
      'orden_id', v_orden.id,
      'estado', v_orden.estado,
      'operacion_id', v_orden.operacion_id,
      'duplicada', true
    );
  end if;
  -- Conflicto de sincronización: la entrega ocurrió antes de la cancelación,
  -- pero el servidor recibió primero la cancelación. La entrega manda.
  if v_orden.estado = 'cancelada' then
    if v_orden.cancelada_en is null or v_ocurrio >= v_orden.cancelada_en then
      raise exception 'ORDEN_CANCELADA' using errcode = 'P0001';
    end if;
    v_conflicto := true;
    v_operacion_estado := 'revisar';
    v_motivo_revision := 'CONFLICTO_CANCELACION';
  elsif v_orden.estado <> 'pendiente' then
    raise exception 'ORDEN_NO_PENDIENTE' using errcode = 'P0001';
  end if;

  v_cuenta := public.rpc_cuenta(v_org, v_orden.moneda_id, v_orden.trabajador_id);
  perform public.rpc_lock_cuenta(v_cuenta);
  v_saldo := public.rpc_saldo(v_cuenta);

  if v_saldo < v_orden.monto then
    if v_conflicto then
      v_operacion_estado := 'revisar';
      v_motivo_revision := concat_ws('; ', v_motivo_revision, 'SALDO_INSUFICIENTE');
    else
      raise exception 'SALDO_INSUFICIENTE'
        using errcode = 'P0001',
              detail = jsonb_build_object(
                'saldo', v_saldo,
                'requerido', v_orden.monto,
                'moneda_id', v_orden.moneda_id,
                'puede_solicitar_fondo', true
              )::text;
    end if;
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, motivo_revision, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'pago_remesa', v_orden.trabajador_id, v_orden.moneda_id,
    v_orden.monto, -1, 'Orden ' || v_orden.codigo, v_operacion_estado,
    v_motivo_revision, v_ocurrio, v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_cuenta, v_orden.moneda_id, -v_orden.monto);

  update public.ordenes
  set estado = 'completada',
      completada_en = v_ocurrio,
      completada_por = v_actor,
      operacion_id = p_id,
      conflicto = v_conflicto
  where id = p_orden_id;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (
    v_org, p_orden_id, 'completada', v_actor,
    case
      when v_conflicto then 'Entrega confirmada después de una cancelación; revisar'
      else 'Entrega confirmada'
    end,
    v_ocurrio
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'confirmar_orden', 'ordenes', p_orden_id,
    jsonb_build_object(
      'operacion_id', p_id,
      'monto', v_orden.monto,
      'conflicto', v_conflicto,
      'motivo_revision', v_motivo_revision
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_orden_id,
    'estado', 'completada',
    'operacion_id', p_id,
    'operacion_estado', v_operacion_estado,
    'conflicto', v_conflicto,
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Marcar "no se pudo" (jefe o trabajador asignado). No mueve dinero.
-- ---------------------------------------------------------------------------

create or replace function public.marcar_orden_fallida(
  p_orden_id uuid,
  p_motivo text,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_orden public.ordenes;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
begin
  if p_orden_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if p_motivo is null or trim(p_motivo) = '' then
    raise exception 'MOTIVO_REQUERIDO' using errcode = 'P0001';
  end if;

  select * into v_orden
  from public.ordenes
  where id = p_orden_id and org_id = v_org
  for update;

  if v_orden.id is null then
    raise exception 'ORDEN_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_orden.trabajador_id <> v_actor then
    raise exception 'SOLO_TRABAJADOR_ASIGNADO' using errcode = 'P0001';
  end if;

  if v_orden.estado = 'fallida' then
    return jsonb_build_object(
      'ok', true,
      'orden_id', v_orden.id,
      'estado', v_orden.estado,
      'duplicada', true
    );
  end if;
  if v_orden.estado <> 'pendiente' then
    raise exception 'ORDEN_NO_PENDIENTE' using errcode = 'P0001';
  end if;

  update public.ordenes
  set estado = 'fallida',
      motivo_fallo = trim(p_motivo)
  where id = p_orden_id;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (v_org, p_orden_id, 'fallida', v_actor, trim(p_motivo), v_ocurrio);

  perform public.rpc_auditar(
    v_org, v_actor, 'marcar_orden_fallida', 'ordenes', p_orden_id,
    jsonb_build_object('motivo', trim(p_motivo))
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_orden_id,
    'estado', 'fallida',
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Cancelar orden (solo jefe, solo si sigue pendiente). No mueve dinero.
-- ---------------------------------------------------------------------------

create or replace function public.cancelar_orden(
  p_orden_id uuid,
  p_motivo text,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_orden public.ordenes;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
begin
  perform public.rpc_require_boss();

  if p_orden_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if p_motivo is null or trim(p_motivo) = '' then
    raise exception 'MOTIVO_REQUERIDO' using errcode = 'P0001';
  end if;

  select * into v_orden
  from public.ordenes
  where id = p_orden_id and org_id = v_org
  for update;

  if v_orden.id is null then
    raise exception 'ORDEN_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_orden.estado = 'cancelada' then
    return jsonb_build_object(
      'ok', true,
      'orden_id', v_orden.id,
      'estado', v_orden.estado,
      'duplicada', true
    );
  end if;
  if v_orden.estado <> 'pendiente' then
    raise exception 'ORDEN_NO_PENDIENTE' using errcode = 'P0001';
  end if;

  update public.ordenes
  set estado = 'cancelada',
      cancelada_en = v_ocurrio,
      cancelada_por = v_actor,
      motivo_cancelacion = trim(p_motivo)
  where id = p_orden_id;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (v_org, p_orden_id, 'cancelada', v_actor, trim(p_motivo), v_ocurrio);

  perform public.rpc_auditar(
    v_org, v_actor, 'cancelar_orden', 'ordenes', p_orden_id,
    jsonb_build_object('motivo', trim(p_motivo))
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_orden_id,
    'estado', 'cancelada',
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Solicitar fondo (solo trabajador)
-- ---------------------------------------------------------------------------

create or replace function public.solicitar_fondo(
  p_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_pendiente public.solicitudes_fondo;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
begin
  if public.is_boss() then
    raise exception 'SOLO_TRABAJADOR' using errcode = 'P0001';
  end if;

  if p_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  if not exists (
    select 1
    from public.monedas m
    where m.id = p_moneda_id
      and m.org_id = v_org
      and m.activa
  ) then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  perform public.rpc_cuenta(v_org, p_moneda_id, v_actor);

  if exists (
    select 1
    from public.solicitudes_fondo s
    where s.id = p_id
      and s.org_id = v_org
      and s.trabajador_id = v_actor
  ) then
    return (
      select jsonb_build_object(
        'ok', true,
        'solicitud_id', s.id,
        'estado', s.estado,
        'duplicada', true
      )
      from public.solicitudes_fondo s
      where s.id = p_id and s.org_id = v_org and s.trabajador_id = v_actor
    );
  end if;
  if exists (select 1 from public.solicitudes_fondo where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  select * into v_pendiente
  from public.solicitudes_fondo s
  where s.org_id = v_org
    and s.trabajador_id = v_actor
    and s.moneda_id = p_moneda_id
    and s.estado = 'pendiente'
  order by s.creada_en desc
  limit 1;

  if v_pendiente.id is not null then
    return jsonb_build_object(
      'ok', true,
      'solicitud_id', v_pendiente.id,
      'estado', v_pendiente.estado,
      'duplicada', true
    );
  end if;

  insert into public.solicitudes_fondo (
    id, org_id, trabajador_id, moneda_id, monto, nota, estado, ocurrio_en
  ) values (
    p_id, v_org, v_actor, p_moneda_id, p_monto, p_nota, 'pendiente', v_ocurrio
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'solicitar_fondo', 'solicitudes_fondo', p_id,
    jsonb_build_object('moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object(
    'ok', true,
    'solicitud_id', p_id,
    'estado', 'pendiente',
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Resolver solicitud (solo jefe). Si aprueba, crea la asignación en la misma
-- transacción. p_id es el id de la operación de asignación.
-- ---------------------------------------------------------------------------

create or replace function public.resolver_solicitud_fondo(
  p_id uuid,
  p_solicitud_id uuid,
  p_aprobar boolean,
  p_monto bigint default null,
  p_respuesta text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_solicitud public.solicitudes_fondo;
  v_monto bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_respuesta text := nullif(trim(coalesce(p_respuesta, '')), '');
begin
  perform public.rpc_require_boss();

  if p_solicitud_id is null or p_aprobar is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;

  select * into v_solicitud
  from public.solicitudes_fondo
  where id = p_solicitud_id and org_id = v_org
  for update;

  if v_solicitud.id is null then
    raise exception 'SOLICITUD_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_solicitud.estado <> 'pendiente' then
    return jsonb_build_object(
      'ok', true,
      'solicitud_id', v_solicitud.id,
      'estado', v_solicitud.estado,
      'operacion_id', v_solicitud.operacion_id,
      'duplicada', true
    );
  end if;

  if not p_aprobar then
    update public.solicitudes_fondo
    set estado = 'rechazada',
        resuelta_en = v_ocurrio,
        resuelta_por = v_actor,
        respuesta = coalesce(v_respuesta, 'Rechazada')
    where id = p_solicitud_id;

    perform public.rpc_auditar(
      v_org, v_actor, 'rechazar_solicitud_fondo', 'solicitudes_fondo', p_solicitud_id,
      jsonb_build_object('respuesta', coalesce(v_respuesta, 'Rechazada'))
    );

    return jsonb_build_object(
      'ok', true,
      'solicitud_id', p_solicitud_id,
      'estado', 'rechazada',
      'duplicada', false
    );
  end if;

  if p_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;

  v_monto := coalesce(p_monto, v_solicitud.monto);
  if v_monto is null or v_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
    if not exists (
      select 1
      from public.operaciones o
      where o.id = p_id
        and o.org_id = v_org
        and o.tipo = 'asignacion_fondo'
        and o.trabajador_id = v_solicitud.trabajador_id
        and o.moneda_id = v_solicitud.moneda_id
        and o.monto = v_monto
    ) then
      raise exception 'ID_YA_USADO' using errcode = 'P0001';
    end if;
  end if;

  perform public.asignar_fondo(
    p_id,
    v_solicitud.trabajador_id,
    v_solicitud.moneda_id,
    v_monto,
    coalesce(v_respuesta, 'Fondo aprobado'),
    v_ocurrio,
    p_device_id
  );

  update public.solicitudes_fondo
  set estado = 'aprobada',
      resuelta_en = v_ocurrio,
      resuelta_por = v_actor,
      respuesta = coalesce(v_respuesta, 'Fondo aprobado'),
      operacion_id = p_id
  where id = p_solicitud_id;

  perform public.rpc_auditar(
    v_org, v_actor, 'aprobar_solicitud_fondo', 'solicitudes_fondo', p_solicitud_id,
    jsonb_build_object('operacion_id', p_id, 'monto', v_monto)
  );

  return jsonb_build_object(
    'ok', true,
    'solicitud_id', p_solicitud_id,
    'estado', 'aprobada',
    'operacion_id', p_id,
    'monto', v_monto,
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Arqueo: compara el efectivo contado con el saldo del libro.
-- El jefe puede arquear la caja central (sin trabajador) o una caja de
-- trabajador. El trabajador solo puede arquear su propia caja.
-- ---------------------------------------------------------------------------

create or replace function public.registrar_arqueo(
  p_id uuid,
  p_trabajador_id uuid,
  p_moneda_id uuid,
  p_monto_contado bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_es_jefe boolean := public.is_boss();
  v_trabajador uuid;
  v_cuenta uuid;
  v_saldo bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_id uuid;
begin
  if p_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto_contado is null or p_monto_contado < 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  if v_es_jefe then
    v_trabajador := p_trabajador_id;
    if v_trabajador is not null then
      perform public.rpc_require_trabajador(v_org, v_trabajador);
    end if;
  else
    if p_trabajador_id is not null and p_trabajador_id <> v_actor then
      raise exception 'TRABAJADOR_INVALIDO' using errcode = 'P0001';
    end if;
    v_trabajador := v_actor;
  end if;

  if not exists (
    select 1
    from public.monedas m
    where m.id = p_moneda_id
      and m.org_id = v_org
      and m.activa
  ) then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.arqueos where id = p_id and org_id = v_org) then
    if not v_es_jefe and not exists (
      select 1
      from public.arqueos a
      where a.id = p_id
        and a.org_id = v_org
        and a.trabajador_id = v_actor
    ) then
      raise exception 'ID_YA_USADO' using errcode = 'P0001';
    end if;

    return (
      select jsonb_build_object(
        'ok', true,
        'arqueo_id', a.id,
        'diferencia', a.diferencia,
        'duplicada', true
      )
      from public.arqueos a
      where a.id = p_id and a.org_id = v_org
    );
  end if;
  if exists (select 1 from public.arqueos where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_cuenta := public.rpc_cuenta(v_org, p_moneda_id, v_trabajador);
  v_saldo := public.rpc_saldo(v_cuenta);
  v_id := p_id;

  insert into public.arqueos (
    id, org_id, trabajador_id, moneda_id, monto_contado, monto_sistema,
    nota, ocurrio_en, creado_por, device_id
  ) values (
    v_id, v_org, v_trabajador, p_moneda_id, p_monto_contado, v_saldo,
    p_nota, v_ocurrio, v_actor, p_device_id
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_arqueo', 'arqueos', v_id,
    jsonb_build_object(
      'trabajador_id', v_trabajador,
      'moneda_id', p_moneda_id,
      'contado', p_monto_contado,
      'sistema', v_saldo,
      'diferencia', p_monto_contado - v_saldo
    )
  );

  return jsonb_build_object(
    'ok', true,
    'arqueo_id', v_id,
    'monto_sistema', v_saldo,
    'monto_contado', p_monto_contado,
    'diferencia', p_monto_contado - v_saldo,
    'duplicada', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Privilegios: solo la app autenticada puede llamar las RPC públicas.
-- ---------------------------------------------------------------------------

revoke all on function public.rpc_resultado_orden(uuid, uuid) from public, anon, authenticated;

revoke all on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid) from public, anon;
revoke all on function public.marcar_orden_fallida(uuid, text, timestamptz, uuid) from public, anon;
revoke all on function public.cancelar_orden(uuid, text, timestamptz, uuid) from public, anon;
revoke all on function public.solicitar_fondo(uuid, uuid, bigint, text, timestamptz) from public, anon;
revoke all on function public.resolver_solicitud_fondo(uuid, uuid, boolean, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.registrar_arqueo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;

grant execute on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.marcar_orden_fallida(uuid, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.cancelar_orden(uuid, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.solicitar_fondo(uuid, uuid, bigint, text, timestamptz) to authenticated, service_role;
grant execute on function public.resolver_solicitud_fondo(uuid, uuid, boolean, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.registrar_arqueo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;

commit;
