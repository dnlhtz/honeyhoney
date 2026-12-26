/**
 * Zwei Handys führen eine Gruppe, gegen die gebaute App und ein lokales Supabase.
 * Vorher: npx supabase start, npm run build mit VITE_SUPABASE_URL und VITE_SUPABASE_KEY des lokalen Supabase. Braucht Playwright (npm i -g playwright).
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { preview } from 'vite';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const server = await preview({ preview: { port: 4173, host: '127.0.0.1' } });
const base = 'http://127.0.0.1:4173/';
const browser = await chromium.launch();
const errors = [];

async function phone(options = {}) {
  const context = await browser.newContext({ ...devices['iPhone 15'], locale: 'de-DE', timezoneId: 'Europe/Berlin', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  return { context, page };
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const see = (page, text) => page.getByText(text, { exact: false }).first().waitFor();
const narrow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Seite ist zu breit: ${page.url()}`);
const signUp = async (page, name) => {
  await page.getByRole('textbox', { name: 'E-Mail', exact: true }).fill(`${name}-${crypto.randomUUID()}@example.com`);
  await page.getByLabel('Passwort').fill('ein langes Passwort');
  await page.getByRole('button', { name: 'Konto anlegen', exact: true }).click();
};
const add = async (page, amount, title, more = async () => {}) => {
  await page.getByRole('link', { name: 'Eintrag', exact: true }).click();
  await page.getByLabel('Betrag in Euro').fill(amount);
  await page.getByLabel('Wofür?').fill(title);
  await more();
  await narrow(page);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByRole('link', { name: title }).waitFor();
};

try {
  const { context: annaPhone, page: anna } = await phone();
  await anna.goto(base);
  await shot(anna, 'anmelden');
  await anna.getByRole('button', { name: 'Neues Konto anlegen' }).click();
  await signUp(anna, 'anna');
  await see(anna, 'Lege eine Gruppe');
  await anna.getByRole('link', { name: 'Neue Gruppe' }).click();
  await anna.getByLabel('Name der Gruppe').fill('Haushalt');
  await anna.getByLabel('Dein Name').fill('Anna');
  await anna.getByLabel('Person 2').fill('Ben');
  await anna.getByRole('button', { name: 'Gruppe anlegen' }).click();
  await anna.getByLabel('Anteil').first().fill('60');
  await anna.getByLabel('Anteil').nth(1).fill('40');
  await anna.getByLabel('Weitere Person').focus();
  await anna.waitForFunction(() => /"weight":60/.test(JSON.stringify(localStorage)) || Object.values(localStorage).some((v) => v.includes('"weight":60') && v.includes('"weight":40')));
  await shot(anna, 'personen');
  await narrow(anna);
  const token = await anna.evaluate(() => Object.values(localStorage).map((v) => /"invites":\{"[^"]+":"([0-9a-f]{64})"/.exec(v)?.[1]).find(Boolean));
  assert.ok(token);

  // Ben öffnet den Link, legt ein Konto an und wählt sich aus.
  const { page: ben } = await phone({ colorScheme: 'dark' });
  await ben.goto(`${base}#/beitreten/${token}`);
  await signUp(ben, 'ben');
  await see(ben, 'Wer bist du?');
  await shot(ben, 'beitreten');
  await ben.getByRole('button', { name: 'Ben' }).click();
  await see(ben, 'Noch keine Einträge');

  // Annas Ausgabe erscheint bei Ben ohne Neuladen, mit 60 zu 40 vorbelegt.
  await anna.getByRole('link', { name: 'Zurück' }).click();
  await add(anna, '100', 'Wocheneinkauf', async () => {
    await anna.getByLabel('Kategorie').selectOption({ label: 'Supermarkt' });
    await see(anna, '60,00 €');
    await shot(anna, 'eintrag');
  });
  await see(ben, 'Wocheneinkauf');
  await see(ben, 'Du schuldest');
  await see(ben, '40,00 €');

  // Nach Beträgen: erst unvollständig, dann genau.
  await add(ben, '25,50', 'Kino', async () => {
    await ben.getByText('Nach Beträgen').click();
    await ben.getByLabel('Anna', { exact: true }).fill('10');
    await ben.getByLabel('Ben', { exact: true }).fill('15');
    await ben.getByRole('button', { name: 'Speichern' }).click();
    await see(ben, 'Es fehlen noch 0,50');
    await ben.getByLabel('Ben', { exact: true }).fill('15,50');
  });
  await see(anna, 'Kino');
  await see(anna, '30,00 €');

  // Ohne Netz: App neu öffnen, eintragen, später senden.
  await anna.evaluate(() => navigator.serviceWorker.ready);
  await anna.waitForTimeout(500);
  await annaPhone.setOffline(true);
  await anna.reload();
  await see(anna, 'Wocheneinkauf');
  await add(anna, '10', 'Brot im Funkloch');
  await see(anna, '1 Eintrag wartet');
  await shot(anna, 'ohne-netz');
  assert.equal(await ben.getByText('Brot im Funkloch').count(), 0);
  await annaPhone.setOffline(false);
  await see(ben, 'Brot im Funkloch');
  await anna.getByText('1 Eintrag wartet').waitFor({ state: 'detached' });
  await see(anna, '34,00 €');
  await shot(anna, 'eintraege');
  await narrow(anna);

  // Ändern und Löschen.
  await ben.getByRole('link', { name: 'Brot im Funkloch' }).click();
  await ben.getByLabel('Betrag in Euro').fill('20');
  await ben.getByRole('button', { name: 'Speichern' }).click();
  await see(anna, '38,00 €');
  await anna.getByRole('link', { name: 'Brot im Funkloch' }).click();
  await anna.getByRole('button', { name: 'Löschen' }).click();
  await ben.getByText('Brot im Funkloch').waitFor({ state: 'detached' });

  // Ausgleich: vorbelegte Rückzahlung bringt beide auf null.
  await ben.getByRole('link', { name: 'Ausgleich' }).click();
  await see(ben, 'Du an Anna');
  await shot(ben, 'ausgleich');
  await narrow(ben);
  await ben.getByRole('link', { name: /Du an Anna/ }).click();
  assert.equal(await ben.getByLabel('Betrag in Euro').inputValue(), '30,00');
  await ben.getByRole('button', { name: 'Speichern' }).click();
  await see(ben, 'Alles ausgeglichen');
  await see(anna, 'Alles ausgeglichen');

  // Abmelden entfernt die Daten vom Gerät.
  await anna.getByRole('link', { name: 'Zurück' }).click();
  await see(anna, 'ausgeglichen');
  await anna.getByRole('button', { name: 'Abmelden' }).click();
  await anna.getByRole('textbox', { name: 'E-Mail', exact: true }).waitFor();
  assert.equal(await anna.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('honeysplit:daten')).length), 0);
  assert.deepEqual(errors, []);
  console.log('Durchlauf in Ordnung');
} catch (e) {
  if (shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: `${shots}/fehler-${i}.png` });
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  await server.close();
}
