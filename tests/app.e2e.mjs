/**
 * Klickt die gebaute App durch: Demo, eigenes Konto, Bankzugang gegen den nachgestellten Server.
 * Braucht Playwright (npm i -g playwright) und unter Linux einen Bildschirm (xvfb-run).
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeBank, tx } from './fake-bank.mjs';
import { startFakeQuotes } from './fake-quotes.mjs';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright');
const PASSWORD = 'ein langes Passwort';
const dir = mkdtempSync(join(tmpdir(), 'honey-app-'));
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const server = await startFakeBank();
const quotes = await startFakeQuotes();
const errors = [];
// Der Belegordner und eine nachgestellte KI: Sie „liest“ aus jedem PDF die Rechnung über das Musikabo, aus Bildern einen Betrag, den es nicht gibt.
const receipts = join(dir, 'Belege');
mkdirSync(receipts);
const now = new Date();
const paid = new Date(now.getFullYear(), now.getMonth() - (now.getDate() >= 14 ? 0 : 1), 12);
const invoiceDate = `${paid.getFullYear()}-${String(paid.getMonth() + 1).padStart(2, '0')}-12`;
const aiCalls = [];
const ai = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    aiCalls.push(body);
    const pdf = body.messages[0].content[0].type === 'document';
    const text = JSON.stringify(pdf ? { betrag: 10.99, waehrung: 'EUR', datum: invoiceDate, aussteller: 'Klangwolke Musik GmbH', nummer: 'KW-2291' } : { betrag: 1.23, waehrung: 'EUR', datum: invoiceDate, aussteller: 'Kiosk', nummer: null });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});
await new Promise((r) => ai.listen(0, '127.0.0.1', r));
const mcpPort = 47700 + (process.pid % 200);

async function launch(name) {
  const app = await _electron.launch({ executablePath: require('electron'), args: ['.', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, HONEY_DIR: join(dir, name), HONEY_BANK: server.url, HONEY_QUOTES: quotes.url, HONEY_FINTS: join(import.meta.dirname, 'fake-fints.mjs'), HONEY_MCP_PORT: String(mcpPort), HONEY_RECEIPTS: receipts, HONEY_AI: `http://127.0.0.1:${ai.address().port}` } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { app, page };
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const create = async (page) => {
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Passwort wiederholen').fill(PASSWORD);
  await page.getByRole('button', { name: 'Tresor anlegen' }).click();
};
const answerSave = (app, path) => app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path);
const step = async (name, work) => { await work(); console.log('ok  ', name); };

try {
  const { app, page } = await launch('demo');
  const side = page.getByRole('navigation');
  await step('Tresor anlegen und Demodaten laden', async () => {
    await shot(page, '01-tresor');
    await create(page);
    await page.getByRole('button', { name: 'Mit Demodaten umsehen' }).click();
    await page.locator('.tx').first().waitFor();
    await shot(page, '02-umsaetze');
  });
  await step('Suchen, auswählen, Notiz, Kategorie', async () => {
    await page.getByRole('searchbox').fill('hausverwaltung >500');
    await page.getByText(/^\d+ Umsätze, zusammen/).waitFor();
    // Aus dem Suchfeld heraus wählt das Tastenkürzel alle gefundenen Umsätze, im Notizfeld markiert es nur den Text.
    const found = Number(/^\d+/.exec(await page.locator('.found').innerText())[0]);
    assert.ok(found > 1);
    await page.keyboard.press('ControlOrMeta+a');
    await page.getByRole('heading', { name: `${found} Umsätze ausgewählt` }).waitFor();
    await shot(page, '02b-alle-ausgewaehlt');
    await page.getByRole('button', { name: 'Auswahl aufheben' }).click();
    await page.locator('.tx').first().click();
    await page.getByLabel('Notiz').fill('abc');
    await page.keyboard.press('ControlOrMeta+a');
    await page.getByLabel('Notiz').waitFor();
    assert.equal(await page.getByRole('heading', { name: /Umsätze ausgewählt/ }).count(), 0);
    await page.getByLabel('Notiz').fill('geprüft');
    await page.getByLabel('Kategorie', { exact: true }).selectOption({ label: '\u2003Energie'.replace('Energie', 'Strom und Heizung') });
    await page.getByText('Wieder automatisch zuordnen').waitFor();
    await shot(page, '03-detail');
  });
  await step('Umsatz aufteilen', async () => {
    await page.getByRole('button', { name: 'Aufteilen', exact: true }).click();
    await page.getByLabel('Betrag Teil 1').fill('900');
    await page.getByText(/Noch 80,00/).waitFor();
    await page.getByLabel('Betrag Teil 2').fill('80');
    await page.getByRole('button', { name: 'Aufteilung speichern' }).click();
    // In einem schmalen Fenster ist die Spalte mit der Kategorie ausgeblendet.
    await page.getByText('Aufgeteilt in 2').waitFor({ state: 'attached' });
  });
  await step('Export als CSV', async () => {
    const path = join(dir, 'export.csv');
    await answerSave(app, path);
    await page.getByLabel('Exportieren').selectOption('csv');
    await page.getByText('Datei gesichert').waitFor();
    const rows = readFileSync(path, 'utf8').trim().split('\r\n');
    assert.ok(rows.some((r) => r.includes('-900,00')) && rows.some((r) => r.includes('-80,00')));
  });
  await step('Auswertung, Budgets, Kategorien', async () => {
    await side.getByRole('button', { name: 'Auswertung' }).click();
    await page.getByLabel('Zeitraum', { exact: true }).selectOption('jahr');
    await page.getByRole('heading', { name: 'Regelmäßige Abbuchungen' }).waitFor();
    await shot(page, '04-auswertung');
    await page.locator('.view.scroll').evaluate((el) => el.scrollTo(0, 560));
    await shot(page, '05-auswertung-unten');
    await side.getByRole('button', { name: 'Budgets' }).click();
    await page.getByRole('meter').first().waitFor();
    await shot(page, '06-budgets');
    await side.getByRole('button', { name: 'Kategorien und Regeln' }).click();
    await page.getByRole('button', { name: 'Regel anlegen' }).click();
    await page.getByLabel('Wert').fill('Kaufhaus');
    await page.getByLabel('Kategorie').last().selectOption('einkauf');
    await page.getByText(/Passt zurzeit auf [1-9]\d* Umsätze/).waitFor();
    await shot(page, '07-regel');
    await page.getByRole('button', { name: 'Regel speichern' }).click();
  });
  await step('Abos werden erkannt und lassen sich umordnen', async () => {
    await side.getByRole('button', { name: 'Abos' }).click();
    await page.getByText(/Deine 2 Abos kosten zusammen 23,98\s€ im Monat, das sind 287,76\s€ im Jahr/).waitFor();
    const abos = page.getByRole('table', { name: 'Abos', exact: true });
    const other = page.getByRole('table', { name: 'Weitere regelmäßige Abbuchungen' });
    await abos.getByRole('row', { name: /Filmkiste Streaming.*monatlich.*12,99/ }).waitFor();
    await other.getByRole('row', { name: /Rundfunkbeitrag.*vierteljährlich/ }).waitFor();
    assert.equal(await page.getByRole('row', { name: /Alex Beispiel|Supermarkt/ }).count(), 0);
    await shot(page, '06b-abos');
    await other.getByRole('row', { name: /Verkehrsbund Mitte/ }).getByRole('button', { name: 'Als Abo zählen' }).click();
    await abos.getByRole('row', { name: /Verkehrsbund Mitte/ }).waitFor();
    await page.getByText(/Deine 3 Abos kosten zusammen 72,98\s€ im Monat/).waitFor();
    await abos.getByRole('button', { name: 'Klangwolke Musik' }).click();
    await page.getByRole('searchbox').waitFor();
    assert.equal(await page.getByRole('searchbox').inputValue(), 'Klangwolke Musik');
  });
  await step('Geld verleihen, Rückzahlung aus Umsatz und bar', async () => {
    await side.getByRole('button', { name: 'Verliehen' }).click();
    await page.getByRole('button', { name: 'Geld verleihen' }).click();
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText('Der Name fehlt.').waitFor();
    await page.getByLabel('An wen').fill('Kim Morgenrot');
    await page.getByLabel('Betrag', { exact: true }).fill('5000');
    const lent = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);
    await page.getByLabel('Verliehen am').fill(lent);
    await page.getByLabel('Zinsart').selectOption('fest');
    await page.getByLabel('Prozent im Jahr').fill('3,65');
    await page.getByRole('button', { name: 'Speichern' }).click();
    const loan = page.getByRole('listitem', { name: 'Darlehen an Kim Morgenrot' });
    // 5.000 € zu 3,65 % sind 50 Cent am Tag, nach 100 Tagen also 50 €.
    await loan.getByText(/5\.050,00\s€/).waitFor();
    await page.getByText(/Eine Person schuldet dir zusammen 5\.050,00\s€/).waitFor();
    await loan.getByRole('button', { name: 'Rückzahlung eintragen' }).click();
    assert.equal(await page.getByLabel('Eingänge durchsuchen').inputValue(), 'Morgenrot');
    const incoming = page.getByRole('listbox', { name: 'Eingegangene Umsätze' }).getByRole('option');
    assert.ok(await incoming.count() >= 2);
    await incoming.first().click();
    await shot(page, '06c-rueckzahlung');
    await page.getByRole('dialog').getByRole('button', { name: 'Rückzahlung eintragen' }).click();
    await loan.getByText(/Überweisung von Werkstatt Morgenrot GmbH/).waitFor();
    await loan.getByRole('button', { name: 'Rückzahlung eintragen' }).click();
    // Derselbe Umsatz lässt sich nicht zweimal anrechnen.
    const before = await incoming.count();
    await page.getByLabel('Bar erhalten').check();
    await page.getByLabel('Betrag', { exact: true }).fill('200');
    await page.getByRole('dialog').getByRole('button', { name: 'Rückzahlung eintragen' }).click();
    await loan.getByRole('row', { name: /Bar.*200,00/ }).waitFor();
    await loan.getByText(/3\.484,50\s€ zurückgezahlt/).waitFor();
    await shot(page, '06d-verliehen');
    assert.ok(before >= 1);
  });
  await step('Zinsen über dem Basiszinssatz', async () => {
    await page.getByRole('button', { name: 'Geld verleihen' }).click();
    await page.getByLabel('An wen').fill('Alex Nordlicht');
    await page.getByLabel('Betrag', { exact: true }).fill('1000');
    await page.getByLabel('Zinsart').selectOption('basis');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText('Der Aufschlag fehlt.').waitFor();
    await page.getByLabel('Prozentpunkte über dem Basiszinssatz').fill('5');
    await page.getByText(/Das ergibt heute \d+,\d+\s% im Jahr/).waitFor();
    await shot(page, '06e-basiszins');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByRole('listitem', { name: 'Darlehen an Alex Nordlicht' }).getByText(/5 Prozentpunkte über dem Basiszinssatz, zurzeit/).waitFor();
    await page.getByRole('region', { name: 'Basiszinssatz' }).getByText(/Deutschen Bundesbank/).waitFor();
    await shot(page, '06f-verliehen-basiszins');
  });
  await step('Belege: Ordner, KI ordnet zu, von Hand, Drag and Drop', async () => {
    await side.getByRole('button', { name: 'Belege' }).click();
    await page.getByRole('heading', { name: 'Noch kein Belegordner' }).waitFor();
    writeFileSync(join(receipts, 'Rechnung Musik.pdf'), '%PDF-1.4 test');
    writeFileSync(join(receipts, 'Kassenbon.png'), 'bild');
    await page.getByRole('button', { name: 'Belegordner wählen' }).click();
    const fresh = page.getByRole('region', { name: 'Neue Belege' });
    await fresh.getByText('Rechnung Musik.pdf').waitFor();
    await shot(page, '07a-belege-neu');
    // Ohne Einrichtung führt der Knopf zur Einrichtung.
    await fresh.getByRole('button', { name: 'Mit KI zuordnen' }).click();
    await page.getByLabel('Schlüssel für die Claude-API').fill('sk-test-schluessel');
    await shot(page, '07b-ki-einrichten');
    await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await fresh.getByRole('button', { name: 'Mit KI zuordnen' }).click();
    await page.getByText('Die KI hat einen Beleg zugeordnet.').waitFor();
    await fresh.getByText(/Rechnung Musik\.pdf hängt jetzt an/).waitFor();
    await fresh.getByText(/Gelesen: Kiosk, 1,23\s€.*Kein Umsatz mit diesem Betrag/).waitFor();
    assert.equal(aiCalls.length, 2);
    assert.equal(aiCalls[0].model, 'claude-opus-5-6');
    const done = page.getByRole('region', { name: 'Zugeordnete Belege' });
    await done.getByRole('row', { name: /Klangwolke Musik Rechnung Musik\.pdf.*von der KI zugeordnet.*10,99/ }).waitFor();
    assert.deepEqual(readdirSync(receipts).sort(), ['Kassenbon.png', '_zugeordnet']);
    assert.equal(readdirSync(join(receipts, '_zugeordnet')).length, 1);
    await shot(page, '07c-belege-ki');
    // Den Rest von Hand.
    await fresh.getByRole('button', { name: 'Zuordnen', exact: true }).click();
    await page.getByLabel('Umsätze durchsuchen').fill('Filmkiste');
    await page.getByRole('listbox', { name: 'Umsätze' }).getByRole('option').first().click();
    await page.getByRole('button', { name: 'Beleg anhängen' }).click();
    await done.getByRole('row', { name: /Kassenbon\.png.*von Hand zugeordnet/ }).waitFor();
    await fresh.getByText('Im Ordner liegt nichts Neues.').waitFor();
    // Lösen legt die Datei zurück.
    const row = done.getByRole('row', { name: /Kassenbon\.png/ });
    await row.getByRole('button', { name: 'Lösen' }).click();
    await row.getByRole('button', { name: 'Zuordnung lösen' }).click();
    await fresh.getByText(/Filmkiste.*Kassenbon\.png/).waitFor();
    // In der Umsatzliste: Klammer am Umsatz, Beleg im Detail, eine Datei auf einen Umsatz ziehen.
    await side.getByRole('button', { name: 'Alle Konten' }).click();
    await page.getByRole('searchbox').fill('Klangwolke');
    const first = page.locator('.tx').first();
    await first.getByText('Ein Beleg').waitFor();
    await first.click();
    await page.getByRole('list', { name: 'Belege zu diesem Umsatz' }).getByText(/Rechnung Musik\.pdf/).waitFor();
    const second = page.locator('.tx').nth(1);
    const transfer = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.items.add(new File(['quittung'], 'Quittung Februar.pdf', { type: 'application/pdf' })); return dt; });
    await second.dispatchEvent('dragover', { dataTransfer: transfer });
    await shot(page, '07d-beleg-ziehen');
    await second.dispatchEvent('drop', { dataTransfer: transfer });
    await second.getByText('Ein Beleg').waitFor();
    assert.ok(readdirSync(join(receipts, '_zugeordnet')).some((f) => f.endsWith('Klangwolke Musik Quittung Februar.pdf')));
    await second.click();
    await page.getByLabel('Beleg hinzufügen').setInputFiles({ name: 'Nachtrag.txt', mimeType: 'text/plain', buffer: Buffer.from('Nachtrag') });
    await second.getByText('2 Belege').waitFor();
    await shot(page, '07e-umsatz-mit-belegen');
    assert.ok(existsSync(join(receipts, '_zugeordnet')));
    await page.getByRole('searchbox').fill('');
  });
  await step('Demo-Überweisung geht an keine Bank', async () => {
    await side.getByRole('button', { name: 'Zahlungen' }).click();
    await page.getByRole('button', { name: 'Überweisung', exact: true }).click();
    await page.getByLabel(/Rechnung oder Girocode/).fill('Zahlungsempfänger: Malerei Bunt\nIBAN DE89 3704 0044 0532 0130 00\nRechnungsbetrag: 119,00 €\nVerwendungszweck: RE-17');
    assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Malerei Bunt');
    await shot(page, '08-ueberweisung');
    await page.getByRole('button', { name: /119,00.*senden/ }).click();
    await page.getByText('Demo: Dieser Auftrag ging an keine Bank.').waitFor();
    await shot(page, '09-zahlungen');
  });
  await step('Depot: Kennzahlen, Buchung, Kurs, Import und Export', async () => {
    await side.getByRole('button', { name: /^Depot/ }).click();
    await page.getByRole('cell', { name: /Weltaktien Index ETF/ }).first().waitFor();
    await page.getByText('Zeitgewichtete Rendite').waitFor();
    await page.getByRole('img', { name: /Aufteilung nach Anlageklasse: ETF/ }).waitFor();
    await shot(page, '10-depot');
    await page.getByRole('button', { name: 'Buchung eintragen' }).click();
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText('Der Name des Wertpapiers fehlt.').waitFor();
    await page.getByLabel('Wertpapier', { exact: true }).fill('Goldbarren Beispiel');
    await page.getByRole('combobox', { name: 'Anlageklasse' }).selectOption('rohstoff');
    await page.getByLabel('Stück', { exact: true }).fill('0,5');
    await page.getByLabel('Kurs je Stück in Euro').fill('2.000,00');
    await page.getByText('Zusammen 1.000,00 €').waitFor();
    await shot(page, '10b-buchung');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByRole('row', { name: /Goldbarren Beispiel.*0,5.*1\.000,00 €.*0,00 €/ }).first().waitFor();
    await page.getByRole('button', { name: 'Kurse eintragen' }).click();
    await page.getByLabel('Kurs Goldbarren Beispiel').fill('2200');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByRole('row', { name: /Goldbarren Beispiel.*1\.100,00 €.*100,00 €.*10,0/ }).waitFor();
    const csv = { name: 'depot.csv', mimeType: 'text/csv', buffer: Buffer.from('Datum;ISIN;Name;Typ;Transaktion;Preis;Anzahl;Gebühren;Steuern;Währung;Wechselkurs\n02.01.2026;;Importfonds;ETF;Kauf;50;4;1;0;EUR;1\n') };
    await page.getByTestId('import-trades').setInputFiles(csv);
    await page.getByText('1 Buchungen importiert').waitFor();
    await page.getByTestId('import-trades').setInputFiles(csv);
    await page.getByText('Alle Buchungen aus der Datei sind schon da').waitFor();
    await page.getByRole('button', { name: 'Kurse abrufen' }).click();
    await page.getByText('Kein Wertpapier hat eine ISIN oder ein Kürzel.').waitFor();
    const day = new Date().toLocaleDateString('sv');
    quotes.state.search['IE00B4L5Y983'] = [{ symbol: 'EUNL.DE', quoteType: 'ETF' }];
    quotes.state.charts['EUNL.DE'] = { points: [['2026-01-05', 52], [day, 60]] };
    quotes.state.charts['GOLD.TEST'] = { currency: 'USD', points: [[day, 2750]] };
    quotes.state.charts['EURUSD=X'] = { points: [[day, 1.1]] };
    await page.getByTestId('import-trades').setInputFiles({ ...csv, buffer: Buffer.from(csv.buffer.toString().replace(';;Importfonds', ';IE00B4L5Y983;Kursfonds')) });
    await page.getByText('1 Buchungen importiert').waitFor();
    await page.getByRole('button', { name: 'Kurse eintragen' }).click();
    await page.getByLabel('Kürzel Goldbarren Beispiel').fill('GOLD.TEST');
    await shot(page, '10d-kuerzel');
    await page.getByRole('button', { name: 'Speichern' }).click();
    await page.getByRole('button', { name: 'Kurse abrufen' }).click();
    await page.getByText(/Kurse für 2 Wertpapiere abgerufen, \d+ ohne ISIN oder Kürzel/).waitFor();
    await page.getByRole('row', { name: /Kursfonds.*240,00 €/ }).first().waitFor();
    await page.getByRole('row', { name: /Goldbarren Beispiel.*1\.250,00 €/ }).first().waitFor();
    await page.getByText(/Kurse von Yahoo Finance, zuletzt abgerufen am/).waitFor();
    await shot(page, '10e-kurse');
    const path = join(dir, 'depot-export.csv');
    await answerSave(app, path);
    await page.getByRole('button', { name: 'Exportieren' }).click();
    await page.getByText('Datei gesichert').waitFor();
    assert.ok(readFileSync(path, 'utf8').includes(';Importfonds;ETF;Kauf;50;4;1;0;EUR;1'));
    await side.getByRole('button', { name: 'Wertpapiere' }).click();
    await page.getByRole('heading', { name: 'Dividenden und Zinsen' }).scrollIntoViewIfNeeded();
    await shot(page, '10c-dividenden');
  });
  await step('PDF ablegen und ansehen', async () => {
    await side.getByRole('button', { name: 'Kontoauszüge' }).click();
    const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>';
    await page.getByTestId('pdf').setInputFiles({ name: 'Auszug 1.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
    await page.getByRole('button', { name: 'Auszug 1' }).click();
    await page.locator('iframe.pdf').waitFor();
    await page.waitForTimeout(800);
    await shot(page, '11-pdf');
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
  });
  await step('Dunkle Darstellung', async () => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await side.getByRole('button', { name: 'Alle Konten' }).click();
    await shot(page, '12-dunkel');
    await side.getByRole('button', { name: 'Auswertung' }).click();
    await shot(page, '13-dunkel-auswertung');
    await page.emulateMedia({ colorScheme: 'light' });
  });
  await step('Assistent sortiert über MCP', async () => {
    const mcp = `http://localhost:${mcpPort}/mcp`;
    await assert.rejects(fetch(mcp, { method: 'POST' }));
    await side.getByRole('button', { name: 'Einstellungen' }).click();
    await page.getByLabel(/Assistenten wie Claude dürfen/).check();
    const command = await page.getByLabel('Für Claude Code im Terminal').inputValue();
    await shot(page, '14-mcp');
    const token = /Bearer ([\w-]+)"$/.exec(command)[1];
    assert.ok(command.startsWith(`claude mcp add --transport http honeyhoney ${mcp} `));
    const call = async (name, args, auth = token) => {
      const res = await fetch(mcp, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return res.ok ? JSON.parse((await res.json()).result.content[0].text) : res.status;
    };
    assert.equal(await call('konten_auflisten', {}, 'falsch'), 401);
    const { umsaetze: [first] } = await call('umsaetze_suchen', { anzahl: 1 });
    const { id: fresh } = await call('kategorie_anlegen', { name: 'Vom Assistenten' });
    assert.deepEqual(await call('umsaetze_kategorisieren', { zuordnungen: [{ umsatzIds: [first.id], kategorieId: fresh }] }), { geaendert: 1 });
    // Die Oberfläche zeigt die Änderung ohne Neuladen.
    await side.getByRole('button', { name: 'Alle Konten' }).click();
    await page.getByLabel('Umsätze durchsuchen').fill('kategorie:"Vom Assistenten"');
    await page.getByText(first.name).first().waitFor();
    await page.getByLabel('Umsätze durchsuchen').fill('');
    await side.getByRole('button', { name: 'Einstellungen' }).click();
    await page.getByRole('button', { name: 'Neues Kennwort erzeugen' }).click();
    await page.getByRole('button', { name: 'Bisheriges Kennwort ungültig machen' }).click();
    await page.getByText('Neues Kennwort erzeugt').waitFor();
    assert.equal(await call('konten_auflisten', {}), 401);
    await page.getByLabel(/Assistenten wie Claude dürfen/).uncheck();
    await page.getByLabel('Für Claude Code im Terminal').waitFor({ state: 'detached' });
    // Die Oberfläche zeigt die Einstellung sofort, der Server endet einen Augenblick später.
    const stopped = () => fetch(mcp, { method: 'POST' }).then(() => false, () => true);
    for (let i = 0; i < 30 && !(await stopped()); i++) await page.waitForTimeout(100);
    assert.ok(await stopped());
  });
  await step('Sperren, falsches Passwort, Daten wieder da', async () => {
    await side.getByRole('button', { name: 'Einstellungen' }).click();
    await shot(page, '14-einstellungen');
    await page.getByRole('button', { name: 'Jetzt sperren' }).click();
    await page.getByLabel('Passwort', { exact: true }).fill('stimmt nicht');
    await page.getByRole('button', { name: 'Öffnen', exact: true }).click();
    await page.getByText('Das Passwort stimmt nicht.').waitFor();
    await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Öffnen', exact: true }).click();
    await page.getByRole('searchbox').fill('notiz:geprüft');
    // In einem schmalen Fenster ist die Spalte mit der Kategorie ausgeblendet.
    await page.getByText('Aufgeteilt in 2').waitFor({ state: 'attached' });
  });
  await app.close();

  const real = await launch('bank');
  const p = real.page;
  const nav = p.getByRole('navigation');
  await step('Leeres Depot anlegen', async () => {
    await create(p);
    await p.getByRole('main').getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Depot führen/ }).click();
    await p.getByRole('button', { name: 'Konto anlegen' }).click();
    await nav.getByRole('button', { name: /^Depot/ }).click();
    await p.getByText('Noch keine Buchungen').waitFor();
    await p.getByRole('button', { name: 'Buchung eintragen' }).click();
    await p.getByLabel('Wertpapier', { exact: true }).fill('Fonds');
    await p.getByLabel('Stück', { exact: true }).fill('2');
    await p.getByLabel('Kurs je Stück in Euro').fill('10');
    await p.getByRole('button', { name: 'Speichern' }).click();
    await nav.getByRole('button', { name: /^Depot.*20,00/ }).waitFor();
  });
  await step('Eigenes Konto führen und CSV importieren', async () => {
    await nav.getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Konto von Hand führen/ }).click();
    await p.getByRole('button', { name: 'Konto anlegen' }).click();
    await nav.getByRole('button', { name: /^Bargeld/ }).click();
    await p.getByRole('button', { name: 'Umsatz eintragen' }).click();
    await p.getByLabel('Betrag').fill('12,50');
    await p.getByLabel('Name').fill('Eisdiele');
    await p.getByRole('button', { name: 'Speichern' }).click();
    const csv = { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('Datum;Name;Betrag\n01.02.2026;Kiosk;-2,50\n') };
    await p.getByTestId('import').setInputFiles(csv);
    await p.getByText('1 Umsätze aus CSV importiert').waitFor();
    await p.getByTestId('import').setInputFiles(csv);
    await p.getByText('Alle Umsätze aus der Datei sind schon da.').waitFor();
    await nav.getByRole('button', { name: /^Bargeld.*−15,00/ }).waitFor();
  });
  const copy = (text) => real.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
  await step('Bankzugang prüfen und Bank verbinden', async () => {
    await nav.getByRole('button', { name: 'Einstellungen' }).click();
    const key = (name) => p.getByLabel('Schlüsseldatei').setInputFiles({ name, mimeType: 'application/x-pem-file', buffer: Buffer.from(server.privateKey) });
    await key('99999999-2222-3333-4444-555555555555.pem');
    await p.getByRole('button', { name: 'Prüfen und speichern' }).click();
    await p.getByText(/Prüfe Anwendungs-ID/).waitFor();
    await key(`${server.applicationId}.pem`);
    await p.waitForFunction((id) => [...document.querySelectorAll('input')].some((i) => i.value === id), server.applicationId);
    await p.getByRole('button', { name: 'Prüfen und speichern' }).click();
    await p.getByText('Bankzugang geprüft und gespeichert').waitFor();
    await shot(p, '15-bankzugang');
    await nav.getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Enable Banking verbinden/ }).click();
    await p.getByRole('button', { name: 'Testbank' }).waitFor();
    assert.equal(await p.getByRole('button', { name: 'Nur Firmen AG' }).count(), 0);
    await shot(p, '16-bank-waehlen');
    await p.getByRole('button', { name: 'Testbank' }).click();
    await p.getByText(/Kopiere ihre Adresse/).waitFor();
    await shot(p, '17-freigabe');
    await copy('etwas anderes');
    await p.getByRole('button', { name: 'Kopierte Adresse übernehmen' }).click();
    await p.getByText(/nicht die richtige Adresse/).waitFor();
    await copy(server.approve(server.lastPage()));
    await p.getByRole('button', { name: 'Kopierte Adresse übernehmen' }).click();
    await nav.getByRole('button', { name: /^Testkonto.*1\.234,56/ }).click();
    await p.getByText('Firma Zwei').waitFor();
  });
  await step('Neue Umsätze abrufen', async () => {
    server.state.transactions.push(tx(new Date().toISOString().slice(0, 10), -8, 'Neuer Laden', 'Nachzügler'));
    await nav.getByRole('button', { name: 'Umsätze abrufen' }).click();
    await p.getByText('Neuer Laden').waitFor();
  });
  await step('Überweisung; unklares Ergebnis wird nicht erneut gesendet', async () => {
    server.state.paymentStatus = 'RCVD';
    await nav.getByRole('button', { name: 'Zahlungen' }).click();
    await p.getByRole('button', { name: 'Überweisung', exact: true }).click();
    await p.getByLabel('Name', { exact: true }).fill('Malerei Bunt');
    await p.getByLabel('Betrag', { exact: true }).fill('19,99');
    await p.getByLabel('IBAN', { exact: true }).fill('DE89370400440532013000');
    await p.getByRole('button', { name: /19,99.*senden/ }).click();
    await p.getByText(/Kopiere ihre Adresse/).waitFor();
    await p.getByRole('button', { name: 'Nicht mehr warten' }).click();
    await p.getByText(/Ergebnis unklar/).waitFor();
    assert.equal(await p.getByRole('button', { name: 'Senden', exact: true }).count(), 0);
    server.state.paymentStatus = 'ACCP';
    await p.getByRole('button', { name: 'Status prüfen' }).click();
    await p.getByText('Von der Bank angenommen').waitFor();
    server.state.paymentStatus = 'ACSC';
    await nav.getByRole('button', { name: 'Umsätze abrufen' }).click();
    await p.getByText('Ausgeführt').waitFor();
  });
  await step('Bank trennen', async () => {
    await nav.getByRole('button', { name: /^Testkonto/ }).dblclick();
    await p.getByRole('button', { name: 'Bank trennen' }).click();
    await p.getByRole('button', { name: /Dieses Konto entfernen/ }).click();
    await nav.getByRole('button', { name: /^Testkonto/ }).waitFor({ state: 'detached' });
  });
  await step('Bank direkt über FinTS verbinden', async () => {
    await nav.getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Bank direkt verbinden/ }).click();
    await p.getByRole('heading', { name: 'Einstellungen' }).waitFor();
    await p.getByLabel('Registrierungsnummer').fill('TESTPRODUKT');
    await p.getByRole('heading', { name: /FinTS/ }).locator('..').getByRole('button', { name: 'Speichern' }).click();
    await p.getByText('Registrierungsnummer gespeichert').waitFor();
    await nav.getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Bank direkt verbinden/ }).click();
    await p.getByLabel('Bank', { exact: true }).fill('DKB');
    assert.equal(await p.getByLabel('FinTS-Adresse der Bank').inputValue(), 'https://fints.dkb.de/fints');
    await p.getByLabel('Anmeldename').fill('erika');
    await p.getByLabel('PIN', { exact: true }).fill('99999');
    await shot(p, '20-fints-anmelden');
    await p.getByRole('button', { name: 'Verbinden', exact: true }).click();
    await p.getByText(/PIN falsch/).waitFor();
    await nav.getByRole('button', { name: 'Konto hinzufügen' }).click();
    await p.getByRole('button', { name: /Bank direkt verbinden/ }).click();
    await p.getByLabel('Bank', { exact: true }).fill('DKB');
    await p.getByLabel('Anmeldename').fill('erika');
    await p.getByLabel('PIN', { exact: true }).fill('12345');
    await p.getByRole('button', { name: 'Verbinden', exact: true }).click();
    await p.getByRole('heading', { name: 'DKB: TAN-Verfahren wählen' }).waitFor();
    await shot(p, '21-fints-verfahren');
    await p.getByRole('button', { name: 'Weiter' }).click();
    // Anmelden und der erste Abruf über ein Jahr verlangen je eine Freigabe, die nachgestellte Bank sieht sie erst beim zweiten Nachfragen.
    await p.getByText('Bitte gib den Vorgang in der Testbank-App frei.').waitFor();
    await shot(p, '22-fints-freigabe');
    await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
    await p.getByText(/noch keine Freigabe gesehen/).waitFor();
    await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
    await p.getByText('Bitte gib den Vorgang in der Testbank-App frei.').waitFor();
    await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
    await p.getByText(/noch keine Freigabe gesehen/).waitFor();
    await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
    await p.getByText(/Gesperrt: Die Bank meldet: Konto für diesen Zugang nicht freigeschaltet/).waitFor();
    await nav.getByRole('button', { name: /^Testgiro.*1\.234,56/ }).click();
    await p.getByText('Arbeitgeber GmbH').waitFor();
    await nav.getByRole('button', { name: /^Testkarte.*−99,90/ }).waitFor();
    await nav.getByRole('button', { name: /^Testdepot.*3\.350,50/ }).click();
    await p.getByRole('row', { name: /Welt ETF.*25.*2\.500,50/ }).waitFor();
    await shot(p, '23-fints-depot');
    await nav.getByRole('button', { name: 'Umsätze abrufen' }).click();
    await p.getByText('Umsätze abgerufen').waitFor();
  });
  await step('Überweisung über FinTS: Empfängerprüfung, Freigabe, unklares Ergebnis', async () => {
    const fill = async (name, amount) => {
      await nav.getByRole('button', { name: 'Zahlungen' }).click();
      await p.getByRole('button', { name: 'Überweisung', exact: true }).click();
      const from = p.getByLabel('Von Konto');
      await from.selectOption(await from.locator('option', { hasText: 'Testgiro' }).getAttribute('value'));
      await p.getByLabel('Name', { exact: true }).fill(name);
      await p.getByLabel('Betrag', { exact: true }).fill(amount);
      await p.getByLabel('IBAN', { exact: true }).fill('DE89370400440532013000');
      await p.getByRole('button', { name: new RegExp(`${amount}.*senden`) }).click();
    };
    const approve = async () => {
      await p.getByText('Bitte gib die Überweisung in der Testbank-App frei.').waitFor();
      await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
      await p.getByText(/noch keine Freigabe gesehen\. Gib die Überweisung/).waitFor();
      await p.getByRole('button', { name: 'Ich habe freigegeben' }).click();
    };
    const sent = () => p.getByRole('table').getByRole('row');
    // Der Name weicht ab: Die App zeigt, was die Bank sagt, und sendet erst nach ausdrücklicher Entscheidung.
    await fill('M. Mustermann', '12,34');
    await p.getByRole('heading', { name: 'DKB: Empfänger prüfen' }).waitFor();
    await p.getByText(/lautet das Konto auf „Max Mustermann“/).waitFor();
    await p.getByText('Bei Abweichungen haftet die Bank nicht.').waitFor();
    await shot(p, '24-fints-empfaenger');
    await p.getByRole('button', { name: 'Nicht senden' }).click();
    await p.getByText(/Abgelehnt\. Nicht gesendet/).waitFor();
    await p.getByRole('button', { name: 'Senden', exact: true }).click();
    await p.getByRole('button', { name: 'Trotzdem senden' }).click();
    await approve();
    await sent().filter({ hasText: 'M. Mustermann' }).filter({ hasText: 'Ausgeführt' }).waitFor();
    // Die Antwort der Bank geht verloren: Der Auftrag lässt sich nicht noch einmal senden, bis er in den Umsätzen gefunden ist.
    await fill('Verloren', '5,00');
    await approve();
    await p.getByText(/Ergebnis unklar\. Die Bank hat die Überweisung womöglich ausgeführt/).waitFor();
    assert.equal(await p.getByRole('button', { name: 'Senden', exact: true }).count(), 0);
    await shot(p, '25-fints-unklar');
    await p.getByRole('button', { name: 'Status prüfen' }).click();
    await sent().filter({ hasText: 'Verloren' }).filter({ hasText: 'Ausgeführt' }).waitFor();
    await nav.getByRole('button', { name: /^Testgiro/ }).click();
    await p.getByText('M. Mustermann').first().waitFor();
  });
  await step('Direkt verbundene Bank trennen', async () => {
    await p.getByRole('button', { name: 'Konto bearbeiten' }).click();
    await p.getByRole('button', { name: 'Bank trennen' }).click();
    await p.getByRole('button', { name: 'Alle 3 Konten dieser Bank entfernen' }).click();
    await nav.getByRole('button', { name: /^Testgiro/ }).waitFor({ state: 'detached' });
  });
  await real.app.close();
  assert.deepEqual(errors, []);
  console.log('Alles in Ordnung');
} catch (e) {
  console.error(e, errors);
  process.exitCode = 1;
} finally {
  server.close();
  quotes.close();
  setTimeout(() => process.exit(), 500);
}
