# Rolling Thunder: soft-launch A/B prototype

## Run it
- **Mac:** double-click `start.command`. If macOS blocks it, right-click and choose Open.
- **Windows:** double-click `start.bat`.
- **Linux:** run `./start.sh`.

Each script starts a local web server on http://localhost:8080 and opens the launcher. It needs Python 3; if Python is missing it tries Node's `npx http-server`. Opening the HTML files straight from disk does **not** work, because browsers block 3D assets loaded from `file://`.

Direct links: `build-a.html` (Night Heist) and `build-b.html` (Golden Hour). Add `?q=low` or `?q=high` to force the graphics level. The level can also be switched on the title screen and is remembered.

## Phone testing
Run the server on a laptop. Then, from a phone on the same Wi-Fi, open `http://<laptop-ip>:8080/`. To allow this, change `--bind 127.0.0.1` to `--bind 0.0.0.0` in the start script. Play in landscape.

## Controls
WASD or arrow keys drive · Space: handbrake/drift · Shift: nitro (B only) · C: cockpit/chase camera · Q: look back · E: carjack (when stopped next to a car) · P/Esc: pause · R: restart · M: mute

## Builds
| | A: Night Heist | B: Golden Hour |
|---|---|---|
| Time / sky | Night, Shanghai Bund HDRI | Sunset, "The Sky Is On Fire" HDRI |
| Road | Wet: planar reflections and puddles | Dry asphalt, long low-sun shadows |
| Look | Neon, heavy bloom, cool/magenta grade | Warm filmic grade, lighter bloom |
| Car | Thunder GT muscle car: heavier, grippier | Thunder RS supercar: punchier, looser, drifts more |
| Extras | Lower, cinematic chase camera | Nitro (Shift / NOS button) |

See `CREDITS.md` for asset licences. Every third-party asset is CC0, and three.js is MIT.
