// Busted! v2 — build configuration. Both builds share all code; these
// settings change mood, rendering and handling.
export const BUILDS = {
  A: {
    id: 'A', name: 'Night Heist', tagline: 'Rain-slick streets. Neon. No witnesses.',
    hdri: 'assets/hdri/night_shanghai_bund_2k.hdr', hdrClamp: 6,
    envIntensity: 0.45, bgIntensity: 0.3, bgBlur: 0.0, bgRotation: 5.34, exposure: 1.14,
    night: true,
    sun: { color: 0x8fa8ff, intensity: 0.35, dir: [-0.45, 0.8, -0.35] },
    hemi: { sky: 0x4a5c8e, ground: 0x24222c, intensity: 0.8 },
    fog: { color: 0x10182a, density: 0.0019 },
    wet: 1.0, puddles: 0.75, osm: 'assets/osm/shibuya.json', locale: 'tokyo', district: 'Shibuya, Tokyo',
    windowsLit: 0.5, windowEmissive: 1.7, storefrontEmissive: 1.15,
    neon: 1.0, signIntensity: 4.2, lampIntensity: 1.3, lampHead: 9,
    headlight: 60, tailBase: 2.5,
    bloom: { strength: 0.7, radius: 0.45, threshold: 1.8 },
    grade: { tint: [0.86, 0.96, 1.16], contrast: 1.12, saturation: 1.06, vignette: 0.5, grain: 0.035, lift: [0.0, 0.004, 0.012] },
    player: { model: 'concept-car', color: 0x6a0812, name: 'Thunder GT-X' },
    handling: { accel: 8.5, top: 62, brake: 11.5, grip: 10.5, driftGrip: 3.0, steer: 1.0, oversteer: 0.85, mass: 1.4, nitro: false },
    camera: { dist: 6.1, height: 1.75, lookH: 1.05, lag: 4.2, fov: 56, fovMax: 76, roll: 0.05, lookAhead: 4.5 },
    smokeColor: [0.32, 0.34, 0.4], skidAlpha: 0.35,
  },
  B: {
    id: 'B', name: 'Golden Hour', tagline: 'Last light. Long shadows. Full send.',
    hdri: 'assets/hdri/sunset_sky_on_fire_2k.hdr', hdrClamp: 40,
    envIntensity: 0.9, bgIntensity: 0.95, bgBlur: 0.0, bgRotation: 0.6, exposure: 1.0,
    night: false,
    sun: { color: 0xffa860, intensity: 3.6, dir: [-0.32, 0.3, 0.9] },
    hemi: { sky: 0xffc89a, ground: 0x3a2a24, intensity: 0.45 },
    fog: { color: 0xc98a62, density: 0.0011 },
    wet: 0.0, puddles: 0.0, osm: 'assets/osm/dubai.json', locale: 'dubai', district: 'Downtown Dubai',
    windowsLit: 0.16, windowEmissive: 0.9, storefrontEmissive: 1.0,
    neon: 0.4, signIntensity: 1.6, lampIntensity: 0.25, lampHead: 3,
    headlight: 25, tailBase: 1.2,
    bloom: { strength: 0.35, radius: 0.4, threshold: 2.2 },
    grade: { tint: [1.06, 1.0, 0.9], contrast: 1.08, saturation: 1.08, vignette: 0.42, grain: 0.02, lift: [0.012, 0.006, 0.0] },
    player: { model: 'concept-car', color: 0xd96a00, name: 'Thunder RS' },
    handling: { accel: 9.0, top: 66, brake: 12, grip: 6.2, driftGrip: 1.7, steer: 1.15, oversteer: 1.35, mass: 1.0, nitro: true, nitroBoost: 1.5 },
    camera: { dist: 5.6, height: 2.15, lookH: 1.15, lag: 7.5, fov: 60, fovMax: 84, roll: 0.025, lookAhead: 3.5 },
    smokeColor: [0.85, 0.75, 0.66], skidAlpha: 0.45,
  },
};

export const CAR_TYPES = {
  'concept-car':  { file: 'concept-car',  lod1: 'concept-car',       name: 'Thunder',   accel: 1.12, top: 1.05, grip: 1.03, mass: 1.15 },
  'muscle-car':   { file: 'muscle-car',   lod1: 'muscle-car_lod1',   name: 'Muscle',    accel: 1.0,  top: 1.0,  grip: 0.95, mass: 1.35 },
  'supercar':     { file: 'supercar',     lod1: 'supercar_lod1',     name: 'Supercar',  accel: 1.15, top: 1.06, grip: 1.05, mass: 1.1 },
  'family-sedan': { file: 'family-sedan_lod1', lod1: 'family-sedan_lod1', name: 'Sedan', accel: 0.72, top: 0.8, grip: 1.0, mass: 1.3 },
  'hatchback':    { file: 'hatchback_lod1', lod1: 'hatchback_lod1', name: 'Hatchback', accel: 0.75, top: 0.78, grip: 1.08, mass: 1.0 },
  'suv':          { file: 'suv_lod1',     lod1: 'suv_lod1',          name: 'SUV',       accel: 0.7,  top: 0.76, grip: 0.92, mass: 1.6 },
  'yellow-taxi':  { file: 'yellow-taxi_lod1', lod1: 'yellow-taxi_lod1', name: 'Taxi',  accel: 0.78, top: 0.82, grip: 1.0, mass: 1.35 },
  'police-car':   { file: 'police-car',   lod1: 'police-car_lod1',   name: 'Interceptor', accel: 1.0, top: 1.0, grip: 1.0, mass: 1.45 },
};

export const CIVILIAN_TYPES = ['family-sedan', 'hatchback', 'suv', 'yellow-taxi', 'yellow-taxi', 'family-sedan'];
// weighted to white / pearl / silver / black like real Tokyo and Dubai traffic
export const CIVILIAN_COLORS = [0xeeeeea, 0xe8e6e0, 0xf2f1ec, 0x8a8d91, 0xb8b9bb, 0x101114, 0x1a1b1f, 0x1d2f4f, 0x5a1a1a, 0x3c3f46, 0x9c7b45, 0xd9d6cf];

export function getBuildId() {
  const p = new URLSearchParams(location.search).get('build');
  return (p || window.RT_BUILD || 'A').toUpperCase() === 'B' ? 'B' : 'A';
}

export const IS_PHONE = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(innerWidth, innerHeight) < 900);
export function getQuality() {
  const p = new URLSearchParams(location.search).get('q');
  if (p === 'low' || p === 'high' || p === 'ultra') return p;
  if (IS_PHONE) return 'low'; // CP6: phones always start on the crisp phone preset (an old stored desktop preset is ignored)
  const s = localStorage.getItem('rt_quality');
  if (s === 'low' || s === 'high' || s === 'ultra') return s;
  return 'high';
}
export const BUILD_VERSION = 'CP7 · 2026-12-06';
export const ASSET_Q = '?v=cp7';

export const QUALITY = {
  ultra: { pixelRatio: 2.0, shadowSize: 4096, msaa: 4, reflection: true, reflScale: 0.75, lampLights: 12, sirenLights: 6, traffic: 28, maxCops: 10, policeLod0: true, bloom: true, fxaa: false, smaa: true, gtao: true, lut: true, shafts: true, haze: true, rain: 1.4, particles: 1.4, aiCull: 260 },
  high:  { pixelRatio: 1.5, shadowSize: 2048, msaa: 4, reflection: true, reflScale: 0.5, lampLights: 8, sirenLights: 4, traffic: 22, maxCops: 8, policeLod0: true, bloom: true, fxaa: false, smaa: false, gtao: false, lut: true, shafts: true, haze: true, rain: 1.0, particles: 1.0, aiCull: 200 },
  low:   { pixelRatio: 2.0, adaptive: true, direct: true, shadowSize: 1024, msaa: 0, reflection: false, reflScale: 0.35, lampLights: 3, sirenLights: 2, traffic: 12, maxCops: 5, policeLod0: false, bloom: false, fxaa: false, smaa: false, gtao: false, lut: true, shafts: false, haze: false, rain: 0.5, particles: 0.5, aiCull: 95, lowCar: true },
};
