# HoneySplit

Gemeinsame Kosten führen und aufteilen, zu zweit oder in der Gruppe. Eine Web-App fürs Handy, die ohne App Store auf den Startbildschirm kommt. Der Funktionsumfang orientiert sich an Tricount; Name, Gestaltung, Texte und Code sind eigenständig.

## Was die App kann

- Gruppen mit beliebigen Personen, auch solchen ohne Konto; Einladung per Link
- Ausgaben, Einnahmen und Rückzahlungen, mit Kategorie (dieselben wie in HoneyHoney) und Notiz
- Aufteilen nach Anteilen oder Beträgen, auf den Cent genau; je Person ein Standardanteil, etwa 60 zu 40
- Stand je Person und ein Vorschlag, wer wem wie viel zahlt
- Ohne Netz ansehen und eintragen; Einträge gehen später von selbst hinaus
- Änderungen erscheinen sofort bei den anderen
- Export als CSV-Tabelle

Noch nicht dabei: Fremdwährungen, Fotos von Belegen, wiederkehrende Ausgaben, Passwort per E-Mail zurücksetzen, Verbindung zu HoneyHoney.

## Einrichten

1. In Supabase ein Projekt anlegen (Region Frankfurt) und die Dateien aus `supabase/migrations` im SQL-Editor ausführen.
2. Unter Authentication, Sign In / Providers, Email: „Confirm email“ ausschalten. Der eingebaute Mailversand von Supabase [erreicht nur Mitglieder der Organisation](https://supabase.com/docs/guides/auth/auth-smtp). Eine fremde Adresse zu benutzen bringt niemandem etwas, denn Zugriff auf eine Gruppe gibt nur ihr Einladungslink. Dort auch die Mindestlänge des Passworts auf 10 setzen.
3. Bauen: `VITE_SUPABASE_URL=… VITE_SUPABASE_KEY=… npm run build`. Der Schlüssel ist der veröffentlichbare (`sb_publishable_…`), nie der geheime. `dist/` läuft auf jedem einfachen Webspeicher mit https, auch in einem Unterordner.

Auf dem iPhone: Seite in Safari öffnen, Teilen, „Zum Home-Bildschirm“. Einladungslinks öffnen dort den Browser statt der App; in der App lässt sich der Link unter „Einladungslink“ einfügen.

## Aufbau

| Datei | Aufgabe |
| --- | --- |
| `src/core.ts` | Rechenkern: Aufteilung, Stand, Ausgleich, CSV |
| `src/data.ts` | Anmeldung, Zwischenspeicher, Abgleich mit Supabase |
| `supabase/migrations` | Tabellen, Prüfungen und Zugriffsregeln |

Wer in einer Gruppe ist, darf dort alles lesen und ändern. Fremde sehen nichts, auch nicht mit der Kennung der Gruppe. Bei gleichzeitigen Änderungen am selben Eintrag gilt die letzte. Gelöschte Einträge bleiben mit `deleted_at` liegen, damit andere Geräte davon erfahren.

HoneyHoney kann später dieselbe Datenbank mit demselben Konto lesen: `entries` mit `updated_at` ab dem letzten Abruf, der eigene Anteil steht in `shares`.

## Tests

```sh
npm test                 # Rechenkern
npx supabase start       # lokales Supabase, braucht Docker
npm run test:db          # Zugriffsregeln und Eingangsprüfungen
npm run test:app         # zwei Handys führen eine Gruppe (vorher bauen, braucht Playwright)
```
