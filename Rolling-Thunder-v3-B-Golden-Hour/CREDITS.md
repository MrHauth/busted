# Busted! — Credits & Licences

Every third-party asset in this build is free for commercial use. Attribution is **required** for the
OpenStreetMap data (ODbL) and the Khronos Car Concept model (CC BY 4.0); both are credited in-game too.

## Map data: © OpenStreetMap contributors, ODbL 1.0
Street layout, building footprints and heights/levels, parks, water, crossings, signals and trees for both districts
(Build A: Shibuya, Tokyo; Build B: Downtown Dubai) come from OpenStreetMap via the Overpass API.
© OpenStreetMap contributors. Data available under the Open Database License: https://www.openstreetmap.org/copyright
Processed extracts: `assets/osm/shibuya.json`, `assets/osm/dubai.json` (a Produced Work derived from the database; the
derived data files are offered under the ODbL).

## Player car: "Car Concept", Khronos glTF Sample Assets, CC BY 4.0
`assets/models/concept-car.glb`: "Car Concept" created by Eric Chadwick of Darmstadt Graphics Group GmbH (2024),
Khronos glTF Sample Assets, licensed CC BY 4.0 International (https://creativecommons.org/licenses/by/4.0/).
Changes: Khronos / 3D Commerce logos removed, materials renamed/recoloured per build, steering wheel detached for
animation, mesh compressed (meshopt) and textures re-encoded (WebP). Used as the player car in both builds
("Thunder GT-X" in A, "Thunder RS" in B).

## 3D models: tevy.dev, CC0 1.0 (public domain)
Source: https://tevy.dev. Each `.glb` carries `"copyright": "CC0 1.0, https://tevy.dev"` in its asset header.

| File (assets/models/) | Used as |
|---|---|
| `police-car.glb` (+ `_lod1`) | Police pursuit units |
| `family-sedan`, `hatchback`, `suv`, `yellow-taxi` (+ `_lod1`) | Civilian traffic (they can also be carjacked) |
| `city-street-lamp`, `street-lamp`, `traffic-light`, `traffic-signal-mast` | Street furniture |
| `concrete-block-barricade`, `steel-crowd-control-barrier`, `traffic-cone`, `black-steel-street-bollard`, `fire-hydrant`, `newsstand-kiosk` | Props |

## HDR environments: Poly Haven, CC0 1.0
- `night_shanghai_bund_2k.hdr` (Build A night sky and reflections): https://polyhaven.com/a/shanghai_bund ("Shanghai Bund")
- `sunset_sky_on_fire_2k.hdr` (Build B sunset sky and reflections): https://polyhaven.com/a/the_sky_is_on_fire ("The Sky Is On Fire")

## PBR textures: Poly Haven, CC0 1.0
- `asphalt_02_*` (road diffuse, normal, roughness): https://polyhaven.com/a/asphalt_02
- `patterned_concrete_pavers_*` (sidewalks): https://polyhaven.com/a/patterned_concrete_pavers

## Code libraries
- three.js r187 and its addons (GLTFLoader, KTX2Loader + Basis transcoder, meshopt decoder, HDRLoader, Reflector,
  EffectComposer, UnrealBloomPass, FXAA, OutputPass): MIT, © 2010–2025 three.js authors. https://threejs.org

## Made in-house for this prototype
- Building facades, lit windows, neon and shop signs, road markings, minimap, HUD and logo: procedural (canvas/shader)
- All audio (engine, sirens, tyres, wind, impacts, nitro): synthesised live with the Web Audio API. No samples.
- Game code (physics, traffic and police AI, camera, effects, UI): original.

## Sound (CP5)
All audio in `assets/audio/` is CC0 / public domain or generated for this game. No attribution is required for any of it; it is
credited here because it is the right thing to do.

| File(s) | What | Source / licence |
|---|---|---|
| `eng_v8_*.wav`, `eng_v6_*.wav`, `siren_*.wav` | Layered engine RPM loops (on-throttle / off-throttle, V8 and V6), police wail / yelp / hi-lo sirens | Rendered for this game by `tools/render_audio.py` (numpy additive/physical-model synthesis), CC0 |
| `amb_tokyo.wav` | Shibuya street ambience (crossing, traffic, crowd) | "Crossroads in Japan", BigSoundBank.com (LaSonotheque), CC0 |
| `amb_rain.wav` | Rain bed (Tokyo build) | "AMB Rain Loop 1", Kresiek The Furry, OpenGameArt.org, CC0 |
| `amb_dubai.wav` | Desert / city air bed (Dubai build) | "Wind", BigSoundBank.com, CC0 |
| `amb_crowd.wav` | Distant promenade crowd (Dubai build) | "Pedestrian Place", BigSoundBank.com, CC0 |
| `wind.wav` | Wind rush at speed | "Strong Wind #1", BigSoundBank.com, CC0 |
| `squeal.wav` | Tyre squeal (loop cut from a longer take) | "Tire squeal", BigSoundBank.com (Joseph Sardin), CC0 |
| `door_open.mp3`, `door_close.mp3` | Car door open / close | "Car_door_SFX", looneybits, OpenGameArt.org, CC0 |
| `clang1..7.mp3` | Metal clangs (poles, crashes) | "Metal clang sounds", OpenGameArt.org, CC0 |
| `bellpole.mp3` | Metal pole hit | "Metal Pole/Low Bell Hit", OpenGameArt.org, CC0 |
| `crash_snap.mp3` | Sharp snap / crack layer | "Crash Collision", qubodup, OpenGameArt.org, CC0 |

Ambience and recordings were cropped, loop-crossfaded, filtered and loudness-matched. Crashes, pole impacts, glass and
crunch are layered live from these samples plus filtered noise (see `js/audio.js`).
