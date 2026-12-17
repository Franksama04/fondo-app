# Guion de pruebas en vivo tras publicar 0013 (datos falsos, con limpieza)

Para el agente principal, DESPUÉS de aplicar 0013 en Supabase y publicar
la PWA (SW v14). No usar fondos reales (Fondo Principal, Miguelin,
Miguelito): crear un fondo falso nuevo y borrarlo al final.

1. Registro jefe falso (correo desechable del propio Frank, no de
   Miguel) -> modo lectura -> código desde el panel super admin de
   Frank -> activar. Verificar que el panel solo lo ve el super admin.
2. Invitar trabajador falso (teléfono falso) -> registrar en Trabajador
   con PIN -> entra y ve su caja en 0.
3. Jefe: asignar 500 USD y 200.000 CUP. Ver saldos en ambos teléfonos.
4. Orden venta 100 USD a 960 (nombre solo) -> trabajador ve
   "Entregar USD 100,00 y cobrar CUP 96.000,00 (tasa 960)" -> confirmar
   con resumen -> caja 400 USD / 296.000 CUP.
5. Orden entrega 50 USD (sin campo de tasa) -> confirmar ->
   350 USD / 296.000 CUP.
6. Orden compra 80 USD a 940 -> confirmar -> 430 USD / 220.800 CUP.
7. Entrega de 999 USD -> confirmar debe rechazar por fondo insuficiente
   sin mover nada; compra de 999 USD a 940 igual (falta CUP).
8. Orden venta -> trabajador "No se pudo" con motivo -> saldos intactos.
   Otra orden -> jefe cancela -> saldos intactos.
9. Offline: modo avión en el teléfono del jefe, crear orden venta
   10 USD a 950 (queda pendiente visible), quitar modo avión sin tocar
   ningún botón de sincronizar -> debe enviarse sola y aparecer al
   trabajador una sola vez. Repetir confirmando offline en el
   trabajador: al volver la red se envía sola, sin duplicar saldos.
10. Cerrar/reabrir la app con internet: entra la v14 (verde, sin
    Tasas ni Modo de prueba); sin internet abre al momento con los
    últimos datos.
11. Desasignar 430 USD y 220.800 CUP -> caja en 0. Borrar el fondo
    falso y sus usuarios Auth; verificar conteos como antes de la
    prueba (organizaciones/perfiles) y que ningún fondo real cambió.
