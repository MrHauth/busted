# Rolling Thunder — Credits & Licences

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
