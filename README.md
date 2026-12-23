# Zwei Gesichter

Bei einer ZUGFeRD-Rechnung liest der Mensch das PDF, das System bucht das XML. Sagen beide dasselbe?

Nicht immer. In 13 von 147 PDFs der öffentlichen ZUGFeRD-Beispielsammlung steht im XML etwas anderes als auf der
Seite (9 von 66 verschiedenen Rechnungen). Das sind Testdateien, keine Aussage über echte Rechnungen.

![Links die Rechnung, rechts die Werte aus dem XML. Die IBAN weicht ab und ist rot markiert.](screenshot.png)

**[Im Browser ausprobieren](https://enerarslan.github.io/zwei-gesichter/)**, auch mit eigenen Rechnungen. Der Vergleich läuft lokal, nichts wird hochgeladen.

## Warum das zählt

Weicht bei einer hybriden E-Rechnung das XML vom Bildteil ab, geht umsatzsteuerlich das XML vor ([BMF-Schreiben vom
15. Oktober 2024][bmf24], Rn. 31). Enthält der Bildteil andere Rechnungsangaben, etwa einen anderen Umsatzsteuerbetrag, ist er ggf.
eine weitere Rechnung, für die § 14c UStG (unrichtiger oder unberechtigter Steuerausweis) zu prüfen ist (Rn. 32).

Das gilt bei ZUGFeRD ab Version 2.0.1, nicht für die Profile MINIMUM und BASIC-WL (Rn. 30). Nach der Kennung im XML, die
keine Unterversion nennt, sind das höchstens 6 der 13 Dateien. Die übrigen zeigen nur die Technik. Keine Rechtsberatung.

## Ergebnisse

1. Der Seite sieht man nichts an. Rechnung RE-20150613/503 verlangt auf der Seite 406,82 €, im XML 571,04 €, weil bei
   zwei Positionen die Mengen vertauscht sind.
2. Kein geänderter XML-Wert galt in den zwei Blindläufen als „gefunden“. Was in der Tabelle fehlt, war „nicht auffindbar“.
3. Neue Layouts führen zu Fehlalarmen. Die 36 Meldungen im ersten Lauf waren 17 echte Unterschiede und 19 Fehlalarme.

| Feld | Lauf 1: Änderung gemeldet | Lauf 1: Fehlalarme | Lauf 2: Änderung gemeldet | Lauf 2: Fehlalarme |
|---|---|---|---|---|
| Rechnungsnummer | 81 von 84 | 4 von 94 | 61 von 61 | 0 von 61 |
| Datum | 72 von 86 | 0 von 94 | 61 von 61 | 0 von 61 |
| Netto | 82 von 90 | 0 von 93 | 61 von 61 | 0 von 61 |
| Steuer | 72 von 76 | 15 von 94 | 53 von 58 | 3 von 61 |
| Brutto | 72 von 91 | 0 von 94 | 61 von 61 | 0 von 61 |
| Zahlbetrag | 73 von 87 | 0 von 92 | 61 von 61 | 0 von 61 |
| IBAN | 41 von 42 | 0 von 43 | 35 von 35 | 0 von 35 |
| USt-IdNr. | 86 von 86 | 0 von 87 | 57 von 58 | 0 von 58 |
| Summe | 579 von 642 | 19 von 691 | 450 von 456 | 3 von 459 |

## Wie gemessen wurde

Entwickelt wurde an 53 PDFs. Lauf 1, das geplante Hauptmaß, prüfte die übrigen 94, vorher nicht angesehenen PDFs der
Sammlung. Danach wurden die Fehler behoben, und Lauf 2 kam mit 61 neuen Beispielen zu ZUGFeRD 2.5.2 dazu. Geändert wurde
je Wert eine Ziffer, beim Datum 1 bis 30 Tage.

Inzwischen sind auch die Fehler aus Lauf 2 behoben, das Programm kennt also alle Dateien. In der Sammlung meldet es heute
34 Felder: 32 echte Unterschiede, 2 nicht entscheidbar. Eine KI hat jede gemeldete Seite als Bild gelesen und
eingeordnet (`eval/reviewed.json`). Eine Gegenprüfung durch einen Menschen steht aus.

## Was das nicht zeigt

- Bei 67 der 147 und allen 61 PDFs aus Lauf 2 wurde die Seite aus dem XML erzeugt. Aussagekräftiger ist deshalb Lauf 1.
- Steht der falsche Wert an anderer Stelle auf der Seite, wird er oft übersehen: in 121 von 538 Fällen im ersten Lauf.
  Typisch ist die USt-IdNr. des Käufers.
- Vorzeichen, Positionen und Scans werden nicht geprüft. Unsichtbarer Text im PDF zählt als gelesen.

## Ausführen

```
python -m http.server 8000     # dann http://localhost:8000 öffnen
npm ci && npm test             # Tests, ohne Netz
npm run corpus && npm run eval # Beispiele laden (64 MB), Auswertung wiederholen
```

Benötigt Node ab Version 22.13. Die Blindläufe liefen mit früheren Fassungen von `src/core.js`, ihre Ergebnisse stehen in
`eval/blind-runs.json`.

## Quellen

Abgerufen am 23. Dezember 2026.

- [ZUGFeRD/corpus](https://github.com/ZUGFeRD/corpus) (Apache-2.0), Stand 031269e. Daraus stammen die drei Beispiele der
  Webseite; in `examples/iban.pdf` ist die IBAN im XML ausgetauscht.
- [ZUGFeRD/mustangproject](https://github.com/ZUGFeRD/mustangproject) (Apache-2.0), Stand 15b7a0b, Beispiele zu ZUGFeRD 2.5.2
- [BMF-Schreiben vom 15. Oktober 2024][bmf24], III C 2 - S 7287-a/23/10001 :007, BStBl I S. 1320. Das
  [Schreiben vom 15. Oktober 2025][bmf25] übernimmt die Regel in Abschnitt 14.4 Abs. 3 UStAE.
- [pdf.js](https://github.com/mozilla/pdf.js) 6.5.438 (Apache-2.0), unverändert in `vendor/`

Code unter [MIT-Lizenz](LICENSE), `examples/` und `vendor/` unter Apache-2.0 ([Text](vendor/LICENSE)). Code und Auswertung sind mit KI-Unterstützung entstanden.

[bmf24]: https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2024-10-15-obligatorische-elektronische-rechnung.pdf?__blob=publicationFile
[bmf25]: https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-10-15-einfuehrung-obligatorische-e-rechnung.pdf?__blob=publicationFile&v=3
