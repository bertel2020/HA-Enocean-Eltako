# Einlernfunktionen der Eltako-Aktoren Baureihe 14 und FUD61NPN

[English](teach_in.md)

Welche Einlernfunktion am Aktor für welchen Einlern-Button einer Geräteseite einzustellen
ist. Entnommen aus den Bedienungsanleitungen FSR14-4x (30014001-6), FUD14 (30014005-3),
FSB14 (30014004-7), FHK14 (30014014-1) und FUD61NPN-230V (30100835-9, Geräte ab
Fertigungswoche 01/17). Andere Stände und die übrigen Aktoren der Baureihen 61/62 nummerieren
ihre Funktionen anders: im Zweifel die Anleitung des eigenen Geräts prüfen.

## Ablauf

1. Nur FSR14-4x: mit dem unteren Drehschalter den Kanal wählen (1 bis 4 oder 1..4).
2. Den oberen Drehschalter auf die Einlernfunktion aus der Tabelle stellen.
3. Den mittleren Drehschalter auf **LRN** stellen; die LED blinkt ruhig.
4. Das Einlern-Telegramm aus Home Assistant senden: **Einlernen** beim Gerät im Panel oder
   der Einlern-Button auf seiner Geräteseite (standardmäßig deaktiviert). Die LED erlischt.
5. Für weitere Sender den mittleren Drehschalter kurz von LRN wegdrehen und bei 2.
   beginnen. Danach die Drehschalter wieder auf ihre Betriebsstellungen (AUTO, Zeiten)
   stellen.

Damit der Aktor mit einem Bestätigungstelegramm antwortet, braucht er eine Geräteadresse,
und der obere Drehschalter des FAM14 muss beim Einlernen auf Position 2 stehen.

### FUD61NPN

Beim FUD61NPN sind die Rollen der Drehschalter vertauscht:

1. Den **unteren** Drehschalter auf die Einlernfunktion aus der Tabelle stellen. Die LED
   blitzt kurz auf, sobald ein neuer Bereich erreicht ist.
2. Den **oberen** Drehschalter auf **LRN** stellen; die LED blinkt ruhig.
3. Das Einlern-Telegramm aus Home Assistant senden (Panel oder Button, wie oben). Die LED
   erlischt.
4. Für weitere Sender den oberen Drehschalter kurz von LRN wegdrehen und bei 1. beginnen.
   Danach beide Drehschalter wieder auf ihre Betriebsstellungen stellen (oben Mindesthelligkeit
   oder Dimmgeschwindigkeit, unten AUTO, EC1, EC2, LC1, LC2 oder LC3).

Bestätigungstelegramme sind ab Werk aus. Das Einlernen des Zentralbefehls (Dimmbefehl mit
Prozentwert, wie von der GFVS) schaltet sie automatisch ein; sonst den oberen Drehschalter
auf CLR stellen und innerhalb von 10 Sekunden den unteren dreimal an den Linksanschlag und
wieder zurück drehen.

## Tabelle

„Beliebig“ heißt, die Anleitung verlangt für diesen Sender keine Einlernstellung.

| Einlern-Button | FSR14-4x | FUD14 | FSB14 | FHK14 | FUD61NPN (unterer Drehschalter) |
|---|---|---|---|---|---|
| Taster einlernen (Schalter, Dimmer) | 0 Richtungstaster; 5 Universaltaster ES; 10 Universaltaster ER | LC2 Richtungstaster; EC2 Universaltaster | – | – | EC1 Richtungstaster; LC2 Universaltaster (oben und unten gleich einlernen) |
| Zentralbefehl einlernen | beliebig (Controller) | PCT | – | – | beliebig (Dimmbefehl wie von der GFVS; schaltet die Bestätigungstelegramme ein) |
| Richtungstaster einlernen (Rollladen) | – | – | 10 Motor 1; 30 Motor 2 | – | – |
| Controller einlernen (Rollladen) | – | – | 180 Motor 1; 200 Motor 2 | – | – |
| Controller einlernen (Heizung) | – | – | – | Rechtsanschlag (4.5) | – |
| Virtueller Taster als Zentraltaster | 45 ein, 90 aus; 15 ein, 20 aus mit Priorität | LC1 Zentral ein; EC1 Zentral aus | 60 ohne Priorität; 90 mit Priorität (Tasten schaltet sie um) | – | LC3 Zentral ein; LC1 Zentral aus |
| Fensterkontakt einlernen | beliebig (der mittlere Drehschalter AUTO 1–4 bestimmt die Logik) | LC2 Schließer; LC3 Öffner | 20 Motor 1; 40 Motor 2, richtet zugleich den Aussperrschutz ein | Rechtsanschlag (4.5) | – |
| Bewegung einlernen | beliebig | – | – | – | Bewegungs-/Helligkeitssensor (FBH): die Stellung legt die Helligkeitsschwelle fest, ca. 30 lx bei AUTO bis ca. 300 lx bei EC2; bei EC1 zählt nur die Bewegung |
| Temperatur einlernen | – | – | – | der Hysterese-Drehschalter bestimmt beim Einlernen die Solltemperatur (2.5 = 21 °C, 0.5 = 17 °C, 4.5 = 25 °C) | – |
| Helligkeitssensor einlernen | beliebig; danach legt der obere Drehschalter die Schaltschwelle fest | – | 150 (Motor 1 und 2) | – | die Stellung legt die Schaltschwelle fest, ca. 0 lx bei AUTO bis ca. 50 lx bei EC1 |
| Wetterstation einlernen | – | – | beliebig; entweder ein FAH60 oder ein FWS61 | – | – |
| Szenen-Buttons | 30 | LC4 | 180 Motor 1; 200 Motor 2 | – | AUTO (Lichtszenentaster, belegt eine ganze Doppelwippe) |

Ein Strich heißt, die Anleitung nennt für diesen Sender keine Einlernfunktion; über das
PC-Tool PCT14 kann der Aktor ihn trotzdem annehmen.

## Welchen virtuellen Sensor welcher Aktor annimmt

Aus der Tabelle oben abgelesen (Anleitung des Aktors, nicht an Hardware geprüft). **Ja** heißt,
die Anleitung nennt eine Einlernfunktion, **nein**, dass sie keine nennt (über PCT14 kann er
trotzdem möglich sein).

| Virtuelles Gerät | FSR14-4x | FUD14 | FSB14 | FHK14 | FUD61NPN |
|---|---|---|---|---|---|
| Fensterkontakt | ja | ja | ja (Aussperrschutz) | ja | nein |
| Bewegungsmelder | ja | nein | nein | nein | ja (FBH) |
| Temperaturfühler | nein | nein | nein | ja (legt auch die Solltemperatur fest) | nein |
| Helligkeitssensor (FAH60-Format) | ja | nein | ja | nein | ja |
| Wetterstation (FWS61-Format) | nein | nein | ja | nein | nein |
| Taster als Zentraltaster | ja | ja | ja | nein | ja |
| Szenentaster | ja | ja | ja | nein | ja |

Noch nicht erfasst: FAE14SSR und die übrigen Aktoren der Serien 61/62 (FSR61, FSB61,
FUD61NP ohne N, FD62, FJ62). Ihre Anleitungen nennen andere Einlernstellungen; eine Spalte
ergänzen, sobald sie geprüft sind.

## Aussperrschutz

Ist ein Fensterkontakt in einen FSB14 eingelernt, sperrt der Aktor Zentral-Ab und
Szene-Ab, solange der Kontakt „offen“ meldet. Beim virtuellen Kontakt in den Optionen
**Mit Priorität senden** einschalten: Sein Telegramm überholt dann alle Befehle in der
Sendewarteschlange, sodass „offen“ den Aktor vor einem gleichzeitig gesendeten
Zentral-Ab-Befehl erreicht.

## Baureihe 62: Lernmodus entsperren, auslernen

FL62, FR62, FD62 und FJ62 (auch die NP-Varianten) kennen zwei zusätzliche Telegramme vom Sender
des Zentralbefehls bzw. des Controllers (Quelle: Eltako, „Inhalte der Eltako-Funktelegramme“):
`00 00 00 28` entsperrt den Lernmodus, und dasselbe Telegramm **dreimal innerhalb von 2 Sekunden**
lässt den Aktor diese Sender-ID vergessen (Auslernen).

Jeder Aktor hat dafür je Sender zwei Buttons, **Lernmodus entsperren** und **Auslernen**
(Konfigurations-Entitäten, standardmäßig aus: andere Baureihen kennen das Telegramm nicht). Vor dem
Löschen eines Geräts auslernen, danach das Auslernen bestätigen, damit die Sender-ID wieder frei
wird. Noch nicht an Hardware getestet.
