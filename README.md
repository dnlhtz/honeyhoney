# HoneyHoney

Banking-App für den Mac. Mehrere Banken in einem Fenster, Daten verschlüsselt auf dem eigenen Rechner, Bankzugang über [finAPI](https://www.finapi.io).
Der Funktionsumfang orientiert sich an klassischer Mac-Banking-Software; Name, Gestaltung, Texte und Code sind eigenständig.

## Starten

Braucht Node.js 22 oder neuer.

```sh
npm install
npm start        # bauen und öffnen
npm run dist     # DMG bauen (auf dem Mac), liegt danach in release/
```

Ohne Bankzugang: Tresor anlegen und „Mit Demodaten umsehen“ wählen.

## Bankzugang einrichten

1. Bei finAPI einen Sandbox-Zugang anlegen. Er liefert Client-ID und Client-Secret.
2. In der App unter Einstellungen eintragen. Beides landet nur im verschlüsselten Tresor, nie im Repository.
3. „Konto hinzufügen“, „Bank verbinden“, dann im Browser anmelden.

Echte Banken brauchen die Umgebung „Live“ und einen Vertrag mit finAPI.

## Was die App kann

- Konten: verbundene Bankkonten, Depots, von Hand geführte Konten, Gruppen, Gesamtsaldo
- Umsätze: Suche (`miete >500 kategorie:wohnen -strom`), Zeiträume, Notizen, erledigt-Haken, Aufteilen, Mehrfachauswahl
- Kategorien mit Unterkategorien, Regeln (alle/eine Bedingung, Muster, reguläre Ausdrücke), automatische Umbuchungen
- Budgets je Monat, Quartal oder Jahr; Auswertung nach Kategorie, Monat, Saldo; regelmäßige Abbuchungen
- Zahlungen: Überweisung (einzeln, gesammelt, in Echtzeit, mit Termin), Dauerauftrag, Lastschrift, Ausgang, Vorlagen mit Platzhaltern, Übernahme aus Rechnungstext und Girocode-Text
- Import: CSV, MT940, CAMT, OFX, QIF. Export: CSV, Excel, CAMT.053, MT940, OFX
- Kontoauszüge als PDF verschlüsselt ablegen; Sicherung und Wiederherstellung

Noch nicht dabei: automatischer Abruf von PDF-Auszügen, Auslandsüberweisungen, vorhandene Daueraufträge der Bank anzeigen, Drucken, AppleScript, Erweiterungen, HBCI-Chipkarten.

## Aufbau

| Ordner | Aufgabe |
| --- | --- |
| `src/core` | Rechenkern ohne Oberfläche. `store.ts` ist die einzige Stelle, an der sich Daten ändern. |
| `src/bank` | `provider.ts` beschreibt, was ein Bankzugang können muss. `finapi.ts` setzt es um. FinTS ließe sich daneben ergänzen. |
| `src/main` | Hauptprozess: Tresor, Bankvorgänge, Dateien. Nur er kennt Geheimnisse. |
| `src/ui` | React-Oberfläche. Spricht nur über `src/main/api.ts` mit dem Hauptprozess. |

**Tresor:** AES-256-GCM, Schlüssel aus dem Passwort über scrypt. Das Passwort lässt sich nicht zurücksetzen.

**Zahlungen:** Freigabe und TAN laufen auf der Seite von finAPI oder der Bank. Ist das Ergebnis unbekannt, steht der Auftrag auf „unklar“ und lässt sich erst nach einer Prüfung des Status weiterbehandeln, damit nichts doppelt gesendet wird.

## Tests

```sh
npm test           # Rechenkern, Tresor, finAPI gegen einen nachgestellten Server
npm run test:app   # klickt die gebaute App durch (braucht Playwright: npm i -g playwright)
```

Der nachgestellte Server folgt den veröffentlichten Schnittstellen von finAPI Access v2 und Web Form 2.0. Gegen die echte Sandbox wurde noch nicht getestet.
