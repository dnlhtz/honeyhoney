# HoneyHoney

Banking-App für den Mac. Mehrere Banken in einem Fenster, Daten verschlüsselt auf dem eigenen Rechner, Bankzugang über [Enable Banking](https://enablebanking.com).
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

1. Auf [enablebanking.com](https://enablebanking.com/docs/api/quick-start/) anmelden und eine Anwendung für „Production“ anlegen. Als Weiterleitungsadresse die Rückkehradresse aus den Einstellungen der App eintragen (`https://localhost/honeyhoney`). Der Browser lädt dabei eine Schlüsseldatei (`.pem`) herunter.
2. Dort die eigenen Konten mit der Anwendung [verknüpfen](https://enablebanking.com/docs/api/linked-accounts/). Ohne Vertrag sind nur verknüpfte Konten erreichbar.
3. In der App unter Einstellungen die Schlüsseldatei wählen. Sie landet nur im verschlüsselten Tresor, nie im Repository.
4. „Konto hinzufügen“, „Bank verbinden“, Bank wählen und im Browser freigeben. Am Ende steht dort eine Seite, die nicht lädt: Adresse kopieren und in der App übernehmen.

Eine Zustimmung gilt je nach Bank bis zu 180 Tage, danach fragt die App erneut. Viele Banken erlauben nur etwa vier Abrufe am Tag. Depots liefert dieser Zugang nicht, sie werden in der App von Hand oder per CSV geführt.

### Assistenten über MCP

In den Einstellungen lässt sich ein MCP-Server einschalten. Darüber kann ein Assistent wie Claude Konten, Umsätze, Auswertungen und Depots lesen, Umsätze kategorisieren, Notizen setzen sowie Kategorien und Regeln anlegen. Zahlungen, Bankzugänge und Einstellungen gibt es dort nicht. Der Server hört nur auf `localhost:47615`, verlangt ein Kennwort, lehnt Anfragen aus Webseiten ab und läuft nur bei offenem Tresor. Die Einstellungen zeigen den fertigen Befehl für Claude Code und den Eintrag für die Claude-App. Was ein Assistent liest, geht an dessen Anbieter.

### Banken direkt verbinden (FinTS)

Deutsche Banken lassen sich auch ohne Zwischendienst verbinden, mit Anmeldename, PIN und TAN. Dafür braucht die App eine Registrierungsnummer der Deutschen Kreditwirtschaft. Die Registrierung ist kostenlos, das Formular steht auf [fints.org](https://www.fints.org/de/hersteller/produktregistrierung), die Bearbeitung dauert meist 10 bis 15 Werktage. Die Nummer trägst du in den Einstellungen ein, sie liegt nur im Tresor und gehört nicht ins Repository.

Danach unter „Konto hinzufügen“ die Bank direkt verbinden: Bankleitzahl, FinTS-Adresse der Bank, Anmeldename und PIN. Die App holt Salden, Umsätze, Kreditkartenumsätze und den Depotbestand. Der erste Abruf reicht ein Jahr zurück. Unterstützt sind Freigabe in der App der Bank, TAN-Eingabe und photoTAN-Bild, nicht aber chipTAN mit Flickercode. Die Verbindung nutzt die Bibliothek [lib-fints](https://github.com/robocode13/lib-fints) (LGPL-2.1-or-later) und ist bisher nur gegen eine nachgestellte Bank getestet.

Überweisungen gehen über FinTS als einzelne SEPA-Überweisung, die sofort ausgeführt wird. Terminüberweisungen, Echtzeitüberweisungen, Daueraufträge und Lastschriften gehen nicht. Die Bank prüft zuerst, ob der Name des Empfängers zur IBAN passt. Weicht er ab, zeigt die App das Ergebnis und die Hinweise der Bank und sendet nur nach ausdrücklicher Entscheidung. Danach folgt die Freigabe per App oder TAN. Bleibt das Ergebnis offen, etwa weil die Antwort der Bank verloren ging, steht der Auftrag als „Ergebnis unklar“ im Ausgang und lässt sich nicht erneut senden. „Status prüfen“ sucht ihn dann über seine Referenz in den Umsätzen. Der Überweisungsteil der Bibliothek ist eine Vorabversion (`1.8.0-beta.1`), die laut ihrer Anleitung erst bei zwei Banken echt gelaufen ist. Die erste Überweisung also mit einem kleinen Betrag testen.

## Was die App kann

- Konten: verbundene Bankkonten, Depots, von Hand geführte Konten, Gruppen, Gesamtsaldo
- Umsätze: Suche (`miete >500 kategorie:wohnen -strom`), Zeiträume, Notizen, erledigt-Haken, Aufteilen, Mehrfachauswahl
- Kategorien mit Unterkategorien, Regeln (alle/eine Bedingung, Muster, reguläre Ausdrücke), automatische Umbuchungen
- Budgets je Monat, Quartal oder Jahr; Auswertung nach Kategorie, Monat, Saldo; regelmäßige Abbuchungen
- Zahlungen: einzelne Überweisungen (sofort, mit Termin, in Echtzeit, soweit die Bank es anbietet), Ausgang, Vorlagen mit Platzhaltern, Übernahme aus Rechnungstext und Girocode-Text
- Depots: Käufe, Verkäufe, Dividenden und Zinsen eintragen oder als CSV importieren (Spalten Datum, ISIN, Name, Typ, Transaktion, Preis, Anzahl, Gebühren, Steuern, Währung, Wechselkurs); Positionen mit Einstand und Kursgewinn, Wertentwicklung, zeitgewichtete Rendite und interner Zinsfuß, realisierte Gewinne, Aufteilung nach Anlageklasse, Erträge je Monat mit Fortschreibung aufs nächste Jahr, CSV-Export
- Import: CSV, MT940, CAMT, OFX, QIF. Export: CSV, Excel, CAMT.053, MT940, OFX
- Kontoauszüge als PDF verschlüsselt ablegen; Sicherung und Wiederherstellung

Noch nicht dabei: Daueraufträge, Lastschriften und Sammelüberweisungen an echte Banken (in den Demodaten vorhanden), Vergleich mit Indizes, Watchlist, Aufteilung nach Region und Branche, automatischer Abruf von PDF-Auszügen, Auslandsüberweisungen, vorhandene Daueraufträge der Bank anzeigen, Drucken, AppleScript, Erweiterungen, HBCI-Chipkarten.

## Aufbau

| Ordner | Aufgabe |
| --- | --- |
| `src/core` | Rechenkern ohne Oberfläche. `store.ts` ist die einzige Stelle, an der sich Daten ändern. |
| `src/bank` | `provider.ts` beschreibt, was ein Bankzugang können muss. `enablebanking.ts` und `fints.ts` setzen es um. |
| `src/main` | Hauptprozess: Tresor, Bankvorgänge, Dateien. Nur er kennt Geheimnisse. |
| `src/ui` | React-Oberfläche. Spricht nur über `src/main/api.ts` mit dem Hauptprozess. |

**Tresor:** AES-256-GCM, Schlüssel aus dem Passwort über scrypt. Das Passwort lässt sich nicht zurücksetzen.

**Depots:** Der Einstand folgt den Durchschnittskosten, nicht der steuerlichen Reihenfolge. Kurse holt die App über die ISIN von Yahoo Finance (Tagesschlusskurse und der letzte gemeldete Kurs, in Euro umgerechnet), beim Öffnen der Wertpapiere höchstens alle sechs Stunden und über „Kurse abrufen“. Diese Schnittstelle ist nicht offiziell, kann jederzeit ausfallen und ist bisher nur gegen einen nachgestellten Server getestet. An Yahoo gehen nur ISIN oder Kürzel. Der Abruf lässt sich in den Einstellungen abschalten. Beim Import gilt: Preis geteilt durch Wechselkurs ergibt Euro, Gebühren und Steuern werden als Euro gelesen.

**Zahlungen:** Freigabe und TAN laufen auf der Seite der Bank. Ist das Ergebnis unbekannt, steht der Auftrag auf „unklar“ und lässt sich erst nach einer Prüfung des Status weiterbehandeln, damit nichts doppelt gesendet wird.

Im Ordner [`split`](split/README.md) liegt HoneySplit, eine eigene Web-App für gemeinsame Kosten. Sie wird getrennt gebaut und ist noch nicht mit HoneyHoney verbunden.

## Tests

```sh
npm test           # Rechenkern, Tresor, Bankzugang gegen einen nachgestellten Server
npm run test:app   # klickt die gebaute App durch (braucht Playwright: npm i -g playwright)
```

Der nachgestellte Server folgt der veröffentlichten [Schnittstelle von Enable Banking](https://enablebanking.com/docs/api/reference/). Gegen den echten Dienst wurde noch nicht getestet.

Die Symbole in der Oberfläche sind [Material Symbols](https://fonts.google.com/icons) von Google (Apache-Lizenz 2.0). Sie liegen in der App, es wird nichts aus dem Netz geladen.

### Abos

Der Bereich „Abos“ zeigt, was regelmäßig abgebucht wird und noch läuft, mit Rhythmus, nächstem erwarteten Termin und Kosten im Jahr. Erkannt wird ein Empfänger, der dreimal im gleichen Rhythmus abgebucht hat (jährlich reichen zwei Abbuchungen mit gleichem Betrag). Als Abo zählt, was nach Anbieter, Verwendungszweck oder Kategorie danach aussieht. Alles andere steht als feste Kosten darunter und lässt sich von Hand umordnen. Die Erkennung läuft in `src/core/subscriptions.ts` und schätzt nur: Ein neues Abo erscheint erst nach der dritten Abbuchung.

### Belege

Im Bereich „Belege“ wählst du einen Ordner auf dem Rechner. Was direkt darin liegt (PDF, Bilder, Textdateien, E-Mails), gilt als neuer Beleg. Hängt ein Beleg an einem Umsatz, wandert die Datei in den Unterordner `_zugeordnet` und bekommt Tag und Namen des Umsatzes vorangestellt. Löst du die Zuordnung, liegt sie wieder bei den neuen. Im Tresor steht nur, welche Datei zu welchem Umsatz gehört.

Drei Wege führen zum Umsatz:

- Eine Datei in der Umsatzliste auf einen Umsatz ziehen oder im Detail „Beleg hinzufügen“ wählen. Dateien von außerhalb des Belegordners werden kopiert.
- „Mit KI zuordnen“: Eine KI liest aus jedem neuen Beleg Betrag, Datum, Aussteller und Belegnummer. Den Umsatz sucht die App danach selbst (`src/core/receipts.ts`): Der Betrag muss auf den Cent stimmen, der Umsatz liegt zwischen 10 Tagen vor und 90 Tagen nach dem Belegdatum und hat noch keinen Beleg; bei mehreren Treffern entscheiden Belegnummer oder Name, und ohne eindeutigen Treffer bleibt der Beleg liegen. Die KI ist entweder Claude über einen eigenen API-Schlüssel (er liegt verschlüsselt im Tresor, der Inhalt des Belegs geht an Anthropic, die Umsätze nicht) oder ein lokales Modell über eine OpenAI-artige Schnittstelle wie bei Ollama oder LM Studio (dann bleibt alles auf dem Rechner; von PDF bekommt das Modell nur den Text, für Fotos braucht es ein Modell, das Bilder liest).
- Ein Assistent über MCP: `belege_auflisten`, `beleg_lesen`, `beleg_zuordnen`.

### Verliehen

Im Bereich „Verliehen“ steht, wem du Geld geliehen hast: Betrag, Datum, auf Wunsch Zinsen und ein Rückzahltermin. Die Zinsen sind entweder ein fester Prozentsatz im Jahr oder ein Aufschlag in Prozentpunkten über dem Basiszinssatz nach § 247 BGB. Dann rechnet die App für jeden Tag mit dem Basiszinssatz dieses Tages. Die Werte der Deutschen Bundesbank seit 2002 liegen in `src/core/baserate.ts` (geprüft bis zum 1. Januar 2027); zu jedem späteren Halbjahrestermin fragt die App nach dem neuen Wert, weil sie ihn nicht selbst abruft. Eine Rückzahlung ist entweder ein eingegangener Umsatz, den du aus einer Liste wählst (jeder Umsatz zählt nur einmal), oder Bargeld, das sich zusätzlich in einem selbst geführten Konto buchen lässt. Zinsen laufen einfach und taggenau auf den offenen Betrag (Jahr mit 365 Tagen, kein Zinseszins), eine Rückzahlung tilgt zuerst die Zinsen. Die Rechnung steht in `src/core/loans.ts`.
