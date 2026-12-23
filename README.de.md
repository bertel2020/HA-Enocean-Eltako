<p align="center"><img src="https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/custom_components/enocean_eltako/brand/logo.png" alt="EnOcean Eltako Logo" width="350"></p>

<h1 align="center">EnOcean Eltako für Home Assistant</h1>

<p align="center">
  Eltako- und EnOcean-Geräte in Home Assistant, komplett über die Oberfläche eingerichtet.
</p>

<p align="center">
  <a href="https://github.com/hacs/integration"><img src="https://img.shields.io/badge/HACS-Default-41BDF5.svg" alt="HACS Default"></a>
  <a href="https://www.home-assistant.io/"><img src="https://img.shields.io/badge/Home%20Assistant-Custom%20Integration-18BCF2.svg?logo=home-assistant&logoColor=white" alt="Home Assistant"></a>
  <a href="https://github.com/bertel2020/HA-Enocean-Eltako/releases"><img src="https://img.shields.io/github/v/release/bertel2020/HA-Enocean-Eltako?sort=semver&include_prereleases" alt="Release"></a>
  <a href="https://github.com/bertel2020/HA-Enocean-Eltako/actions/workflows/validate.yml"><img src="https://github.com/bertel2020/HA-Enocean-Eltako/actions/workflows/validate.yml/badge.svg" alt="Validate"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/bertel2020/HA-Enocean-Eltako" alt="Lizenz"></a>
</p>

<p align="center">
  <a href="https://buymeacoffee.com/bertel2020"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee"></a>
  <a href="https://ko-fi.com/bertel2020"><img src="https://img.shields.io/badge/Ko--fi-support-FF5E5B?logo=ko-fi&logoColor=white" alt="Ko-fi"></a>
  <a href="https://paypal.me/RobertoMartins"><img src="https://img.shields.io/badge/PayPal-donate-00457C?logo=paypal&logoColor=white" alt="PayPal"></a>
</p>

<p align="center"><em><a href="README.md">English version</a></em></p>

> [!IMPORTANT]
> **App Device Proxy (empfohlen):** Die App [Device Proxy](https://github.com/bertel2020/HA-Device-Proxy) für Home Assistant OS und Supervised behält die serielle Schnittstelle des Gateways und teilt sie: Home Assistant, die alte Integration `eltako` oder ein zweites Home Assistant (zum Beispiel ein Testsystem) können ein Gateway gleichzeitig nutzen. Nach einem Neustart liefert sie die verpassten Telegramme nach und kann mit einem Ersatz-Gateway einspringen. Die Integration findet die Gateways der App von selbst. Siehe [Benutzerhandbuch](docs/USER-GUIDE.de.md#app-device-proxy).

EnOcean Eltako bindet Eltako-Geräte (Baureihe 14 am Bus und Funk) und andere EnOcean-Geräte in Home Assistant ein. Die Integration ist neu geschrieben, braucht keine fremde EnOcean-Bibliothek und wird komplett über die Oberfläche eingerichtet: ein Eintrag pro Gateway, ein Untereintrag pro Gerät, kein YAML.

## Highlights

- **Gateways:** Eltako FGW14-USB (RS485-Bus der Baureihe 14; ein FAM14 mit eigener Schnittstelle kommt in dieselbe Bus-Gruppe mit Failover), FAM-USB, PioTek MGW-ETH, Symcon EnOcean LAN Gateway sowie generische ESP2-/ESP3-Gateways; jedes USB-Gateway auch über ser2net (TCP).
- **Geräte:** Schaltaktoren, Dimmer, Rollläden, Heizungsaktoren und Raumregler, Fenstergriffe, Kontakte, Taster, Zähler, Sensoren, Permundo-Zwischenstecker und VLD-Aktoren. Jedes Standardprofil von EnOcean lässt sich als generisches Gerät anlegen. Vollständige Liste: [docs/devices.de.md](docs/devices.de.md).
- **Rollläden** mit Controller- und Richtungstaster-Sender parallel, Positionsverfolgung, Lüftungsschlitzen, Lamellenstellung und Laufzeit-Assistent.
- **Virtuelle Sensoren:** Home-Assistant-Entitäten als EnOcean-Kontakt, -Bewegungsmelder, -Temperatur, -Helligkeit, -Wetter oder -Taster senden, z. B. für die Beschattungsautomatik eines Aktors.
- **Einlernen, Discovery und ein Live-Telegramm-Monitor** im Seitenleisten-Panel **EnOcean**, dazu Mitschnitt und Diagnosedaten für Fehlerberichte. **Einlernen** zeigt nummerierte Schritte passend zu Sender und Geräteart. Die Lupe im Kopf des Panels (oder Strg+K / ⌘K) durchsucht Geräte, Seiten und Aktionen; das Zahnrad daneben öffnet die Einstellungen: drei Farbschemata (hell/dunkel), drei Schriftgrößen, die Einstellungen je Gateway, Hilfe und Wege, das Projekt zu unterstützen.
- **[App Device Proxy](https://github.com/bertel2020/HA-Device-Proxy):** teilt ein Gateway zwischen Home Assistant und anderen Programmen, liefert die beim Neustart verpassten Telegramme nach und wird anhand ihrer Meldung eingerichtet.
- **Übernahme** der Geräte der alten Integration `eltako`, ohne die Aktoren neu einzulernen.
- **Installationsdokumentation** im Panel: Einbauorte, Stromkreise, Sicherungen, Sender-IDs und Verbindungen, dazu der **Eltako-Bus** nach seinem Master (FAM14) mit jedem Reiheneinbaugerät und seinen Kanälen, Schränken als maßstäbliche Hutschienen mit Etikettenstreifen zum Drucken, dem Adressplan 1–126, der Last der Netzteile und Prüfungen (doppelte und fehlende Adressen, Geräte, die nicht in Home Assistant sind); eine Schrankansicht mit den Busverbindern, wie sie gesteckt sind; das Lesen des Busses durch Mithören gleicht die antwortenden Adressen mit der Dokumentation ab, und mit einem FAM14 an USB werden dessen Basis-ID, Geräteliste, Rückmeldeliste und die in die Aktoren eingelernten Sender aus ihm gelesen.
- **Taster & Sender:** jeder Sender aller Gateways und Busse in einer Liste, mit dem, was er schaltet und woher das bekannt ist; Taster und Funksender bekommen außerdem eine eigene Notiz, z. B. zum Einbauort.
- **Einlernen über den Bus (experimentell):** neue Sender über das FAM14 in FSB14, FSR14-2x/-4x, FUD14 und FMS14 (nur Versionen mit bekanntem Speicheraufbau) schreiben. Ändert den Aktorspeicher dauerhaft und ist noch nicht an echter Hardware getestet, siehe [Benutzerhandbuch](docs/USER-GUIDE.de.md#einlernen-über-den-bus-experimentell).
- **Sicherheit bleibt im Aktor:** Wind-, Regen-, Frost- und Aussperrschutz werden nie ersetzt.

## Screenshots

Die Screenshots zeigen Beispieldaten aus dem Seitenleisten-Panel **EnOcean**.

<p align="center">
  <img src="https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/telegrams-desktop-light.png" alt="Live-Telegrammmonitor" width="100%">
</p>

| Geräte | Sender-IDs |
| --- | --- |
| ![Geräte](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/devices-desktop-light.png) | ![Sender-IDs](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/senders-desktop-light.png) |

| Übernahme |
| --- |
| ![Übernahme](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/takeover-desktop-light.png) |

| Anlage: Schränke |
| --- |
| ![Anlage Schränke](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/cabinets-desktop-light.png) |

| Anlage: Geräteliste | Anlage: Verbindungen |
| --- | --- |
| ![Anlage Geräteliste](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/installation-devices-desktop-light.png) | ![Anlage Verbindungen](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/installation-links-desktop-light.png) |

| Schränke: Adressplan | Schränke: Netzteile |
| --- | --- |
| ![Adressplan](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/cabinets-addresses-desktop-light.png) | ![Netzteile](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/cabinets-supplies-desktop-light.png) |

| Schränke: Prüfungen | Schränke: Bus lesen |
| --- | --- |
| ![Prüfungen](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/cabinets-checks-desktop-light.png) | ![Bus lesen](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/cabinets-read-desktop-light.png) |

| Anlage: Taster & Sender | Anlage: Verbindungsmatrix |
| --- | --- |
| ![Taster und Sender](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/installation-buttons-desktop-light.png) | ![Verbindungsmatrix](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/installation-matrix-desktop-light.png) |

| Anlage: Protokoll |
| --- |
| ![Protokoll](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/installation-log-desktop-light.png) |

| Gerätedetails | Installationsdokumentation (Druck) |
| --- | --- |
| ![Gerätedetails](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/device-details-desktop-light.png) | ![Installationsdokumentation](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/documentation-print.png) |

| Gateway-Details |
| --- |
| ![Gateway-Details](https://raw.githubusercontent.com/bertel2020/HA-Enocean-Eltako/main/screenshots/showcase/gateway-details-desktop-light.png) |

## Installation

### Über HACS (empfohlen)

EnOcean Eltako gehört zu den HACS-Standard-Repositories: HACS öffnen, nach **EnOcean Eltako** suchen und herunterladen. Ein benutzerdefiniertes Repository ist nicht nötig.

[![HACS-Repository in My Home Assistant öffnen](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=bertel2020&repository=HA-Enocean-Eltako&category=integration)
[![EnOcean Eltako zu My Home Assistant hinzufügen](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=enocean_eltako)

1. In HACS nach **EnOcean Eltako** suchen oder über den ersten Button direkt öffnen.
2. **EnOcean Eltako** herunterladen und Home Assistant neu starten.
3. Über den zweiten Button die Integration hinzufügen. Alternativ in Home
   Assistant **Einstellungen → Geräte & Dienste → Integration hinzufügen →
   EnOcean Eltako** öffnen.

Falls die Integration in der HACS-Suche noch nicht erscheint (zum Beispiel bei einer alten HACS-Version), in HACS unter **Integrationen →
Benutzerdefinierte Repositories** `https://github.com/bertel2020/HA-Enocean-Eltako`
als Kategorie **Integration** eintragen.

### Manuell

Das Verzeichnis `custom_components/enocean_eltako` nach
`/config/custom_components/enocean_eltako` kopieren und Home Assistant neu
starten.

## Schnellstart

1. Die Integration pro Gateway einmal hinzufügen und Modell und Anbindung wählen (USB-Port oder Host und Port).
2. Unter dem Gateway **Gerät hinzufügen** wählen: das Gerät durch Tastendruck erkennen lassen oder aus dem Katalog aussuchen. Sender, die das Gateway von selbst hört, stehen dort unter **Entdeckte Geräte**.
3. Im Seitenleisten-Panel (es heißt **EnOcean**, die Integration selbst **EnOcean Eltako**) Telegramme live beobachten und Sender-IDs prüfen.

Jeder Schritt, alle Gerätearten, das Panel, die Übernahme, Blueprints, bekannte Einschränkungen und die Fehlersuche stehen im **[Benutzerhandbuch](docs/USER-GUIDE.de.md)**.

## Dokumentation

- [Benutzerhandbuch](docs/USER-GUIDE.de.md)
- [Unterstützte Geräte](docs/devices.de.md)
- [Einlernfunktionen der Eltako-Aktoren Baureihe 14](docs/teach_in.de.md)
- [Quality Scale](docs/quality_scale.de.md)
- [Änderungsprotokoll](CHANGELOG.de.md) ([English](CHANGELOG.md))

## Dank

Diese Integration ist neu geschrieben, wäre aber ohne die Arbeit und Erfahrung dieser Projekte und ihrer Autoren nicht entstanden:

- [grimmpp/home-assistant-eltako](https://github.com/grimmpp/home-assistant-eltako) (Philipp Grimm): die bisherige Eltako-Integration; dort wiederum Dank an chrysn und Johannes Bosecker für die erste Version sowie an Cedric Van Labeke und LHBL2003.
- [grimmpp/eltako14bus](https://github.com/grimmpp/eltako14bus): ursprünglich von Christian Amsüss und Energy Harvesting Solutions (2016–2020), weiterentwickelt von Philipp Grimm.
- [grimmpp/esp2_gateway_adapter](https://github.com/grimmpp/esp2_gateway_adapter) (Philipp Grimm).
- [kipe/enocean](https://github.com/kipe/enocean) (Kimmo Huoman).
- [grimmpp/enocean-device-manager](https://github.com/grimmpp/enocean-device-manager).

Aus diesen Projekten wurde kein Code übernommen. Lizenzpflichten stehen in [LICENSE](LICENSE) und [NOTICE](NOTICE).

## Lizenz

[MIT](LICENSE). EnOcean ist eine eingetragene Marke der EnOcean GmbH, Eltako der Eltako GmbH. Dieses Projekt steht mit keinem der beiden Unternehmen in Verbindung.
