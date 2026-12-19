# Safe Volume Booster

Die [GitHub-Vorabversionen](https://github.com/Wibias/firefox-volume-booster/releases) bieten ab Version 1.9.2 die unsignierte XPI direkt zum Download an. Zum temporären Testen in `about:debugging#/runtime/this-firefox` **Temporäres Add-on laden** wählen und die XPI öffnen. Für eine dauerhafte Installation in regulärem Firefox ist weiterhin eine Mozilla-Signatur erforderlich.
Voraussetzung: Firefox Desktop 142 oder neuer. Android wird nicht unterstützt.

[English](README.md) | [Datenschutz](PRIVACY.md) | [Sicherheit](SECURITY.md) | [Changelog](CHANGELOG.md)

Firefox-Erweiterung für laute, MSE/DASH-kompatible Lautstärkeregelung pro Tab und Domain.

## Funktionen

- Lautstärke pro Domain oder als globaler Standard, bis 500 %.
- Bei 100 % bleibt der Pegel des Players erhalten. Ein Player mit 50 % liefert bei 150 % Verstärkung vor dem Limiter 75 % Signalpegel. 0 % am Booster lässt den Regler im Player unverändert.
- Die Lautstärke für einen einzelnen Tab bleibt von Domain- und globalen Werten getrennt. Beim Verschieben des Reglers zählt der dann gewählte Bereich. Du kannst direkt danach das Popup schließen oder den Bereich wechseln.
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

Nach dem Build lässt sich das Signal in einem frischen Firefox-Profil messen. Dazu muss `geckodriver` im Suchpfad liegen. Für Waterfox kannst du `--binary` und den Pfad zur Browserdatei ergänzen.

```sh
python scripts/test_firefox_smoke.py dist/firefox-volume-booster-1.9.3.xpi --audio
```

Der Test vergleicht ein lokales, am Ausgang stummgeschaltetes Signal ohne Erweiterung und bei 100 % und 150 % Verstärkung. Er prüft vier Stellungen des Player-Reglers.

Die Versionshistorie steht in [CHANGELOG.md](CHANGELOG.md).
