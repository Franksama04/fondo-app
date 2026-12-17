-- 0015: Historial completo para el jefe (solo lectura).
-- Una sola llamada devuelve las filas ya unidas y sin duplicar la misma
-- acción: las órdenes terminadas salen de `ordenes` y las operaciones que
-- no nacieron de una orden (asignar, desasignar y cualquier compra, venta
-- o entrega registrada directo por el trabajador) salen de `operaciones`.
-- Los movimientos de cuentas no se listan aparte porque son las patas de
-- esas mismas operaciones.
-- Seguridad: exige rol jefe y limita todo a su propio fondo. Un trabajador
-- no puede llamarla y un jefe no ve el historial de otro fondo.

create or replace function public.historial_jefe(
  p_limite integer default 50,
  p_desde timestamptz default null,
  p_tipo text default null,
  p_trabajador_id uuid default null,
  p_busqueda text default null,
  p_cursor_fecha timestamptz default null,
  p_cursor_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_limite integer;
  v_busqueda text;
  v_resultado jsonb;
begin
  perform public.rpc_require_boss();
  v_org := public.current_org_id();
  if v_org is null then
    raise exception 'No se encontró el fondo de tu cuenta.';
  end if;

  v_limite := least(greatest(coalesce(p_limite, 50), 1), 100);
  v_busqueda := nullif(btrim(coalesce(p_busqueda, '')), '');

  if p_tipo is not null and p_tipo not in ('compra','venta','entrega','asignado','desasignado') then
    raise exception 'Tipo de historial no válido.';
  end if;

  with base as (
    -- Órdenes confirmadas, fallidas y canceladas.
    select
      'orden:' || o.id::text as id,
      coalesce(o.completada_en, o.cancelada_en, o.actualizado_en, o.creada_en) as fecha,
      o.tipo as tipo,
      o.estado as estado,
      o.beneficiario_nombre as cliente,
      o.beneficiario_telefono as telefono,
      o.beneficiario_direccion as direccion,
      o.trabajador_id as trabajador_id,
      coalesce(pt.nombre, 'Sin trabajador') as trabajador,
      m.codigo as moneda,
      m.simbolo as simbolo,
      o.monto as monto_cents,
      o.tasa as tasa,
      o.equivalente_cup as equivalente_cup_cents,
      o.nota as nota,
      coalesce(o.motivo_fallo, o.motivo_cancelacion) as motivo,
      o.codigo as codigo,
      o.creada_en as creada_en,
      o.operacion_id as operacion_id, (select e.nota from public.orden_eventos e where e.orden_id=o.id and e.estado='completada' order by e.creado_en desc limit 1) as resumen
    from public.ordenes o
    join public.monedas m on m.id = o.moneda_id
    left join public.perfiles pt on pt.id = o.trabajador_id
    where o.org_id = v_org
      and o.estado in ('completada','fallida','cancelada')

    union all

    -- Operaciones sin orden vinculada: asignado, desasignado y operaciones
    -- directas del trabajador. Si una operación nació de una orden ya
    -- aparece arriba como orden, así que aquí se excluye para no duplicar.
    select
      'operacion:' || op.id::text as id,
      coalesce(op.ocurrio_en, op.creada_en) as fecha,
      case op.tipo
        when 'venta_divisa' then 'venta'
        when 'compra_divisa' then 'compra'
        when 'pago_remesa' then 'entrega'
        when 'asignacion_fondo' then 'asignado'
        when 'devolucion_fondo' then 'desasignado'
      end as tipo,
      'completada' as estado,
      case when op.tipo in ('asignacion_fondo','devolucion_fondo')
        then coalesce(pt.nombre, 'Trabajador')
        else coalesce(nullif(btrim(op.nota), ''), 'Cliente')
      end as cliente,
      null::text as telefono,
      null::text as direccion,
      op.trabajador_id as trabajador_id,
      coalesce(pt.nombre, 'Sin trabajador') as trabajador,
      m.codigo as moneda,
      m.simbolo as simbolo,
      op.monto as monto_cents,
      op.tasa_valor as tasa,
      op.total_cup as equivalente_cup_cents,
      op.nota as nota,
      op.motivo_revision as motivo,
      null::text as codigo,
      op.creada_en as creada_en,
      op.id as operacion_id, null::text as resumen
    from public.operaciones op
    join public.monedas m on m.id = op.moneda_id
    left join public.perfiles pt on pt.id = op.trabajador_id
    where op.org_id = v_org
      and op.estado = 'confirmada'
      and op.tipo in ('venta_divisa','compra_divisa','pago_remesa','asignacion_fondo','devolucion_fondo')
      and not exists (
        select 1 from public.ordenes o2
        where o2.org_id = v_org and o2.operacion_id = op.id
      )
  ),
  filtradas as (
    select * from base b
    where (p_desde is null or b.fecha >= p_desde)
      and (p_tipo is null or b.tipo = p_tipo)
      and (p_trabajador_id is null or b.trabajador_id = p_trabajador_id)
      and (v_busqueda is null or b.cliente ilike '%' || v_busqueda || '%')
  ),
  pagina as (
    select * from filtradas f
    where p_cursor_fecha is null
       or f.fecha < p_cursor_fecha
       or (f.fecha = p_cursor_fecha and f.id < coalesce(p_cursor_id, ''))
    order by f.fecha desc, f.id desc
    limit v_limite + 1
  ),
  totales as (
    select f.tipo, f.moneda, sum(f.monto_cents) as monto_cents, count(*) as cantidad
    from filtradas f
    where f.estado = 'completada'
      and f.tipo in ('compra','venta','entrega')
    group by f.tipo, f.moneda
  )
  select jsonb_build_object(
    'filas', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.fecha desc, p.id desc)
      from (select * from pagina order by fecha desc, id desc limit v_limite) p
    ), '[]'::jsonb),
    'hay_mas', (select count(*) > v_limite from pagina),
    'totales', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.tipo, t.moneda) from totales t
    ), '[]'::jsonb),
    'total_filas', (select count(*) from filtradas)
  ) into v_resultado;

  return v_resultado;
end;
$$;

revoke all on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text) from public;
grant execute on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text) to authenticated;

comment on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text)
  is 'Historial de solo lectura del fondo del jefe: órdenes terminadas y operaciones sin orden, sin duplicar, con filtros, totales y paginación.';

notify pgrst, 'reload schema';
