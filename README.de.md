# Safe Volume Booster

Voraussetzung: Firefox Desktop 142 oder neuer. Android wird nicht unterstützt.

[English](README.md) | [Datenschutz](PRIVACY.md) | [Sicherheit](SECURITY.md) | [Changelog](CHANGELOG.md)

Firefox-Erweiterung für laute, MSE/DASH-kompatible Lautstärkeregelung pro Tab und Domain.

## Funktionen

- Lautstärke pro Domain oder als globaler Standard, bis 500 %.
- Kompatibel mit Media Source Extensions (MSE) und DASH-Playern.
- Optionales Abgreifen des Tab-Audios über `getDisplayMedia`, wenn die normale Verstärkung nicht greift.
- Keine Änderung an der Signatur bestehender Webseiten; die Verstärkung läuft über einen kontrollierten Audio-Graphen.

## Private Fenster

Die öffentliche Release-Kandidatenversion ist in privaten Firefox-Fenstern nicht verfügbar. Damit wird eine Vermischung von privaten und normalen Browserdaten im gemeinsamen Erweiterungsspeicher verhindert. Unterstützung für private Fenster setzt eine gesondert geprüfte Speichertrennung voraus.

## Installation

- Zum Testen: `about:debugging#/runtime/this-firefox` öffnen, **Temporäres Add-on laden** und die `manifest.json` auswählen.
- Für eine dauerhafte Installation das XPI signieren lassen.

## Reproduzierbarer XPI-Build

Voraussetzung: Python 3.9 oder neuer, keine zusätzlichen Python-Pakete.

```sh
python scripts/build_xpi.py
```

Das Paket und seine SHA-256-Prüfsumme werden unter `dist/firefox-volume-booster-<version>.xpi` und `dist/firefox-volume-booster-<version>.xpi.sha256` erzeugt. Die Version stammt aus dem Manifest; vorhandene Dateien werden nicht überschrieben. `build-files.json` definiert explizit alle Paketdateien. Bei neuen Laufzeitdateien oder einer ausgewählten Projektlizenz muss die Liste aktualisiert werden. Der Build ist unsigniert und dient der Prüfung. Die dauerhafte Installation in Firefox erfordert eine Signierung. Identische Eingabedateien erzeugen identische ZIP-Bytes; die Firefox-Signierung ist ein separater Schritt.

## Tests

```powershell
Get-ChildItem scripts -Filter *.mjs | ForEach-Object { node $_.FullName }
```

Die letzten Änderungen stehen in [CHANGELOG-1.8.51.md](CHANGELOG-1.8.51.md) und [CHANGELOG-1.8.50.md](CHANGELOG-1.8.50.md).
