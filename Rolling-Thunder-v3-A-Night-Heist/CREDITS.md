# Busted! — Credits & Licences

Every third-party asset in this build is free for commercial use. Attribution is **required** for the
OpenStreetMap data (ODbL), the Khronos Car Concept model (CC BY 4.0) and three CC BY sound recordings (listed under Sound).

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
- UI beeps (menu blips) are the only generated sounds. Everything else you hear is a real recording (see Sound).
- Game code (physics, traffic and police AI, camera, effects, UI): original.

## Sound (CP7): real recordings
Every engine, siren, tyre, crash, horn and ambience sound is a real field recording from Freesound.org, used under
Creative Commons 0 (public domain) or Creative Commons Attribution 4.0. Nothing was bought; no paid pack is included.
Only the short UI beeps are generated.

| File(s) in `assets/audio/` | What | Source | Licence |
|---|---|---|---|
| `eng_v8_<rpm>_on.mp3`, `eng_v8_<rpm>_off.mp3` (850-5250 rpm) | Player engine: on-load and off-load loops at 10 rpm steps | "Maserati GranTurismo S" by lmartins, https://freesound.org/s/465453/ | CC BY 4.0 |
| (same) | Player engine, more on-load and off-load material | "Car Engine: Maserati GranTurismo Switch to Sport Mode and Launch" by myeclecticself, https://freesound.org/s/585215/ | CC0 |
| `traffic_on.mp3`, `traffic_off.mp3` | Traffic car engines | "Car Accelerating Slowly and Decelerating 1" and "... 2 (Engine and Exhaust Mix)" by EvanBoyerman, https://freesound.org/s/755996/ and https://freesound.org/s/755997/ | CC BY 4.0 |
| `siren_us_wail.mp3` | Police wail (Dubai; slowed and lowered for the Tokyo patrol cars) | "Whelen Wail.wav" by Jefflix, https://freesound.org/s/157867/ | CC0 |
| `siren_us_yelp.mp3` | Police yelp (Dubai) | "Whelen Yelp.wav" by Jefflix, https://freesound.org/s/157866/ | CC0 |
| `siren_us_piercer.mp3` | Police piercer (Dubai) | "Whelen Piercer.wav" by Jefflix, https://freesound.org/s/157868/ | CC0 |
| `siren_jp_hilo.mp3` | Japanese emergency vehicle hi-lo (Tokyo) | "Japan_Siren_Snippets.wav" by RutgerMuller, https://freesound.org/s/613280/ | CC0 |
| `squeal_loop.mp3`, `squeal_loop2.mp3` | Tyre squeal (light and hard slides) | "Chrysler LHS tire squeal 04" and "... 03 (04-25-2009)" by audible-edge, https://freesound.org/s/71739/ and https://freesound.org/s/71738/ | CC0 |
| `crash_big1.mp3` | Heavy crash with glass | "Car Crash (with Glass)" by magnuswaker, https://freesound.org/s/592388/ | CC0 |
| `crash_big2.mp3` | Heavy crash | "Car Crash" by squareal, https://freesound.org/s/237375/ | CC0 |
| `crash_big3.mp3` | Heavy crash | "G26-15-Car Crash and Tire Squeals.wav" by craigsmith, https://freesound.org/s/438334/ | CC0 |
| `crash_med1.mp3`, `crash_med2.mp3` | Medium collisions | "Clank Car Crash Collision" and "Collision" by qubodup, https://freesound.org/s/151624/ and https://freesound.org/s/332058/ | CC0 |
| `horn.mp3` | Car horn | "J1_Car_Horn.mp3" by Iamgiorgio, https://freesound.org/s/371853/ | CC0 |
| `amb_tokyo_night.mp3` | Tokyo street at night (Build A) | "Tokyo Street Night" by szegvari, https://freesound.org/s/558853/ | CC0 |
| `amb_tokyo_rain.mp3` | Rainy city street (Build A) | "Rain City Street Cars Mastered" by szegvari, https://freesound.org/s/521244/ | CC0 |
| `amb_dubai_traffic.mp3` | City traffic and people (Build B) | "Street People Cars City ... Traffic Noise Ambience" by szegvari, https://freesound.org/s/608158/ | CC0 |
| `amb_dubai_park.mp3` | Zabeel Park, Dubai: birds and city (Build B) | "Park Zaabil in dubai, ambient, city park and birds (4)" by rozhkovkirill, https://freesound.org/s/616375/ | CC0 |
| `wind.mp3` | Wind rush at speed | "Strong Wind #1", BigSoundBank.com | CC0 |
| `door_open.mp3`, `door_close.mp3` | Car door | "Car_door_SFX", looneybits, OpenGameArt.org | CC0 |
| `clang1..7.mp3`, `bellpole.mp3` | Metal clangs, pole hit | "Metal clang sounds" and "Metal Pole/Low Bell Hit", OpenGameArt.org | CC0 |
| `crash_snap.mp3` | Snap / crack layer | "Crash Collision", qubodup, OpenGameArt.org | CC0 |

How the recordings were edited (the CC BY 4.0 "indicate changes" note): the engine loops were made by pitch-tracking the
recorded rev ramps and time-warping short sections to a constant rpm, then joining them with crossfades into loops.
The 5250 rpm loops are the 4750 rpm loops raised in pitch. Sirens, squeals and ambiences were cut into seamless
loops and level-matched. Crashes and the horn were trimmed and faded. All files were re-encoded as MP3. The CP5/CP6 synthesised
engine and siren files (`tools/render_audio.py`) are no longer used.
