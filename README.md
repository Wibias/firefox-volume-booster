# Safe Volume Booster

Firefox-Erweiterung für laute, MSE/DASH-kompatible Lautstärkeregelung pro Tab und Domain.

## Funktionen

- Lautstärke pro Domain oder als globaler Standard, bis 500 %.
- Kompatibel mit Media Source Extensions (MSE) und DASH-Playern.
- Optionales Abgreifen des Tab-Audios über `getDisplayMedia`, wenn die normale Verstärkung nicht greift.
- Keine Änderung an der Signatur bestehender Webseiten; die Verstärkung läuft über einen kontrollierten Audio-Graphen.

## Installation

- Zum Testen: `about:debugging#/runtime/this-firefox` öffnen, **Temporäres Add-on laden** und die `manifest.json` auswählen.
- Für eine dauerhafte Installation das XPI signieren lassen.

## Build

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\build-xpi.ps1
```

Das Skript erzeugt `firefox-volume-booster.xpi` aus Manifest, Skripten, Popup, Icons und dem Capture-Modul.

## Tests

```powershell
Get-ChildItem scripts -Filter *.mjs | ForEach-Object { node $_.FullName }
```

Die letzten Änderungen stehen in [CHANGELOG-1.8.51.md](CHANGELOG-1.8.51.md) und [CHANGELOG-1.8.50.md](CHANGELOG-1.8.50.md).
