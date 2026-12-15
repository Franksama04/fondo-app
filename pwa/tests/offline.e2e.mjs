import { chromium } from 'playwright';

const MODO = (process.env.MODO || 'reproducir').trim().toLowerCase();
const APP_URL = (process.env.APP_URL || 'https://franksama04.github.io/fondo-app/').trim();
const JEFE_CORREO = (process.env.JEFE_CORREO || '').trim();
const JEFE_CLAVE = (process.env.JEFE_CLAVE || '').trim();
const TRABAJADOR_TELEFONO = (process.env.TRABAJADOR_TELEFONO || '').trim();
const TRABAJADOR_PIN = (process.env.TRABAJADOR_PIN || '').trim();
const CODIGO_INVITACION = (process.env.CODIGO_INVITACION || '').trim();

const results = [];
function log(status, name, detail = '') {
  const line = `${status}: ${name}${detail ? ' - ' + detail : ''}`;
  console.log(line);
  results.push({ status, name, detail });
}
function fail(name, detail = '') { log('FAIL', name, detail); }
function pass(name, detail = '') { log('PASS', name, detail); }
function info(name, detail = '') { log('INFO', name, detail); }

async function visible(page, text, timeout = 5000) {
  try {
    await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

async function clickIfVisible(page, role, name, timeout = 3000) {
  try {
    const loc = page.getByRole(role, { name, exact: false }).first();
    await loc.waitFor({ state: 'visible', timeout });
    await loc.click();
    return true;
  } catch {
    return false;
  }
}

async function gotoHome(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
}

async function hasLoadError(page) {
  const bad = ['No se pudieron cargar', 'No se pudo cargar', 'Failed to fetch', 'TypeError', 'NetworkError'];
  const visibleBad = [];
  for (const text of bad) {
    if (await visible(page, text, 800)) visibleBad.push(text);
  }
  return visibleBad;
}

async function registerFakeBoss(page) {
  const stamp = Date.now();
  const email = `prueba.offline.${stamp}@example.com`;
  const password = `Prueba${stamp}a`;
  const name = `Prueba Offline ${stamp}`;
  await gotoHome(page);
  const createBtn = page.getByRole('button', { name: /crear cuenta|registr/i }).first();
  if (await createBtn.isVisible().catch(() => false)) await createBtn.click();
  else await clickIfVisible(page, 'link', /crear cuenta|registr/i, 2000);
  await page.waitForTimeout(500);

  const nameInput = page.locator('input[name="name"], input[placeholder*="Nombre"], input[autocomplete="name"]').first();
  const emailInput = page.locator('input[type="email"], input[name="email"]').first();
  const passInput = page.locator('input[type="password"]').first();
  if (await nameInput.isVisible().catch(() => false)) await nameInput.fill(name);
  if (await emailInput.isVisible().catch(() => false)) await emailInput.fill(email);
  if (await passInput.isVisible().catch(() => false)) await passInput.fill(password);
  const passInputs = page.locator('input[type="password"]');
  const count = await passInputs.count();
  if (count > 1) await passInputs.nth(1).fill(password);

  const submit = page.getByRole('button', { name: /crear cuenta|registr|entrar/i }).first();
  await submit.click();
  await page.waitForTimeout(3000);
  return { email, password, name };
}

async function loginBoss(page, email, password) {
  await gotoHome(page);
  const emailInput = page.locator('input[type="email"], input[name="email"]').first();
  if (!(await emailInput.isVisible().catch(() => false))) {
    await clickIfVisible(page, 'button', /entrar|ya tengo cuenta|iniciar/i, 2000);
    await page.waitForTimeout(500);
  }
  const emailInput2 = page.locator('input[type="email"], input[name="email"]').first();
  await emailInput2.fill(email);
  const passInput = page.locator('input[type="password"]').first();
  await passInput.fill(password);
  await page.getByRole('button', { name: /entrar|iniciar/i }).first().click();
  await page.waitForTimeout(3000);
}

async function visitBossScreens(page, labelPrefix, expectOffline) {
  const screens = [
    { button: /Operaciones/i, name: 'Operaciones' },
    { button: /Órdenes|Ordenes/i, name: 'Órdenes' },
    { button: /Caja y tasas/i, name: 'Caja y tasas' },
    { button: /Trabajadores/i, name: 'Trabajadores' },
    { button: /Arqueos/i, name: 'Arqueos' },
    { button: /Sincronización|Sincronizacion/i, name: 'Sincronización' },
  ];

  for (const screen of screens) {
    try {
      const back = page.getByRole('button', { name: /volver/i }).first();
      if (await back.isVisible().catch(() => false)) {
        await back.click();
        await page.waitForTimeout(500);
      }
      const btn = page.getByRole('button', { name: screen.button }).first();
      await btn.waitFor({ state: 'visible', timeout: 5000 });
      await btn.click();
      await page.waitForTimeout(1500);

      const bad = await hasLoadError(page);
      if (bad.length > 0) {
        fail(`${labelPrefix} ${screen.name}`, `Errores visibles: ${bad.join(', ')}`);
      } else {
        pass(`${labelPrefix} ${screen.name}`, 'Cargó sin error de carga');
      }

      if (expectOffline) {
        const offlineMsg = await visible(page, 'Sin conexión', 1200);
        const savedMsg = await visible(page, 'datos de la última vez', 1200);
        if (offlineMsg || savedMsg) pass(`${labelPrefix} ${screen.name}: aviso sin conexión`);
        else info(`${labelPrefix} ${screen.name}: aviso sin conexión no visible (puede ser normal en esta pantalla)`);
      }

      const back2 = page.getByRole('button', { name: /volver/i }).first();
      if (await back2.isVisible().catch(() => false)) {
        await back2.click();
        await page.waitForTimeout(500);
      }
    } catch (err) {
      fail(`${labelPrefix} ${screen.name}`, `Excepción: ${err.message}`);
      try {
        const back = page.getByRole('button', { name: /volver/i }).first();
        if (await back.isVisible().catch(() => false)) await back.click();
      } catch {}
    }
  }
}

async function runReproducir(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let reproduced = false;
  try {
    info('Modo reproducir', 'Se registrará un jefe falso y se revisará cada pantalla sin conexión');
    const creds = await registerFakeBoss(page);
    await page.waitForTimeout(2000);
    const onLogin = await visible(page, /Entrar|Crear cuenta|Correo/i, 1000);
    if (onLogin) await loginBoss(page, creds.email, creds.password);

    const inside = await visible(page, /Operaciones|Hola/i, 8000);
    if (!inside) {
      info('Reproducir', 'No se pudo entrar con la cuenta nueva (posible activación requerida). Se reporta NO REPRODUCIDO por falta de acceso.');
      console.log('RESULTADO: NO REPRODUCIDO');
      await context.close();
      return;
    }

    await visitBossScreens(page, 'Con conexión', false);
    await context.setOffline(true);
    info('Contexto sin conexión', 'Activado');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2000);

    const stillInside = await visible(page, /Operaciones|Hola|Sin conexión/i, 8000);
    if (!stillInside && await visible(page, /Entrar|Correo/i, 2000)) {
      fail('Sesión sin conexión', 'La app sacó al usuario al login al recargar sin conexión');
      reproduced = true;
    } else {
      pass('Sesión sin conexión', 'La app no sacó al usuario al login');
    }

    const beforeFails = results.filter((r) => r.status === 'FAIL').length;
    await visitBossScreens(page, 'Sin conexión', true);
    const afterFails = results.filter((r) => r.status === 'FAIL').length;
    if (afterFails > beforeFails) reproduced = true;
  } catch (err) {
    fail('Reproducir', `Error inesperado: ${err.message}`);
    reproduced = true;
  } finally {
    await context.close();
  }
  console.log(`RESULTADO: ${reproduced ? 'REPRODUCIDO' : 'NO REPRODUCIDO'}`);
}

async function runCompleto(browser) {
  if (!JEFE_CORREO || !JEFE_CLAVE) {
    fail('Modo completo', 'Faltan JEFE_CORREO y JEFE_CLAVE');
    process.exit(1);
  }

  const bossContext = await browser.newContext();
  const bossPage = await bossContext.newPage();
  let workerContext;

  try {
    info('Modo completo', 'Iniciando prueba de jefe');
    await loginBoss(bossPage, JEFE_CORREO, JEFE_CLAVE);
    const inside = await visible(bossPage, /Operaciones|Hola/i, 8000);
    if (!inside) {
      fail('Login jefe', 'No se pudo entrar como jefe con las credenciales dadas');
      console.log('RESULTADO: FAIL');
      process.exit(1);
    }
    pass('Login jefe', 'Entró correctamente');

    await visitBossScreens(bossPage, 'Jefe con conexión', false);

    await bossContext.setOffline(true);
    info('Jefe sin conexión', 'Activado');
    await bossPage.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await bossPage.waitForTimeout(2000);

    const stillInsideBoss = await visible(bossPage, /Operaciones|Hola|Sin conexión/i, 8000);
    if (!stillInsideBoss && await visible(bossPage, /Entrar|Correo/i, 2000)) {
      fail('Jefe sesión sin conexión', 'Se sacó al jefe al login');
    } else {
      pass('Jefe sesión sin conexión', 'Sigue dentro sin conexión');
    }

    await visitBossScreens(bossPage, 'Jefe sin conexión', true);

    try {
      const back = bossPage.getByRole('button', { name: /volver/i }).first();
      if (await back.isVisible().catch(() => false)) await back.click();
      await bossPage.getByRole('button', { name: /Operaciones/i }).first().click();
      await bossPage.waitForTimeout(1500);
      const amount = bossPage.locator('#operation-amount');
      if (await amount.isVisible().catch(() => false)) {
        await amount.fill('1');
        await bossPage.getByRole('button', { name: /registrar|guardar pendiente/i }).first().click();
        await bossPage.waitForTimeout(2000);
        const pendingVisible = await visible(bossPage, /pendiente|guardada|Sin conexión/i, 4000);
        if (pendingVisible) pass('Jefe compra sin conexión', 'Operación guardada/mostrada como pendiente');
        else fail('Jefe compra sin conexión', 'No se vio confirmación de pendiente');
      } else {
        info('Jefe compra sin conexión', 'No se encontró formulario de operación');
      }
    } catch (err) {
      fail('Jefe compra sin conexión', err.message);
    }

    if (TRABAJADOR_TELEFONO && TRABAJADOR_PIN) {
      workerContext = await browser.newContext();
      const workerPage = await workerContext.newPage();
      await gotoHome(workerPage);
      await clickIfVisible(workerPage, 'button', /trabajador/i, 2000);
      await workerPage.waitForTimeout(500);
      const phoneInput = workerPage.locator('input[inputmode="numeric"], input[type="tel"], input[name="phone"]').first();
      if (await phoneInput.isVisible().catch(() => false)) await phoneInput.fill(TRABAJADOR_TELEFONO);
      const pinInput = workerPage.locator('input[type="password"], input[inputmode="numeric"]').nth(0);
      if (await pinInput.isVisible().catch(() => false)) await pinInput.fill(TRABAJADOR_PIN);
      const codeInput = workerPage.locator('input[name*="code"], input[placeholder*="código"], input[placeholder*="codigo"]').first();
      if (await codeInput.isVisible().catch(() => false) && CODIGO_INVITACION) await codeInput.fill(CODIGO_INVITACION);
      const submit = workerPage.getByRole('button', { name: /entrar|registr|activar/i }).first();
      if (await submit.isVisible().catch(() => false)) await submit.click();
      await workerPage.waitForTimeout(3000);

      const workerInside = await visible(workerPage, /Operaciones|Órdenes|Ordenes|Hola/i, 8000);
      if (workerInside) {
        pass('Login trabajador', 'Entró correctamente');
        await workerContext.setOffline(true);
        await workerPage.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await workerPage.waitForTimeout(2000);
        const stillInsideWorker = await visible(workerPage, /Operaciones|Hola|Sin conexión/i, 8000);
        if (!stillInsideWorker && await visible(workerPage, /Entrar|Teléfono/i, 2000)) {
          fail('Trabajador sesión sin conexión', 'Se sacó al trabajador al login');
        } else {
          pass('Trabajador sesión sin conexión', 'Sigue dentro');
        }
        await workerContext.setOffline(false);
      } else {
        fail('Login trabajador', 'No se pudo entrar como trabajador');
      }
      await workerContext.close();
      workerContext = null;
    } else {
      info('Trabajador', 'Se omitió prueba de trabajador (faltan datos)');
    }

    await bossContext.setOffline(false);
    info('Jefe vuelve a conexión', 'Activado');
    await bossPage.waitForTimeout(3000);
    try {
      const back = bossPage.getByRole('button', { name: /volver/i }).first();
      if (await back.isVisible().catch(() => false)) await back.click();
      await bossPage.getByRole('button', { name: /Sincronización|Sincronizacion/i }).first().click();
      await bossPage.waitForTimeout(1500);
      await bossPage.getByRole('button', { name: /Sincronizar ahora/i }).first().click();
      await bossPage.waitForTimeout(4000);
      if (await visible(bossPage, /Sincronización completa|enviado/i, 5000)) {
        pass('Sincronización jefe', 'Se sincronizaron pendientes');
      } else {
        info('Sincronización jefe', 'No se confirmó mensaje de éxito (revisar manualmente)');
      }
    } catch (err) {
      info('Sincronización jefe', err.message);
    }
  } catch (err) {
    fail('Modo completo', `Error inesperado: ${err.message}`);
  } finally {
    if (workerContext) await workerContext.close().catch(() => {});
    await bossContext.close();
  }

  const fails = results.filter((r) => r.status === 'FAIL').length;
  console.log(`RESULTADO: ${fails === 0 ? 'PASS' : 'FAIL'} (${fails} fallos)`);
  process.exit(fails === 0 ? 0 : 1);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    if (MODO === 'completo') await runCompleto(browser);
    else {
      await runReproducir(browser);
      process.exit(0);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('ERROR FATAL:', err);
  process.exit(1);
});
