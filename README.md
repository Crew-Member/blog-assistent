# KDSB Blog-Assistent

KI-gestützte Erstellung von Blogbeiträgen für mehrere WordPress-Websites (Kanzlei, Datenschutzberatung).
Mails, PDFs und Urteile per Drag & Drop hochladen → die KI schlägt Themen vor, recherchiert zu den
ausgewählten Themen im Web und schreibt einen Entwurf mit Quellen, Keywords und Meta-Daten.

## Stand: Meilenstein 3 + 4 (Bilder, WordPress-Entwürfe)

| Funktion | Stand |
|---|---|
| Websites mit Stilprofil (Zielgruppe, Ton, Leitfaden, Disclaimer) | ✅ |
| Beispielbeiträge als Stilvorlage: aus WordPress importieren (REST-API) oder einfügen; „Stil ableiten“ schlägt Tonalität und Leitfaden vor | ✅ |
| Upload per Drag & Drop: PDF, E-Mail (`.eml` und Outlook-`.msg`), Word (`.docx`), Text/Markdown/HTML, Bilder; PDF-/Word-Anhänge von Mails werden automatisch als eigene Unterlagen übernommen | ✅ |
| Analyse der Unterlagen → Themenvorschläge (Claude liest PDFs nativ) | ✅ |
| Web-Recherche mit Quellen (Claude-Websuche) | ✅ |
| Entwurf inkl. Fokus-Keyword, Nebenbegriffen, Slug, Meta-Description, Auszug, Quellenliste | ✅ |
| **Faktencheck** als eigener, unabhängiger KI-Durchlauf gegen Recherche **und Originalunterlagen**; korrigiert den Text (entfernen/entschärfen) und protokolliert jede Beanstandung | ✅ |
| **Belegprüfung im Code**: Aktenzeichen, Normen und Daten im Beitrag müssen in Recherche/Eckdaten/Unterlagen vorkommen, sonst Hinweis „bitte prüfen“ | ✅ |
| **SEO-Checkliste** (Titel-/Meta-Länge, Keyword in Titel/Meta/Einstieg/Slug, Textlänge, Zwischenüberschriften) | ✅ |
| Vorschau und manuelle Bearbeitung im Browser | ✅ |
| Disclaimer + „Stand“-Datum werden vom System angehängt, nicht von der KI | ✅ |
| **Beitragsbild**: Die KI schreibt Bild-Prompt (Illustration oder Foto), Alt-Text und Bildunterschrift – ohne erkennbare Personen, Text oder Logos | ✅ |
| Bild automatisch erzeugen über **Supermachine** (`IMAGE_PROVIDER=supermachine`) oder **OpenAI**; weitere Anbieter über die Schnittstelle `ImageProvider` anschließbar | ✅ (nur mit eigenem Key) |
| Alternativ: lizenzfreie Fotos suchen (Links zu Pexels/Unsplash/Pixabay) oder eigenes Bild hochladen – Quelle und Lizenz sind Pflichtangabe | ✅ |
| **KI-Kennzeichnung**: Bildunterschrift „Bild: KI-generiert“ (pro Website abschaltbar) und IPTC-Vermerk im PNG | ✅ |
| Beitragsbild wird mit Alt-Text und Unterschrift in die WordPress-Mediathek geladen und als Beitragsbild gesetzt | ✅ |
| **WordPress-Anbindung**: Beitrag per Knopfdruck als **Entwurf** anlegen (Titel, Inhalt, Slug, Auszug, Kategorien, Schlagwörter, Rank-Math-Felder); erneutes Senden aktualisiert denselben Entwurf, veröffentlichte Beiträge werden nie angefasst | ✅ |
| **Kategorien**: Die KI schlägt aus den vorhandenen Kategorien der Website passende vor (vorausgewählt) und kann bis zu zwei neue vorschlagen, die nur nach ausdrücklicher Bestätigung angelegt werden | ✅ |
| Veröffentlichen/Planen aus dem Tool heraus | bewusst nicht vorgesehen – das erfolgt in WordPress |
| Bestehende Beiträge überarbeiten (aktualisieren) | geplant |

### Bilder

- Claude erzeugt keine Bilder, sondern schreibt den **Prompt**. Erzeugt wird das Bild von einem Bildanbieter (`IMAGE_PROVIDER`, `IMAGE_API_KEY`, `IMAGE_MODEL`, `IMAGE_QUALITY` in der `.env`). Ohne Anbieter lässt sich der Prompt in jedem anderen Bilddienst verwenden; das Ergebnis lädt man am Beitrag hoch.
- **Supermachine** (`IMAGE_PROVIDER=supermachine`, `IMAGE_API_KEY` = Key aus dem Supermachine-Profil): Das Tool startet den Auftrag (`POST /v1/generate`), fragt alle 2,5 Sekunden nach (`GET /v1/images?batchId=…`, höchstens 4 Minuten) und lädt das fertige Bild; die Bildadresse wird nur abgerufen, wenn sie öffentlich und https ist. Standardmodell „Supermachine NextGen“, Standardgröße 1024×768 (`IMAGE_MODEL`, `IMAGE_WIDTH`, `IMAGE_HEIGHT`). Jedes Bild verbraucht Credits. Ein Negativ-Prompt wird nicht mitgesendet (nicht dokumentiert), die Motivregeln stecken im Prompt – Bilder bitte vor der Veröffentlichung ansehen. Ob Bilder kommerziell genutzt werden dürfen, hängt vom Tarif ab und steht in den Supermachine-Nutzungsbedingungen.
- Das OpenAI-Bildmodell (Standard `gpt-image-2`; `gpt-image-1` wurde von OpenAI am 23.10.2026 abgeschaltet und wird bei Bedarf automatisch durch `gpt-image-2`, `gpt-image-2.5-flare` bzw. `gpt-image-2.5-sunburst` ersetzt; eigene Angabe über `IMAGE_MODEL`) verlangt bei OpenAI eine **verifizierte Organisation**; Kosten fallen pro Bild an (je nach Qualität). Die Anzeige beim Start nennt Anbieter und Modell.
- **Lizenz:** Bei Uploads ist die Angabe von Quelle und Lizenz Pflicht und wird gespeichert (auch in der WordPress-Mediathek). Ob ein Bild kommerziell nutzbar ist, richtet sich nach den Bedingungen des jeweiligen Anbieters bzw. der Stockfoto-Seite und muss selbst geprüft werden.
- **Kennzeichnung:** KI-generierte Bilder erhalten in der Bildunterschrift „Bild: KI-generiert“ (pro Website abschaltbar) und – bei PNG – einen IPTC-Vermerk (`DigitalSourceType = trainedAlgorithmicMedia`) in der Datei. Das ist ein einfacher Metadaten-Vermerk, **keine** kryptografisch signierte Herkunftsangabe (C2PA). Ob und wie die Kennzeichnung rechtlich nötig ist (u. a. KI-Verordnung), ist im Einzelfall zu klären.
- Prompts enthalten fest die Vorgabe „kein Text, keine Logos, keine erkennbaren Personen“; der Bildupload wird an den Dateikopfzeichen geprüft (nur PNG/JPEG/WebP, höchstens 10 MB).
- Die Bildgenerierung (Supermachine und OpenAI) ist bisher **nur mit simulierten Antworten getestet**, nicht mit einem echten Bildanbieter; die Supermachine-Anbindung folgt der veröffentlichten API-Dokumentation. Den IPTC-Vermerk schreibt das Tool in PNG- und JPEG-Dateien.

### WordPress einrichten

1. In WordPress: Benutzer → Profil → **Anwendungspasswörter** → neues Passwort erzeugen (wird nur einmal angezeigt).
2. Im Tool: Websites → Bearbeiten → Adresse (**https://…**), WordPress-Benutzername und Anwendungspasswort eintragen, speichern, **„Verbindung testen“**.
3. Am fertigen Beitrag: **„An WordPress senden (als Entwurf)“**, Kategorien prüfen, bestätigen. Danach führt ein Link in den WordPress-Editor.

Das Passwort wird mit einem aus `SESSION_SECRET` abgeleiteten Schlüssel verschlüsselt gespeichert (AES-256-GCM) und nie in API-Antworten ausgegeben; wird das `SESSION_SECRET` geändert, muss es neu eingegeben werden. Zugangsdaten gehen nur an die eingetragene https-Adresse, Weiterleitungen werden bewusst nicht befolgt. Für neue Kategorien braucht der WordPress-Benutzer das Recht „Kategorien verwalten“ (Rolle Redakteur oder höher).

**Rank Math:** Meta-Description und Fokus-Keyword werden über die Rank-Math-Schnittstelle (`/wp-json/rankmath/v1/updateMeta`) gesetzt. Das ist bisher **nur gegen simulierte Antworten getestet, nicht gegen eine echte Rank-Math-Installation**. Schlägt es fehl oder wird Rank Math nicht erkannt, meldet das Tool das offen und die Felder werden im WordPress-Editor von Hand eingetragen.

Aus Mails werden Betreff, Absender, Datum und Text gelesen; PDF-, Word- und Textanhänge (höchstens fünf, je 25 MB) kommen als eigene Unterlagen dazu. Logos, Bilder und HTML-Anhänge werden bewusst nicht übernommen. Die `.msg`-Unterstützung ist bisher nur mit selbst erzeugten Testdateien geprüft, nicht mit echten Outlook-Mails.

### Vergleich mit den Top-Ergebnissen

Vor dem Schreiben sucht die KI per Websuche die stärksten deutschsprachigen Treffer zum Suchbegriff (das erste Keyword des Themas). Das Tool ruft bis zu sechs dieser Seiten selbst ab (nur öffentliche Adressen, Zeitlimit, ohne Plattformen und die eigene Website) und misst Wortzahl und Zwischenüberschriften. Die KI leitet daraus Suchintention, einen Zielumfang und häufig behandelte Aspekte ab; der Schreib-Prompt bekommt sie als Orientierung (der Stilleitfaden hat Vorrang). Die Auswertung steht am Beitrag („Vergleich mit den Top-Ergebnissen“). Pro Website abschaltbar (kostet eine zusätzliche Websuche je Beitrag). Die Treffer stammen aus einer KI-Websuche, nicht aus Googles Ergebnisliste.

### Themenideen (Themen-Scout)

Unter „Themenideen“ lässt sich je Website der Themen-Scout einschalten (Standard: aus). Er sucht wöchentlich (oder per „Jetzt nach Themen suchen“) mit der Websuche nach aktuell relevanten Themen aus deinem **Themenportfolio**: neue Urteile, Gesetzesänderungen, Fristen, Verlautbarungen der Aufsichtsbehörden, Berichterstattung. Grundlage sind das Textfeld „Themenportfolio“ bei der Website und die Kategorien der Website (mit Anzahl der Beiträge); vorhandene Beiträge und abgelehnte Ideen werden ausgelassen. Jede Idee hat Dringlichkeit, Begründung („Warum jetzt“), Nutzen, Suchbegriff und Quellen. „Beitrag dazu erstellen“ startet den Beitrag mit diesen Angaben als Ausgangsmaterial. Optional ist die **Google Search Console** angebunden: Der Scout liest die echten Suchanfragen der Website (letzte 28 Tage gegen die 28 Tage davor, Daten etwa 3 Tage alt), findet wachsende Begriffe und Lücken (viele Einblendungen, Platz 11 oder schlechter) und zeigt sie als „Suchdaten“ an der Idee. Einrichtung: In der Google Cloud Console ein Projekt mit aktivierter „Google Search Console API“ und ein Dienstkonto samt JSON-Schlüssel anlegen, die E-Mail-Adresse des Dienstkontos in der Search Console unter Einstellungen → Nutzer und Berechtigungen (Berechtigung „Eingeschränkt“) eintragen, die JSON-Datei in den Ordner `secrets` legen (wird nicht ins Git übernommen) und bei der Website die Property eintragen (z. B. `https://kirmse.eu/`). Der Schlüssel wird automatisch gefunden (oder per `GSC_KEY_FILE` in der `.env`). Dieselben Daten fließen in **Überarbeitungen** ein: Für den überarbeiteten Beitrag liest das Tool die Suchanfragen, über die genau diese Seite gefunden wird (mit Trend und „Chancen“, also vielen Einblendungen bei schlechter Platzierung) und verwandte Begriffe der Website, bei denen die Seite nicht auftaucht; die KI wählt das Fokus-Keyword bevorzugt daraus und deckt wichtige Anfragen im Text ab. Allgemeine Suchvolumina (Keyword-Planer-Daten) kennt der Scout nicht; sie hinken monatlich hinterher. Kosten: eine Websuche mit dem leichten Modell je Lauf.

**Eigene Themen:** Im Feld „Eigenes Thema oder Stichworte“ kannst du selbst etwas vorgeben. „Dazu nach Themen suchen“ startet eine gezielte Suche (auch bei ausgeschaltetem Scout, Kosten wie ein Lauf) und fügt die Vorschläge der Liste hinzu („Gezielt gesucht“). „Nur als Idee merken“ speichert dein Thema ohne Suche („Eigener Vorschlag“). Gezielt gesuchte und eigene Ideen bleiben beim automatischen Lauf erhalten.

### Überarbeitungen in WordPress übernehmen

Bei einer Überarbeitung gibt es einen Hauptknopf **„Beitrag in WordPress aktualisieren“**:

- **Normaler Beitrag:** Nach einer Rückfrage wird der veröffentlichte Beitrag mit dem neuen Text überschrieben (Titel, Text, Auszug, SEO-Felder, Beitragsbild). Datum, Adresse, Kategorien, Schlagwörter und Status bleiben; WordPress behält den alten Stand in den Versionen. Die „Stand“-Zeile nennt das Datum der Erstveröffentlichung.
- **Beitrag mit Seitenbaukasten (Elementor, Divi, WPBakery, Beaver Builder):** Dort zeigt die Website den Inhalt des Baukastens, nicht den Beitragstext. Das Tool erkennt das und zeigt stattdessen die Schritte *Text kopieren → Beitrag im Baukasten öffnen → im Textblock einfügen und speichern*. Der kopierte Text entspricht dem, was an WordPress ginge (inklusive Hinweis auf ein KI-Bild).
- Unter „Weitere Möglichkeiten“: **als neuen Entwurf senden** (Original bleibt unberührt, optional mit dem Datum des Originals) und – bei Baukasten-Beiträgen – den Beitragstext trotzdem ersetzen.

### Bildstudio

Unter **Bildstudio** lässt sich ein beliebiges Foto (Upload oder Drag & Drop, PNG/JPEG/WebP, bis 10 MB) im **Bildstil der gewählten Website** umgestalten (Websites → Bearbeiten → „Bildstil für Beitragsbilder“). Das Tool schickt das Foto zusammen mit dem Bildstil an die Bildbearbeitung des Anbieters; Motiv und Aufbau bleiben, Licht, Farben und Textur ändern sich. Voraussetzung ist `IMAGE_PROVIDER=openai` (Supermachine bietet keine Bildbearbeitung). Vor jeder Bearbeitung ist zu bestätigen, dass keine erkennbaren Personen zu sehen sind oder die Rechte vorliegen. Das Ergebnis ist KI-bearbeitet und in der Datei entsprechend vermerkt; es lässt sich herunterladen oder direkt als Beitragsbild eines fertigen Beitrags übernehmen. Kosten: wie ein erzeugtes Bild (`IMAGE_COST_USD`), auf der Seite „Kosten“ als „Foto im Bildstil umgestalten“.

### Keyword-Dichte

Die KI soll das Fokus-Keyword wörtlich mit einer Dichte von etwa 1,0 bis 1,5 % einsetzen. Weil Sprachmodelle dabei oft zu wenig liefern, prüft das Tool jeden Entwurf (ab 300 Wörtern): Liegt die Dichte unter 0,9 %, bittet es die KI einmal, das Keyword an passenden Stellen auf etwa 1,25 % zu erhöhen, ohne neue Aussagen. Das Ergebnis wird nur übernommen, wenn Links, Überschriften und Umfang gleich bleiben und die Dichte tatsächlich gestiegen ist; sonst bleibt der ursprüngliche Text. Die SEO-Prüfung am Beitrag zeigt die Dichte mit Anzahl und Prozentwert. Kosten: bei zu dünnem Text ein zusätzlicher Aufruf wie beim „Mit KI nachschärfen“.

### Beitragsaufbau und Bilder

Für jede Website lässt sich unter „Bildstil für Beitragsbilder“ eine allgemeine Vorgabe hinterlegen (Stil, Farbwelt, Motivwelt, Perspektive, was vermieden werden soll). Sie gilt verbindlich für jeden KI-Bildvorschlag dieser Website; die Regeln zu Schrift, Logos und realen Personen bleiben unberührt.

Pro Website lassen sich zwei Strukturelemente einschalten (Standard: an): **„Das Wichtigste in Kürze“** (3 bis 4 knappe Punkte direkt nach dem Einstieg) und **„Häufige Fragen“** (3 bis 4 Leserfragen mit kurzen Antworten am Ende). Zwischenüberschriften nennen das konkrete Thema statt allgemeiner Schlagwörter; bei Fristen, Beträgen oder Gegenüberstellungen darf die KI eine Tabelle setzen. Beitragsbilder werden beim Senden an WordPress auf höchstens 1600 Pixel Breite verkleinert und als JPEG gespeichert (der KI-Vermerk in der Datei bleibt erhalten); das Original im Tool bleibt unverändert.

### SEO-Potenziale und Rückwärts-Verlinkung

Auf der Seite **Überarbeiten** zeigt die Karte **SEO-Potenziale** (nur bei eingetragener Search-Console-Property), welche veröffentlichten Beiträge sich am meisten lohnen: Beiträge kurz vor der ersten Google-Seite (Position 7 bis 20), Beiträge mit vielen Einblendungen und wenigen Klicks, Rückgänge gegenüber den 28 Tagen davor und Beiträge, die sich bei derselben Suchanfrage gegenseitig Platzierungen wegnehmen. Die Analyse nutzt nur Daten der Search Console und kostet nichts; die genannten Klickzahlen sind grobe Schätzungen. „Überarbeitung starten“ übernimmt eine fertige Anweisung, und die Suchdaten der Seite fließen wie sonst in die Überarbeitung ein.

Bei einem ausgewählten Beitrag findet **Rückwärts-Verlinkung** (aufklappbar) Stellen in älteren Beiträgen, an denen ein Link auf diesen Beitrag den Lesern hilft: pro älterem Beitrag ein fertiger Satz mit Link, die Stelle im Text und eine Begründung. Beiträge, die schon verlinken, scheiden aus; Vorschläge mit falschem Linkziel oder geringer Relevanz werden verworfen. Das Tool ändert nichts selbst – du fügst den Satz im Editor ein (bei Elementor-Beiträgen im Elementor-Editor). Kosten: ein kurzer Aufruf des leichten Modells.

### Schlussabsatz je Hauptkategorie

Der feste Schlussabsatz einer Website kann die Platzhalter `{{url}}` und `{{bereich}}` enthalten. Im Feld „Zielseiten je Hauptkategorie“ steht je Zeile `Kategorie | Adresse | Linktext`, dazu eine Zeile `Standard`. Beim Erzeugen des Entwurfs gilt die Standard-Zeile; beim Senden an WordPress wird der Absatz gegen die Zeile der gewählten Hauptkategorie ausgetauscht (ohne passende Zeile bleibt der Standard). Wurde der Absatz im Entwurf von Hand geändert, bleibt er unverändert.

### Links im Beitrag

**Zitierte Urteile werden verlinkt**, sobald die Recherche eine Adresse dazu gefunden hat: bevorzugt auf die Website des Gerichts (BGH, BAG, BVerfG, EuGH, Landesjustiz), sonst rechtsprechung-im-internet.de bzw. eine Rechtsprechungsdatenbank. Das Tool ergänzt solche Links selbst, wenn das Aktenzeichen im Text steht und eine passende Quelle in der Recherche vorkommt (erste Fundstelle, nie in bestehenden Links). Dazu kommen 3 bis 5 weitere ausgehende Links (höchstens 8 externe insgesamt), höchstens 2 interne. Bevorzugt werden Primärquellen (Gerichte, Gesetze und Rechtsprechungsdatenbanken, Datenschutzbehörden, beck-online, Wolters Kluwer). Fehlen sie, dürfen allgemeine Infoportale, Presse und Fachblogs auffüllen – aber nur Adressen, die die Recherche tatsächlich gefunden hat (keine erfundenen URLs), nie die im Wettbewerbsvergleich ausgewerteten Konkurrenzseiten und nie soziale Netzwerke oder Shops. Alles andere verliert den Link (der Text bleibt). Interne Links nur auf bekannte Seiten der Website.

### Kennzeichnung KI-generierter Beitragsbilder

Ist das Beitragsbild KI-generiert (oder beim Upload als KI-generiert markiert) und die Kennzeichnung bei der Website eingeschaltet (Standard), geschieht beim Senden an WordPress dreierlei: die Bildunterschrift bekommt „Bild: KI-generiert“, die Bilddatei einen Metadaten-Vermerk und der Beitrag einen **sichtbaren Hinweis vorn im Text** („Beitragsbild: KI-generiert.“, Wortlaut pro Website einstellbar). Der Hinweis wird nur beim Versand eingefügt und nicht im Entwurf gespeichert; wird das Bild durch ein eigenes Foto ersetzt, entfällt er. Beiträge ohne KI-Bild bekommen keinen Hinweis. Ob und wie gekennzeichnet werden muss, ist eine rechtliche Frage; der Standardwortlaut ist ein Vorschlag.

### Kosten

Jeder KI-Aufruf wird mit Tokens und Websuchen protokolliert; die Seite **Kosten** zeigt die Summen je Schritt, Website und Beitrag, am Beitrag steht „Kosten dieses Beitrags“. Die Euro-/Dollarbeträge sind Schätzungen aus den Preisen in der `.env` (`AI_PRICE_INPUT_PER_MTOK`, `AI_PRICE_OUTPUT_PER_MTOK`, `AI_PRICE_SEARCH_PER_1000`, optional `IMAGE_COST_USD`). Bitte mit der aktuellen Preisliste des Anbieters abgleichen; maßgeblich ist die Rechnung. Erfasst wird ab Einführung der Übersicht.

### Kosten senken

Die größten Posten sind meist die Websuchen (Recherche, Wettbewerbsvergleich) und der lange Text mit Faktencheck. Stellschrauben in der `.env`: `AI_MODEL_LIGHT` (günstigeres Modell für Wettbewerb, Titel, Kategorien, Stil, Radar; läuft zusätzlich mit niedriger Denktiefe `AI_EFFORT_LIGHT`), `AI_MODEL_RESEARCH` (günstigeres Modell nur für die Recherche), `RESEARCH_MAX_SEARCHES` (weniger Suchen je Schritt), `AI_EFFORT` (Denktiefe des Hauptmodells). Bei **Überarbeitungen** läuft die Recherche automatisch mit höchstens 4 Suchen und ohne Wettbewerbsvergleich; für den Faktencheck werden höchstens 4 Primärquellen mit begrenzter Länge abgerufen. Pro Website lässt sich der Wettbewerbsvergleich abschalten, der Aktualisierungsradar ebenso. Die Seite **Kosten** zeigt je Schritt, was ein Beitrag kostet.

### Wie der Faktencheck arbeitet

1. Ein zweiter Claude-Durchlauf bekommt den Entwurf, die Recherchenotizen, die Eckdaten und die Originalunterlagen (PDFs/Mails) und prüft jede Tatsachenbehauptung. Als belegt gilt nur, was dort steht.
2. Beanstandete Aussagen werden entfernt, entschärft oder (nur wenn unverzichtbar) markiert; der korrigierte Text ersetzt den Entwurf.
3. Unabhängig davon prüft der Code, ob jedes Aktenzeichen, jede Norm und jedes Datum im Text auch in den Belegen vorkommt. Nicht Auffindbares erscheint unter „Offen – bitte prüfen“.
4. Status am Beitrag: *bestanden*, *korrigiert*, *bitte prüfen* oder *nicht durchgeführt* (z. B. API-Fehler – der Entwurf bleibt dann erhalten, ist aber als ungeprüft gekennzeichnet).

Der Faktencheck verringert das Risiko falscher Angaben, ersetzt aber nicht die fachliche Prüfung vor der Veröffentlichung.
Er kennt nur das, was in den Belegen steht; PDFs liest Claude, die Belegprüfung im Code sieht aber nur Text (Recherche, Eckdaten, Mails/Word).

**Hinweis zum Teststand:** Der gesamte Ablauf ist automatisiert und im Browser mit der Platzhalter-KI
(`AI_PROVIDER=fake`) getestet. Die echten Claude-Aufrufe (`src/ai/claude.ts`) sind gegen die SDK-Typen
geprüft, aber noch nicht mit einem echten API-Key gelaufen – das ist der erste Schritt nach dem Einrichten.
Ebenso ist der WordPress-Import nur gegen simulierte Antworten getestet.

## Architektur

- `packages/api` – Node.js/TypeScript/Fastify, Prisma/PostgreSQL, Hintergrund-Worker (Warteschlange über Statusfelder in der DB)
- `packages/web` – React/Vite
- Ablauf: `Submission` (Upload) → `analyze` → `Topic`s → Klick „Beitrag erstellen“ → `Post` `QUEUED` → `research` (Websuche) → `draft` → `DRAFT_READY`
- KI-Zugriff nur über das Interface `AiService` (`src/ai/types.ts`): `ClaudeAiService` (echt) und `FakeAiService` (Platzhalter für Tests/Ausprobieren)
- Prompts liegen gesammelt in `packages/api/src/ai/prompts.ts`
- Testdaten: `packages/api/src/fixtures/` enthält zwei echte Beiträge (OLG Naumburg, Deutsche Wohnen) für die Belegprüfung

### Originalquellen (Urteil per Link)

Links im Hinweisfeld des Uploads (z. B. das Urteil auf der Seite des Gerichts) ruft das Tool bei der Analyse selbst ab (jede öffentliche Adresse außer Bezahlportalen, HTML bis 150.000 Zeichen, PDF bis 12 MB) und speichert sie als Unterlage („Link: …“). Ein Upload ist auch nur mit Link möglich. Der **Entwurf** erhält jetzt die Originalunterlagen (Urteil, Mail, PDF) und orientiert sich hauptsächlich an deren Wortlaut; die Recherche ergänzt nur. Ist ein Link nicht abrufbar, steht das als Hinweis auf der Upload-Seite (bei reinem Link-Upload als Fehler): dann das Original als PDF hochladen. Meta-Sätze wie „Das Original-Urteil stand nicht zur Verfügung“ gehören nicht in den Beitragstext. Mehrkosten: Der Entwurf liest die Unterlagen mit (je nach Länge einige Cent).

### Auffindbarkeit für Suchmaschinen und KI

- **Echte Fragen aus der Search Console:** Vor dem Schreiben sucht das Tool unter den Suchanfragen der letzten 28 Tage die als Frage formulierten, die zum Thema passen (Wortstamm-Abgleich mit Titel und Stichwörtern; allgemeine Rechtswörter wie „Recht“ oder „Pflicht“ allein genügen nicht), und gibt die stärksten (bis zu 8, ab 5 Einblendungen) dem Entwurf für Fragenabschnitt und Überschriften mit. Sie stehen in den Recherchenotizen („Fragen aus der Search Console …“). Ohne Property oder ohne Treffer ändert sich nichts.
- **Antwort zuerst:** Neue Regel im Entwurfs-Prompt: Jeder Abschnitt beginnt mit der direkten Antwort auf die Überschrift, Begriffe werden einmal definiert, Zahlen und Fristen stehen in vollständigen Sätzen, Kernaussagen sind einzeln zitierbar.
- **Auffindbarkeits-Check** (Websites → Bearbeiten → „Auffindbarkeit“, `POST /api/sites/:id/visibility`): liest robots.txt (Googlebot, Bingbot, OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot), Sitemap, llms.txt, Startseite und den neuesten Beitrag (noindex, Canonical, Meta-Description, H1, Open Graph, JSON-LD mit Artikel, Autor und Daten). Nur lesend und kostenlos; Abrufe laufen über den Schutz gegen interne Adressen.

### Themencluster

Unter „Themenideen“ ordnet die Karte „Themencluster“ (`GET /api/sites/:id/clusters`, `POST /api/sites/:id/clusters/analyze`) die veröffentlichten Beiträge (bis 200) Themenfeldern zu. Eine KI-Anfrage mit dem leichten Modell (Schritt „Themencluster“) bildet 3 bis 8 Cluster, nennt je Cluster die Hauptseite (vorhandener Beitrag oder Vorschlag) und fehlende Unterthemen; ungültige Nummern, Doppelzuordnungen und „Lücken“, die schon als Beitragstitel existieren, werden verworfen. Die interne Verlinkung liest das Tool aus dem Beitragstext (`_fields=link,content`, je 25 Beiträge) und zeigt je Cluster, welche Beiträge die Hauptseite verlinken. Lücken lassen sich mit `POST /api/clusters/:id/gaps/:index/idea` als Idee (Herkunft „cluster“) übernehmen. Mit Search Console fließen Suchanfragen in die Gewichtung ein. Neue Tabelle `TopicCluster` (Migration `20261204120000_themencluster`).

### Lernen aus Korrekturen

Beim Fertigstellen eines Entwurfs speichert das Tool die KI-Fassung (`Post.originalFields`: Titel, Meta-Description, Auszug, Text); Anweisungen an „Mit KI nachschärfen“ landen in `Post.refineLog`. Unter Websites → Bearbeiten → „Aus meinen Korrekturen lernen“ (`GET /api/sites/:id/learn`, `POST …/learn/analyze`, `POST …/learn/dismiss`) vergleicht das Tool Blockweise (Absätze, Überschriften, Listenpunkte; ohne Fußzeile) die KI-Fassung mit dem Endstand, paart Streichungen und Ergänzungen bei hoher Wortüberdeckung zu Ersetzungen und schickt bis zu 10 Beiträge (je höchstens 14 Änderungen) an die KI (Schritt „Lernen aus Korrekturen“, leichtes Modell). Die KI liefert höchstens 8 Regelvorschläge mit Beispiel und Beleganzahl; Einzelkorrekturen und Fakten ignoriert der Prompt. Der Nutzer wählt aus, die Regeln werden im Formular an den Stilleitfaden angehängt und gelten erst nach „Speichern“. Ausgewertete Beiträge werden mit `learnedAt` markiert. Neue Spalten in `Post` und `Site` (Migration `20261205120000_lernen_aus_korrekturen`); Beiträge, die vor diesem Stand erstellt wurden, haben keinen Vergleichsstand.

### Textbearbeitung und Nachschärfen

Der Reiter „Text“ bearbeitet den Beitrag direkt in der Ansicht (`contentEditable`, bereinigt auf die erlaubten Tags: h2, h3, p, ul, ol, li, strong, em, blockquote, a, Tabellen; der Server bereinigt beim Speichern zusätzlich) mit Formatierleiste, Gliederung (Sprung zu H2/H3), Suche in Ansicht und Quelltext und mitlaufender Speichern-Leiste. Der HTML-Quelltext bleibt als zweite Ansicht erhalten (mit Zeilenumbrüchen je Block). Beim KI-Nachschärfen hat eine ausdrückliche Anweisung Vorrang vor dem Stilleitfaden (auch Eigenwerbung); Adressen und Domains, die die Anweisung nennt, dürfen verlinkt werden (`namedTargets`, `allowedHosts` in der Linkregel), alle anderen neuen Links werden weiterhin entfernt.

### Abgleich der Themenideen mit dem Blog

`GET /api/sites/:id/ideas/similar` (optional `?refresh=1`) vergleicht die offenen Ideen mit den veröffentlichten Beiträgen der Website (bis 300, 15 Minuten im Speicher gehalten): Anteil der eigenständigen Themenwörter (Wortstämme, ohne allgemeine Rechtswörter) der Idee in Titel bzw. Auszug eines Beitrags; ab 0,5 „ähnlich“, ab 0,75 „sehr ähnlich“ (bei drei oder mehr Themenwörtern müssen mindestens zwei übereinstimmen). Die Ideenliste zeigt die Treffer mit Link, bei „sehr ähnlich“ fragt „Beitrag dazu erstellen“ nach. Kein KI-Aufruf, keine Kosten.

### Faktencheck nur für geänderte Stellen

Bei Überarbeitungen vergleicht das Tool die obersten Blöcke (p, Überschriften, Listen, Zitate, Tabellen) des neuen Entwurfs mit dem veröffentlichten Original (`lib/checkscope.ts`): Ein Abschnitt gilt als unverändert, wenn sein Text im Original vorkommt oder einem Originalabschnitt fast gleicht (Wortüberdeckung ab 0,9) und dieselben Zahlen/Daten/Aktenzeichen enthält. Nur die übrigen gehen, mit Markern `<!--bN-->`, an den Faktenprüfer; seine korrigierten Abschnitte werden zurückgemischt (fehlende oder vertauschte Marker → voller Faktencheck). Die Fundstellenprüfung im Code zählt Treffer im Originaltext als Beleg. Ohne Änderungen entfällt der KI-Aufruf. Bei mehr als 60 % geänderten Zeichen, weniger als 4 Blöcken oder `fullCheck: true` (Haken „Faktencheck für den ganzen Text“ beim Start der Überarbeitung) wird alles geprüft. `StoredFactCheck.scope` hält fest, wie viele Abschnitte geprüft wurden. Neue Beiträge werden immer ganz geprüft. Die Ersparnis liegt bei Ausgabe und Beitragstext; Recherchenotizen und Unterlagen gehen weiterhin vollständig mit.

### Vorgemerkt (noch nicht gebaut)

- **Teasertexte für LinkedIn und Newsletter** zu jedem Beitrag (kurz, sachlich, im Ton der Website, mit Link, ohne neue Aussagen). Wird nur gebaut, wenn mindestens ein Kanal tatsächlich bespielt wird (Entscheidung offen).
- **Ergebnisse je Beitrag:** Einblendungen, Klicks und Position vier bis acht Wochen nach Veröffentlichung, Markierung von Beiträgen, die nachlegen sollen (sobald genug neue Beiträge online sind).
- **Nachträgliches Umschalten „KI-generiert“** für hochgeladene Beitragsbilder in der Oberfläche.

### Eigenen Text übernehmen

Startseite → „Eigenen Text übernehmen“ (`POST /api/sites/:siteId/own-posts`, multipart: `file` (.md/.markdown/.txt/.html/.docx) oder `text`, optional `title`, `focusKeyword`). Der Text wird in bereinigtes Beitrags-HTML umgesetzt (`lib/owntext.ts`: Markdown über `marked`, Word über `mammoth`; erste H1 = Titel, weitere h1 → h2, h4 und tiefer → h3), als Unterlage gespeichert und als Beitrag mit `source = "own"` angelegt. Der Worker ruft statt Recherche, Entwurf und Faktencheck nur `seoForText` auf (leichtes Modell, Schritt „SEO-Angaben zu eigenem Text“): Titel (unverändert, wenn er passt), Meta-Description, Fokus-Keyword (kommt im Text vor), Slug, Auszug, Schlagwörter und Hinweise zur Auffindbarkeit (Recherchenotizen). Der Text selbst bleibt wie geschrieben; Schlussabsatz, Stand-Zeile, Disclaimer und Normlinks fügt das System wie üblich an. Faktencheck: „nicht durchgeführt“. „Neu erstellen“ baut den Beitrag aus dem gespeicherten Originaltext neu. Migration `20261230120000_eigener_text`, neue Abhängigkeit `marked`.

### Normlinks (DSGVO, BDSG)

Beim Erstellen und bei der KI-Nachschärfung verlinkt das Tool Verweise wie „Art. 6 Abs. 1 lit. f DSGVO“ oder „§ 26 BDSG“ automatisch auf dsgvo-online.net (`/dsgvo/art-6-dsgvo/`, `/bdsg/26-bdsg/`). Es wird nur die erste Fundstelle je Norm verlinkt, nicht in Überschriften; vorhandene Links, die nur aus einer solchen Norm bestehen, werden auf dsgvo-online.net umgestellt. Normlinks zählen nicht gegen die Obergrenze externer Links. Bereits gespeicherte Beiträge bleiben unverändert.

### Website wechseln

Auf der Beitragsseite lässt sich ein Beitrag samt Upload auf eine andere Website verlegen („Falsche Website gewählt? Website wechseln“), solange kein Beitrag aus dem Upload an WordPress gesendet, überarbeitet oder in Arbeit ist. Disclaimer, Schlussabsatz und Datumszeile werden neu gesetzt, WordPress-Kategorien und Mediathek-Verknüpfung zurückgesetzt; der Text bleibt (Stil per KI-Nachschärfung anpassen).

## Windows: Doppelklick-Start

`start.cmd` doppelklicken. Die Datei erledigt der Reihe nach: Update holen (`git pull`), `.env` prüfen
(beim ersten Mal wird sie angelegt und im Editor geöffnet), Docker Desktop und Datenbank starten,
`npm install`, Datenbank-Änderungen anwenden, API und Oberfläche in zwei Fenstern starten und den Browser öffnen.
Bei jedem Problem bleibt das Fenster mit einer verständlichen Meldung offen. Beenden mit `stop.cmd`
(die Daten bleiben erhalten). Voraussetzungen: Node.js ab Version 20 und Docker Desktop.

`key-test.cmd` (Doppelklick) prüft den Anthropic-Zugang mit den Einstellungen aus der `.env`: gültiger Key? Workspace nötig? Modell und Guthaben in Ordnung? Es kostet praktisch nichts und zeigt den Key nie an. Auf der Kommandozeile: `npm run check:ai -w @blog/api`.

Die Skripte sind bisher nicht auf einem echten Windows-Rechner getestet.

## Schnellstart (Entwicklung)

```bash
cp .env.example .env        # im Projektstamm; dann ADMIN_PASSWORD, SESSION_SECRET, ANTHROPIC_API_KEY ausfüllen
docker compose up -d        # nur Postgres (Port 5433)
npm install
npm run prisma:migrate      # Schema anwenden (liest die .env im Projektstamm)
npm run dev:api             # http://localhost:3100
npm run dev:web             # http://localhost:5174 (Proxy auf die API)
```

Die `.env` wird automatisch geladen – von der API (`dev:api`, `start`) und von den Prisma-Skripten
(`prisma:migrate`, `prisma:deploy`). Dabei gilt:

- Gesucht wird im aktuellen Ordner und in bis zu drei Elternordnern, die `.env` im Projektstamm genügt also.
- Bereits gesetzte Umgebungsvariablen (Shell, Docker) haben Vorrang vor der Datei.
- Fehlen Pflichtwerte, nennt die API beim Start genau, welche, und ob/wo sie eine `.env` gefunden hat.
- Docker (`docker compose --profile app ...`) liest die `.env` selbst; dafür ist nichts weiter nötig.
- Meldet die API „This API key is not scoped to a workspace“, in der `.env` zusätzlich `ANTHROPIC_WORKSPACE_ID=wrkspc_…` setzen (ID des Workspaces aus der Anthropic Console) oder in der Console einen Key innerhalb eines Workspaces erstellen. Häufige API-Fehler (Key, Guthaben, Limit, Workspace) werden in der Oberfläche als verständlicher Hinweis angezeigt.
- Beim Start zeigt die API, welcher Key (nur Anfang/Ende und Länge) und welcher Endpunkt tatsächlich verwendet werden und woher der Key stammt. Eine gesetzte Systemvariable `ANTHROPIC_API_KEY` überstimmt die `.env` – dann erscheint eine Warnung. `ANTHROPIC_BASE_URL` und `ANTHROPIC_AUTH_TOKEN` aus der Umgebung werden bewusst ignoriert (Endpunkt: `AI_BASE_URL`).

Ohne API-Key ausprobieren: `AI_PROVIDER=fake` setzen – dann liefert die KI Platzhalter-Texte, der gesamte Ablauf ist trotzdem nutzbar.

Tests (brauchen eine erreichbare Postgres-DB):

```bash
DATABASE_URL=postgresql://blog:blog@localhost:5433/blog_assistent npm test
```

## Sicherung und Wiederherstellung (Windows)

- `start.cmd` sichert automatisch **einmal pro Tag** die Datenbank (Beiträge, Websites, Einstellungen) und die Bilder/Uploads, bevor Datenbank-Änderungen eingespielt werden. Es bleiben die letzten 14 Datenbank-Sicherungen.
- `backup.cmd` (Doppelklick) sichert sofort.
- Ziel ist standardmäßig der Ordner `backups` im Projektordner. Besser ein Ordner, der ohnehin gesichert wird: in der `.env` z. B. `BACKUP_DIR=C:\Users\NAME\OneDrive\Blog-Assistent-Backup`. Der Schlüssel `SESSION_SECRET` und die API-Schlüssel stehen in der `.env`, nicht in der Sicherung – die `.env` bitte getrennt aufbewahren (ohne `SESSION_SECRET` ist das gespeicherte WordPress-Passwort nicht mehr lesbar).
- Wiederherstellen: `restore.cmd backups\db-JJJJMMTT-HHMM.dump` (überschreibt die aktuelle Datenbank nach Rückfrage; Bilder neben der Sicherung werden zurückkopiert).

## Betrieb

```bash
docker compose --profile app up -d --build
```

Der Container hört nur auf `127.0.0.1:3100`. Für HTTPS und Domain (z. B. `blog.kdsb.gmbh`) im vorhandenen Caddy einen Block ergänzen:

```
blog.kdsb.gmbh {
	reverse_proxy 127.0.0.1:3100
}
```

(Läuft Caddy selbst in Docker, statt `127.0.0.1` den Host-Alias bzw. das gemeinsame Compose-Netzwerk verwenden.)

## Sicherheit und Datenschutz

- Nur ein Benutzer: Login per Passwort (`ADMIN_PASSWORD`), signiertes httpOnly-/SameSite-Strict-Cookie, Login-Drosselung. Das Passwort nur über HTTPS eingeben.
- Hochgeladene Unterlagen und Texte gehen zur Verarbeitung an die Anthropic-API. Die Unterlagen sollen keine vertraulichen Mandantendaten enthalten.
- Vom Modell erzeugtes HTML wird serverseitig auf eine kleine Tag-Menge bereinigt.
- Der WordPress-Import ruft nur öffentliche Adressen ab (interne/private IP-Bereiche und Weiterleitungen dorthin werden blockiert).
- Inhalte immer vor Veröffentlichung fachlich prüfen – die KI kann sich bei Rechtsfragen irren.
