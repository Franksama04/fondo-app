// Prueba de ancho de teléfono + red muy lenta + sin conexión, contra la
// app publicada. No usa credenciales ni crea datos: solo abre las
// pantallas de entrada (jefe y trabajador) en 320/360/390/430px y
// comprueba que nada se salga de la pantalla ni provoque scroll
// horizontal. Después mide la carga con red estrangulada (tipo Cuba:
// 400ms de latencia, 50KB/s de bajada) y la reapertura sin conexión
// desde la shell cacheada por el service worker.
// Uso: APP_URL=https://franksama04.github.io/fondo-app/ node tests/ancho-telefono.e2e.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const APP_URL = process.env.APP_URL || 'https://franksama04.github.io/fondo-app/';
const ANCHOS = [320, 360, 390, 430];
mkdirSync('test-results', { recursive: true });

async function medirDesborde(page, etiqueta) {
  const resultado = await page.evaluate(() => {
    const ancho = window.innerWidth;
    const fuera = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      const estilo = getComputedStyle(el);
      if (estilo.display === 'none' || estilo.visibility === 'hidden') continue;
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > ancho + 1 || r.left < -1) {
        fuera.push(`${el.tagName.toLowerCase()}.${el.className} [${Math.round(r.left)}..${Math.round(r.right)}] "${(el.textContent || '').trim().slice(0, 40)}"`);
      }
    }
    return {
      ancho,
      scrollAncho: document.documentElement.scrollWidth,
      fuera: fuera.slice(0, 10),
    };
  });
  const ok = resultado.scrollAncho <= resultado.ancho + 1 && resultado.fuera.length === 0;
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${etiqueta}: viewport=${resultado.ancho} scrollWidth=${resultado.scrollAncho}`);
  for (const f of resultado.fuera) console.log(`   se sale: ${f}`);
  return ok;
}

const browser = await chromium.launch();
let todoOk = true;

for (const ancho of ANCHOS) {
  const context = await browser.newContext({
    viewport: { width: ancho, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByRole('heading', { name: /Entrar a FONDO/ }).waitFor({ timeout: 30000 });
  todoOk = (await medirDesborde(page, `${ancho}px jefe-entrar`)) && todoOk;
  await page.screenshot({ path: `test-results/ancho-${ancho}-jefe.png`, fullPage: true });

  await page.getByRole('button', { name: 'Crear cuenta de jefe' }).click();
  await page.waitForTimeout(400);
  todoOk = (await medirDesborde(page, `${ancho}px jefe-crear-cuenta`)) && todoOk;

  await page.getByRole('button', { name: 'Trabajador' }).click();
  await page.waitForTimeout(400);
  todoOk = (await medirDesborde(page, `${ancho}px trabajador`)) && todoOk;
  await page.screenshot({ path: `test-results/ancho-${ancho}-trabajador.png`, fullPage: true });

  await context.close();
}

// Red muy lenta: primera carga fría estrangulada.
{
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 400,
    downloadThroughput: 50 * 1024,
    uploadThroughput: 20 * 1024,
  });
  const inicio = Date.now();
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.getByRole('heading', { name: /Entrar a FONDO/ }).waitFor({ timeout: 120000 });
  const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
  console.log(`RED LENTA (400ms, 50KB/s): pantalla de entrada visible en ${segundos}s`);

  // Sin conexión: la shell cacheada debe abrir igual.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const inicioOffline = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByRole('heading', { name: /Entrar a FONDO/ }).waitFor({ timeout: 30000 });
  console.log(`SIN CONEXIÓN: reapertura desde caché en ${((Date.now() - inicioOffline) / 1000).toFixed(1)}s`);
  todoOk = (await medirDesborde(page, '360px sin-conexion')) && todoOk;
  await context.close();
}

await browser.close();
console.log(todoOk ? 'RESULTADO: sin desbordamiento en ningún ancho.' : 'RESULTADO: HAY desbordamiento.');
process.exit(todoOk ? 0 : 1);
