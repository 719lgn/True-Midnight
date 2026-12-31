const canvas = document.getElementById('worldCanvas');
const ctx = canvas.getContext('2d');

// Camera & App State
let mode = 'follow'; // Starts locked onto the moving Midnight meridian
let selectedTZIndex = 14; // Default UTC
let includeActiveDst = true; // Default to including active DST polygons/offsets
let zoomLevel = window.innerWidth <= 760 ? 2.4 : window.innerWidth <= 1200 ? 1.8 : 1.5;
let centerLon = 0;
let centerLat = 15;
let isDragging = false;
let dragLast = { x: 0, y: 0 };
const SANTA_TIMEZONE_SWEEP_HOURS = Math.max(...TIME_ZONES.map(zone => zone.offset)) -
  Math.min(...TIME_ZONES.map(zone => zone.offset));
const SANTA_ROUTE_DURATION_HOURS = SANTA_TIMEZONE_SWEEP_HOURS + 0.25;
let santaRouteWasVisible = false;

// Loaded GeoJSON Datasets
let landGeoJSON = null;
let bordersGeoJSON = null;
let tzPolygons = [];
let derivedIDL = null;

// DST Hatch Patterns & Classification
function createHatchPattern(direction, strokeStyle, dashed = false) {
  const tile = document.createElement('canvas');
  tile.width = 12;
  tile.height = 12;
  const tctx = tile.getContext('2d');
  tctx.strokeStyle = strokeStyle;
  tctx.lineWidth = 1.6;
  if (dashed) tctx.setLineDash([4, 3]);
  tctx.beginPath();
  if (direction === 'up-right') {
    // Down-to-up (/)
    tctx.moveTo(-2, 14);
    tctx.lineTo(14, -2);
    tctx.moveTo(-2, 2);
    tctx.lineTo(2, -2);
    tctx.moveTo(10, 14);
    tctx.lineTo(14, 10);
  } else {
    // Up-to-down (\)
    tctx.moveTo(-2, -2);
    tctx.lineTo(14, 14);
    tctx.moveTo(10, -2);
    tctx.lineTo(14, 2);
    tctx.moveTo(-2, 10);
    tctx.lineTo(2, 14);
  }
  tctx.stroke();
  return ctx.createPattern(tile, 'repeat');
}

const dstUnhighlightedFill = createHatchPattern('up-right', 'rgba(2, 6, 23, 0.9)', true);
const dstExtraneousFill = createHatchPattern('up-right', 'rgba(34, 197, 94, 0.9)', false);
const dstExcludedFill = createHatchPattern('down-right', 'rgba(239, 68, 68, 0.9)', false);

function getFeatureDstKind(feature, zoneOffset) {
  const props = feature?.properties || {};
  const dstOffset = typeof props.dst === 'number'
    ? props.dst
    : (typeof props.dst_offset === 'number' ? props.dst_offset : null);
  const corrInd = typeof props.corr_ind === 'number' ? props.corr_ind : 0;
  const usesDstFlag = Boolean(
    props.uses_dst ||
    props.is_dst ||
    (typeof props.dst === 'string' && props.dst.trim() !== '' && props.dst !== '0' && !/^none$/i.test(props.dst))
  );

  // Extraneous: not in the standard time zone offset, added due to DST
  if ((dstOffset !== null && Number.isFinite(dstOffset) && Math.abs(dstOffset - zoneOffset) >= 0.05) || corrInd > 0) {
    return 'extraneous';
  }

  // Excluded: within the time zone, not using standard time at the moment
  if (usesDstFlag || corrInd < 0) {
    return 'excluded';
  }

  return null;
}

function updateDstToggleButton() {
  const button = document.getElementById('dst-toggle');
  if (!button) return;
  button.setAttribute('aria-pressed', String(includeActiveDst));
  const label = includeActiveDst
    ? 'Active DST polygons included by default (click to exclude)'
    : 'Active DST polygons excluded (click to include)';
  button.setAttribute('aria-label', label);
  button.title = label;
}

function toggleActiveDst() {
  includeActiveDst = !includeActiveDst;
  updateDstToggleButton();
}

// Helper to inject external JS libraries cleanly
function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
    document.head.appendChild(script);
  });
}

// Bootstrap D3, TopoJSON, and Open-Source Map Data
async function init() {
  const banner = document.getElementById('loading-banner');
  updateDstToggleButton();

  try {
    banner.innerText = "Loading D3 & TopoJSON libraries...";
    await loadScript(CDN_URLS.d3);
    await loadScript(CDN_URLS.topojson);
  } catch (err) {
    banner.innerText = "Error: Could not load D3/TopoJSON from CDN.";
    console.error(err);
    return;
  }

  requestAnimationFrame(draw);

  if (window.location.protocol === 'file:') {
    banner.innerHTML =
      "Opened via <code>file://</code> — run <code>python3 -m http.server 8000</code> and open <b>http://localhost:8000</b>";
    return;
  }

  // 1. Load Continents & Country Borders
  try {
    banner.innerText = "Loading world continents...";
    const worldRes = await fetch(CDN_URLS.worldAtlas).then(r => r.json());
    landGeoJSON = topojson.feature(worldRes, worldRes.objects.land);
    bordersGeoJSON = topojson.mesh(worldRes, worldRes.objects.countries, (a, b) => a !== b);
  } catch (err) {
    console.warn("Could not load world atlas:", err);
  }

  // 2. Load Political Time Zone Polygons
  try {
    banner.innerText = "Loading time zone borders...";
    const tzRes = await fetch(CDN_URLS.timeZonesGeo).then(r => {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
    tzPolygons = (tzRes.features || []).map(fixPolygonWinding);
  } catch (err) {
    console.warn("Could not load time zones:", err);
  }

  // 3. Add large population centers from the global populated-places dataset.
  try {
    banner.innerText = "Loading population coverage cities...";
    const placesRes = await fetch(CDN_URLS.populatedPlaces).then(r => {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
    addGlobalPopulationCities(placesRes.features || []);
  } catch (err) {
    console.warn("Could not load population coverage cities:", err);
  }
  assignCityTimeZoneOffsets();

  // 4. Load Official International Date Line
  try {
    banner.innerText = "Loading International Date Line...";
    const linesRes = await fetch(CDN_URLS.geoLines).then(r => {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
    derivedIDL = (linesRes.features || []).find(f =>
      f.properties && Object.values(f.properties).some(v => typeof v === 'string' && /date line/i.test(v))
    );
  } catch (err) {
    console.warn("Could not load IDL:", err);
  }

  banner.style.display = 'none';
}

function addGlobalPopulationCities(features) {
  const alpha2ByAlpha3 = new Map();
  features.forEach(feature => {
    const properties = feature.properties || {};
    const population = Number(properties.pop_max);
    const iso = properties.adm0_a3;
    const isoAlpha2 = properties.iso_a2;
    const coordinates = feature.geometry?.coordinates;
    const lon = Number(properties.longitude ?? coordinates?.[0]);
    const lat = Number(properties.latitude ?? coordinates?.[1]);
    if (iso && isoAlpha2 && isoAlpha2 !== '-99') alpha2ByAlpha3.set(iso, isoAlpha2);
    if (population < 1000000 || !Number.isFinite(lat) || !Number.isFinite(lon) || ['ATA', 'VAT'].includes(iso)) return;

    const isDuplicate = CITIES.some(city => {
      const latitudeDelta = Math.abs(city.lat - lat);
      const longitudeDelta = Math.abs(((city.lon - lon + 540) % 360) - 180) * Math.cos(lat * Math.PI / 180);
      return latitudeDelta < 0.02 && longitudeDelta < 0.02;
    });
    if (isDuplicate) return;

    CITIES.push({
      iso,
      isoAlpha2: isoAlpha2 !== '-99' ? isoAlpha2 : null,
      name: properties.name,
      lat,
      lon,
      population,
      kind: 'population coverage'
    });
  });
  CITIES.forEach(city => {
    if (city.iso && alpha2ByAlpha3.has(city.iso)) city.popupCountryKey = alpha2ByAlpha3.get(city.iso);
    else if (city.iso) city.popupCountryKey = city.iso;
  });
}

// Fix spherical GeoJSON ring winding order so D3 never inverts fills across the antipode
function fixPolygonWinding(feature) {
  function rewindRing(ring, isHole) {
    if (ring.length < 4) return ring;
    const area = d3.geoArea({ type: "Polygon", coordinates: [ring] });
    const shouldReverse = isHole ? area < 2 * Math.PI : area > 2 * Math.PI;
    return shouldReverse ? ring.slice().reverse() : ring;
  }

  if (feature.geometry.type === 'Polygon') {
    feature.geometry.coordinates = feature.geometry.coordinates.map((ring, i) => rewindRing(ring, i > 0));
  } else if (feature.geometry.type === 'MultiPolygon') {
    feature.geometry.coordinates = feature.geometry.coordinates.map(poly =>
      poly.map((ring, i) => rewindRing(ring, i > 0))
    );
  }
  return feature;
}

const CITY_UTC_OFFSET_FALLBACKS = {
  AL: 1, AO: 1, AT: 1, BA: 1, CM: 1, CF: 1, TD: 1, CG: 1, HR: 1, CZ: 1,
  CD: 1, DK: 1, GQ: 1, GA: 1, DE: 1, HU: 1, IT: 1, LI: 1, MT: 1, ME: 1,
  MK: 1, NO: 1, PL: 1, SM: 1, RS: 1, SK: 1, SI: 1, SJ: 1, SE: 1, TN: 1,
  NA: 2, JM: -5, VE: -4,
  DEU: 1, HUN: 1, ITA: 1, POL: 1, CHE: 1, CZE: 1, SWE: 1, CMR: 1, NGA: 1, AGO: 1
};
const CITY_UTC_OFFSET_OVERRIDES = { NF: 11, VE: -4, VEN: -4 };
const POLYGON_UTC_OFFSET_OVERRIDES = { '-4.5': -4, '11.5': 11 };

function assignCityTimeZoneOffsets() {
  CITIES.forEach(city => {
    if (city === SANTA_BASE) return;
    if (CITY_UTC_OFFSET_OVERRIDES[city.iso] !== undefined) {
      city.utcOffset = CITY_UTC_OFFSET_OVERRIDES[city.iso];
      return;
    }
    if (Number.isFinite(city.utcOffset)) return;
    const zoneFeature = tzPolygons.find(feature =>
      typeof feature.properties.zone === 'number' && d3.geoContains(feature, [city.lon, city.lat])
    );
    city.utcOffset = zoneFeature?.properties.zone ?? CITY_UTC_OFFSET_FALLBACKS[city.iso] ?? null;
  });
  buildSantaFlightPath();
}

function routeDistanceScore(from, to) {
  const longitudeDelta = ((to.lon - from.lon + 540) % 360) - 180;
  const meanLatitude = ((from.lat + to.lat) / 2) * Math.PI / 180;
  const adjustedLongitudeDelta = longitudeDelta * Math.cos(meanLatitude);
  const latitudeDelta = to.lat - from.lat;
  return latitudeDelta ** 2 + adjustedLongitudeDelta ** 2;
}

function buildSantaFlightPath() {
  const locationsByKey = new Map();
  CITIES.forEach(city => {
    if (city === SANTA_BASE || !Number.isFinite(city.utcOffset)) return;
    const key = `${city.lat.toFixed(4)}:${city.lon.toFixed(4)}`;
    let stop = locationsByKey.get(key);
    if (!stop) {
      stop = { name: city.name, cities: [], lat: city.lat, lon: city.lon, utcOffset: city.utcOffset };
      locationsByKey.set(key, stop);
    }
    stop.cities.push(city);
  });

  const allStops = [...locationsByKey.values()];
  const finalStopNames = ['Port-aux-Francais', 'Amundsen-Scott Base'];
  const finalStops = finalStopNames.map(name =>
    allStops.find(stop => stop.cities.some(city => city.name === name))
  ).filter(Boolean);
  const finalCitySet = new Set(finalStops.flatMap(stop => stop.cities));
  const groupedStops = new Map();

  allStops.filter(stop => !stop.cities.some(city => finalCitySet.has(city))).forEach(stop => {
    const group = groupedStops.get(stop.utcOffset) || [];
    group.push(stop);
    groupedStops.set(stop.utcOffset, group);
  });

  const offsets = TIME_ZONES.map(zone => zone.offset).sort((a, b) => b - a);
  const orderedStops = [];
  let current = SANTA_BASE;

  offsets.forEach((offset, zoneIndex) => {
    const remaining = groupedStops.get(offset) || [];
    const groupSize = remaining.length;
    const nextOffset = offsets[zoneIndex + 1];
    const windowStart = Math.max(...offsets) - offset;
    const windowEnd = nextOffset === undefined ? SANTA_TIMEZONE_SWEEP_HOURS : Math.max(...offsets) - nextOffset;
    let completedInOffset = 0;

    while (remaining.length > 0) {
      let nearestIndex = 0;
      for (let index = 1; index < remaining.length; index += 1) {
        if (routeDistanceScore(current, remaining[index]) < routeDistanceScore(current, remaining[nearestIndex])) {
          nearestIndex = index;
        }
      }
      const [stop] = remaining.splice(nearestIndex, 1);
      stop.elapsedHours = windowStart + ((completedInOffset + 1) / (groupSize + 1)) * (windowEnd - windowStart);
      completedInOffset += 1;
      orderedStops.push(stop);
      current = stop;
    }
  });

  finalStops.forEach((stop, index) => {
    stop.elapsedHours = SANTA_TIMEZONE_SWEEP_HOURS + 0.05 + index * 0.1;
    orderedStops.push(stop);
  });

  SANTA_ROUTE_STOPS = [
    { ...SANTA_BASE, elapsedHours: 0 },
    ...orderedStops,
    { ...SANTA_BASE, elapsedHours: SANTA_ROUTE_DURATION_HOURS }
  ];
}

function getSantaRouteProgress(nowMs) {
  const utcYear = new Date(nowMs).getUTCFullYear();
  for (let routeYear = utcYear - 1; routeYear <= utcYear + 1; routeYear += 1) {
    const startMs = Date.UTC(routeYear, 11, 24) - 14 * 3600000;
    const elapsedMs = nowMs - startMs;
    const durationMs = SANTA_ROUTE_DURATION_HOURS * 3600000;
    if (elapsedMs >= 0 && elapsedMs <= durationMs) {
      return { elapsedHours: elapsedMs / 3600000 };
    }
  }
  return null;
}

function getSantaRouteGeometry(elapsedHours) {
  const coordinates = [];
  for (let index = 0; index < SANTA_ROUTE_STOPS.length; index += 1) {
    const stop = SANTA_ROUTE_STOPS[index];
    if (elapsedHours >= stop.elapsedHours) {
      coordinates.push([stop.lon, stop.lat]);
      continue;
    }

    const previous = SANTA_ROUTE_STOPS[index - 1];
    const progress = (elapsedHours - previous.elapsedHours) / (stop.elapsedHours - previous.elapsedHours);
    const position = d3.geoInterpolate(
      [previous.lon, previous.lat],
      [stop.lon, stop.lat]
    )(Math.max(0, Math.min(1, progress)));
    coordinates.push(position);
    return { coordinates, position };
  }

  const lastStop = SANTA_ROUTE_STOPS[SANTA_ROUTE_STOPS.length - 1];
  return { coordinates, position: [lastStop.lon, lastStop.lat] };
}

// Resize Canvas cleanly
function resize() {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// Pan, Pinch, and Wheel Controls
let currentProjection = null;
let dragStartPos = { x: 0, y: 0 };
const activePointers = new Map();
let pinchStartDistance = 0;
let pinchStartZoom = 1;
let pinchLastCenter = { x: 0, y: 0 };
let wasPinching = false;

function getFollowZoom() {
  const width = canvas.parentElement?.clientWidth || window.innerWidth;
  if (width <= 760) return 2.4;
  if (width <= 1200) return 1.8;
  return 1.5;
}

function clampView() {
  zoomLevel = Math.max(1, Math.min(12, zoomLevel));
  centerLon = ((centerLon + 540) % 360) - 180;

  const width = canvas.parentElement?.clientWidth || window.innerWidth;
  const height = canvas.parentElement?.clientHeight || window.innerHeight;
  const visibleLatitudeSpan = height * 360 / (width * zoomLevel);
  const maxLat = Math.max(35, Math.min(80, 90 - visibleLatitudeSpan / 2));
  centerLat = Math.max(-maxLat, Math.min(maxLat, centerLat));
}

function pointerDistance() {
  const points = [...activePointers.values()];
  if (points.length < 2) return 0;
  return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
}

function pointerCenter() {
  const points = [...activePointers.values()];
  if (points.length < 2) return { x: 0, y: 0 };
  return {
    x: (points[0].x + points[1].x) / 2,
    y: (points[0].y + points[1].y) / 2
  };
}

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  isDragging = true;
  dragLast = { x: e.clientX, y: e.clientY };
  dragStartPos = { x: e.clientX, y: e.clientY };

  if (activePointers.size === 2) {
    wasPinching = true;
    pinchStartDistance = pointerDistance();
    pinchStartZoom = zoomLevel;
    pinchLastCenter = pointerCenter();
  }
});

canvas.addEventListener('pointermove', e => {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size >= 2) {
    const distance = pointerDistance();
    if (pinchStartDistance > 0) {
      zoomLevel = pinchStartZoom * distance / pinchStartDistance;
    }

    const center = pointerCenter();
    const dx = center.x - pinchLastCenter.x;
    const dy = center.y - pinchLastCenter.y;
    pinchLastCenter = center;

    const w = canvas.parentElement.clientWidth;
    const degPerPx = 360 / (w * zoomLevel);
    if (mode === 'roam') centerLon -= dx * degPerPx;
    centerLat += dy * degPerPx;
    clampView();
    return;
  }

  const dx = e.clientX - dragLast.x;
  const dy = e.clientY - dragLast.y;
  dragLast = { x: e.clientX, y: e.clientY };

  const w = canvas.parentElement.clientWidth;
  const degPerPx = 360 / (w * zoomLevel);

  if (mode === 'roam') {
    centerLon -= dx * degPerPx;
  }
  centerLat += dy * degPerPx;
  clampView();
});

function finishPointer(e) {
  if (!activePointers.has(e.pointerId)) return;

  if (activePointers.size === 1) {
    const dist = Math.hypot(e.clientX - dragStartPos.x, e.clientY - dragStartPos.y);
    if (!wasPinching && dist < 5 && currentProjection && tzPolygons.length > 0) {
      const rect = canvas.getBoundingClientRect();
      const clickXY = [e.clientX - rect.left, e.clientY - rect.top];
      const rawCoords = currentProjection.invert(clickXY);

      if (rawCoords && !isNaN(rawCoords[0]) && !isNaN(rawCoords[1])) {
        const normLon = ((rawCoords[0] + 540) % 360) - 180;
        const hitFeature = tzPolygons.find(f => d3.geoContains(f, [normLon, rawCoords[1]]));
        if (hitFeature && typeof hitFeature.properties.zone === 'number') {
          const polygonOffset = hitFeature.properties.zone;
          const baseOffset = POLYGON_UTC_OFFSET_OVERRIDES[polygonOffset] ?? polygonOffset;
          const props = hitFeature.properties || {};
          const dstOffset = typeof props.dst === 'number'
            ? props.dst
            : (typeof props.dst_offset === 'number' ? props.dst_offset : null);
          const clickedOffset = includeActiveDst && dstOffset !== null && Number.isFinite(dstOffset)
            ? dstOffset
            : baseOffset;
          const foundIdx = TIME_ZONES.findIndex(tz => Math.abs(tz.offset - clickedOffset) < 0.05);
          if (foundIdx !== -1) selectedTZIndex = foundIdx;
        }
      }
    }
  }

  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) {
    isDragging = false;
    wasPinching = false;
  } else {
    const remaining = [...activePointers.values()][0];
    dragLast = { x: remaining.x, y: remaining.y };
  }
}

canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);

canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.18 : 0.85;
  zoomBy(factor);
}, { passive: false });

function zoomBy(factor) {
  zoomLevel *= factor;
  if (zoomLevel === 1) centerLat = 15;
  clampView();
}

const legend = document.getElementById('legend');
const legendToggle = document.getElementById('legend-toggle');

legendToggle?.addEventListener('click', () => {
  const isCollapsed = legend.classList.toggle('is-collapsed');
  legendToggle.setAttribute('aria-expanded', String(!isCollapsed));
  legendToggle.textContent = isCollapsed ? '+' : '−';
  legendToggle.title = isCollapsed ? 'Expand key' : 'Collapse key';
  legendToggle.setAttribute('aria-label', legendToggle.title);
});

function resetView() {
  zoomLevel = 1;
  centerLon = 0;
  centerLat = 15;
  setMode('follow');
}

function setMode(newMode) {
  mode = newMode;
  if (mode === 'follow') {
    zoomLevel = Math.max(zoomLevel, getFollowZoom());
  } else if (zoomLevel < 1.25) {
    zoomLevel = 1;
  }
  clampView();

  const modeToggle = document.getElementById('mode-toggle');
  const followsMidnight = mode === 'follow';
  modeToggle.setAttribute('aria-pressed', String(followsMidnight));
  modeToggle.setAttribute('aria-label', followsMidnight ? 'Follow Midnight' : 'Free Roam');
  modeToggle.title = followsMidnight ? 'Follow Midnight' : 'Free Roam';
}

function toggleMode() {
  setMode(mode === 'follow' ? 'roam' : 'follow');
}

const OPEN_LOFI_TRACKS = [
  'openlofi/2-am-debug-loop.mp3',
  'openlofi/brushstrokes-and-rain.mp3',
  'openlofi/butter-and-windowlight.mp3',
  'openlofi/chapter-by-lamplight.mp3',
  'openlofi/coffee-ring-notebook.mp3',
  'openlofi/continue-screen-dreams.mp3',
  'openlofi/cursor-after-midnight.mp3',
  'openlofi/dog-eared-pages.mp3',
  'openlofi/dust-in-the-curtains.mp3',
  'openlofi/exhale-the-morning.mp3',
  'openlofi/faded-corners-of-the-page.mp3',
  'openlofi/first-coffee-thoughts.mp3',
  'openlofi/graphite-mornings.mp3',
  'openlofi/graphite-in-the-quiet.mp3',
  'openlofi/hour-between-clicks.mp3',
  'openlofi/kettle-before-work.mp3',
  'openlofi/margin-notes-at-dusk.mp3',
  'openlofi/mat-and-morning-light.mp3',
  'openlofi/morning-pages.mp3',
  'openlofi/morning-in-the-hiss.mp3',
  'openlofi/pancakes-in-the-sun.mp3',
  'openlofi/penciled-sunbeams.mp3',
  'openlofi/pixel-quest-save-point.mp3',
  'openlofi/quiet-lungs-quiet-light.mp3',
  'openlofi/stacks-of-quiet-hours.mp3',
  'openlofi/sunday-light-through-lace.mp3',
  'openlofi/sunrise-stretch-flow.mp3',
  'openlofi/terminal-rain.mp3',
  'openlofi/watercolors-by-the-window.mp3',
  'openlofi/a-taste-of-spring.mp3',
  'openlofi/after-school-rain.mp3',
  'openlofi/amber-sidewalks.mp3',
  'openlofi/amber-windowpane.mp3',
  'openlofi/autumn-on-the-window-glass.mp3',
  'openlofi/bloom-between-showers.mp3',
  'openlofi/blossoms-on-the-pavement.mp3',
  'openlofi/embers-after-midnight.mp3',
  'openlofi/fallen-leaves-loop.mp3',
  'openlofi/fieldnotes-at-dawn.mp3',
  'openlofi/fireplace-loop.mp3',
  'openlofi/hammock-in-the-shade.mp3',
  'openlofi/lemonade-film-grain.mp3',
  'openlofi/mist-over-green-fields.mp3',
  'openlofi/moon-over-red-dunes.mp3',
  'openlofi/palm-breeze-nap.mp3',
  'openlofi/petals-after-rain.mp3',
  'openlofi/petals-in-the-breeze.mp3',
  'openlofi/picnic-polaroids.mp3',
  'openlofi/sidewalk-puddles.mp3',
  'openlofi/snow-on-the-needle.mp3',
  'openlofi/spring-garden-loops.mp3',
  'openlofi/starlight-in-the-sand.mp3',
  'openlofi/storm-over-side-streets.mp3',
  'openlofi/thunder-in-the-dust.mp3',
  'openlofi/tide-stained-polaroids.mp3',
  'openlofi/winter-turntable.mp3',
  'openlofi/almost-floating.mp3',
  'openlofi/aurora-on-mute.mp3',
  'openlofi/blue-below-the-surface.mp3',
  'openlofi/cathedral-hiss.mp3',
  'openlofi/deep-space-loop.mp3',
  'openlofi/drifting-through-fog.mp3',
  'openlofi/first-light-on-the-ridge.mp3',
  'openlofi/ghosts-on-the-hillside.mp3',
  'openlofi/glasshouse-ghosts.mp3',
  'openlofi/green-after-midnight.mp3',
  'openlofi/misty-mountain-sunrise.mp3',
  'openlofi/moonlit-moss.mp3',
  'openlofi/orbiting-in-silence.mp3',
  'openlofi/polar-afterglow.mp3',
  'openlofi/satellite-lullaby.mp3',
  'openlofi/sea-glass-evening.mp3',
  'openlofi/soft-weightless-hours.mp3',
  'openlofi/stained-glass-static.mp3',
  'openlofi/tide-pools-at-twilight.mp3',
  'openlofi/underwater-dreamscape.mp3',
  'openlofi/warm-constellations.mp3',
  'openlofi/3am-sink-light.mp3',
  'openlofi/barefoot-in-the-kitchen.mp3',
  'openlofi/candle-wax-heart.mp3',
  'openlofi/envelope-on-the-bed.mp3',
  'openlofi/golden-afternoon-groove.mp3',
  'openlofi/honey-on-the-speakers.mp3',
  'openlofi/kitchen-after-the-party.mp3',
  'openlofi/lazy-love-letter-afternoon.mp3',
  'openlofi/midnight-notes-on-the-floor.mp3',
  'openlofi/midnight-table-talk.mp3',
  'openlofi/old-photos-new-heart.mp3',
  'openlofi/polaroids-in-a-shoebox.mp3',
  'openlofi/porcelain-heartbeat.mp3',
  'openlofi/rain-on-your-hoodie.mp3',
  'openlofi/record-player-embrace.mp3',
  'openlofi/rooftop-slow-jam.mp3',
  'openlofi/scattered-sheet-music.mp3',
  'openlofi/skyline-and-satin.mp3',
  'openlofi/slow-dance-in-the-living-room.mp3',
  'openlofi/slow-dancing-by-the-stove.mp3',
  'openlofi/velvet-candle-smoke.mp3',
  'openlofi/3-am-echoes.mp3',
  'openlofi/antenna-after-midnight.mp3',
  'openlofi/blinds-and-headlights.mp3',
  'openlofi/electric-puddles.mp3',
  'openlofi/elevator-to-the-moon.mp3',
  'openlofi/empty-street-static.mp3',
  'openlofi/half-empty-coupe.mp3',
  'openlofi/headlights-on-the-divider.mp3',
  'openlofi/high-rise-haze.mp3',
  'openlofi/last-call-at-table-nine.mp3',
  'openlofi/last-train-home.mp3',
  'openlofi/midnight-window-glow.mp3',
  'openlofi/midnight-on-my-mind.mp3',
  'openlofi/platform-after-rain.mp3',
  'openlofi/rain-off-the-neon-signs.mp3',
  'openlofi/rooftop-static-dreams.mp3',
  'openlofi/streetlights-in-the-rearview.mp3',
  'openlofi/warm-mile-markers.mp3',
  'openlofi/basement-groove-86.mp3',
  'openlofi/block-party-slow-jam.mp3',
  'openlofi/burnt-sunset-groove.mp3',
  'openlofi/cassette-basement-bounce.mp3',
  'openlofi/dust-on-the-needle.mp3',
  'openlofi/dusty-jukebox-heart.mp3',
  'openlofi/grandmas-kitchen-on-sunday.mp3',
  'openlofi/mirrorball-slow-roll.mp3',
  'openlofi/motel-soul-radio.mp3',
  'openlofi/neon-on-the-diner-floor.mp3',
  'openlofi/peach-cobbler-static.mp3',
  'openlofi/roller-rink-reverie.mp3',
  'openlofi/smoke-in-the-orange-sky.mp3',
  'openlofi/summer-curbside-glow.mp3',
  'openlofi/ashes-in-the-coffee-cup.mp3',
  'openlofi/breezy-afternoon-terrace.mp3',
  'openlofi/candlelit-at-70-bpm.mp3',
  'openlofi/dust-and-hardcovers.mp3',
  'openlofi/harbor-before-words.mp3',
  'openlofi/last-call-in-c-minor.mp3',
  'openlofi/linen-and-limoncello.mp3',
  'openlofi/midnight-amber-room.mp3',
  'openlofi/rain-on-the-boulevard.mp3',
  'openlofi/saxophone-in-the-rain.mp3',
  'openlofi/stacks-of-quiet-books.mp3',
  'openlofi/velvet-cigarette-haze.mp3',
  'openlofi/dusk-between-stoops.mp3',
  'openlofi/dust-on-the-morning-keys.mp3',
  'openlofi/glow-on-the-overpass.mp3',
  'openlofi/porchlight-golden-hour.mp3',
  'openlofi/sidewalk-slow-jam.mp3',
  'openlofi/soft-gold-sky.mp3',
  'openlofi/sunset-offbeat.mp3',
  'openlofi/window-seat-daydream.mp3',
  'openlofi/bamboo-shadow-waltz.mp3',
  'openlofi/bells-before-sunrise.mp3',
  'openlofi/lanterns-in-slow-motion.mp3',
  'openlofi/misty-steam-quiet-dreams.mp3',
  'openlofi/moon-through-bamboo.mp3',
  'openlofi/paper-lantern-rain.mp3',
  'openlofi/teacup-morning-fog.mp3',
  'openlofi/temple-at-dawn.mp3',
  'openlofi/cafe-da-tarde.mp3',
  'openlofi/cassette-pastel-nights.mp3',
  'openlofi/dusk-on-red-earth.mp3',
  'openlofi/end-scene-glow.mp3',
  'openlofi/midnight-steam-and-mango-skin.mp3',
  'openlofi/quiet-credits.mp3',
  'openlofi/savanna-slow-glow.mp3',
  'openlofi/vhs-heartbeat.mp3'
];

let lofiAudio = null;
let lofiTrackIndex = -1;
let lofiPlaying = false;

function pickRandomLofiIndex() {
  if (OPEN_LOFI_TRACKS.length === 0) return -1;
  if (OPEN_LOFI_TRACKS.length === 1) return 0;

  let nextIndex = Math.floor(Math.random() * OPEN_LOFI_TRACKS.length);
  if (nextIndex === lofiTrackIndex) {
    nextIndex = (nextIndex + 1) % OPEN_LOFI_TRACKS.length;
  }
  return nextIndex;
}

function setLofiTrack(index) {
  if (!lofiAudio || index < 0 || index >= OPEN_LOFI_TRACKS.length) return;
  lofiTrackIndex = index;
  lofiAudio.src = OPEN_LOFI_TRACKS[lofiTrackIndex];
  lofiAudio.load();
}

function updateMusicButton() {
  const button = document.getElementById('music-toggle');
  if (!button) return;
  button.setAttribute('aria-pressed', String(lofiPlaying));
  button.setAttribute('aria-label', lofiPlaying ? 'Pause lo-fi music' : 'Play lo-fi music');
  button.title = lofiPlaying ? 'Pause lo-fi music' : 'Play lo-fi music';
  button.classList.toggle('is-playing', lofiPlaying);
}

function initLofiPlayer() {
  if (lofiAudio || OPEN_LOFI_TRACKS.length === 0) return;

  lofiAudio = new Audio();
  lofiAudio.preload = 'none';
  lofiAudio.volume = 0.5;
  setLofiTrack(pickRandomLofiIndex());

  lofiAudio.addEventListener('play', () => {
    lofiPlaying = true;
    updateMusicButton();
  });

  lofiAudio.addEventListener('pause', () => {
    if (!lofiAudio.ended) {
      lofiPlaying = false;
      updateMusicButton();
    }
  });

  lofiAudio.addEventListener('ended', () => {
    nextLofiTrack().catch(err => {
      console.warn('Could not advance lo-fi track:', err);
      lofiPlaying = false;
      updateMusicButton();
    });
  });

  lofiAudio.addEventListener('error', () => {
    console.warn('Could not load lo-fi track:', OPEN_LOFI_TRACKS[lofiTrackIndex]);
    lofiPlaying = false;
    updateMusicButton();
  });
}

async function toggleLofiMusic() {
  initLofiPlayer();
  if (!lofiAudio) return;

  if (lofiPlaying) {
    lofiAudio.pause();
    lofiPlaying = false;
    updateMusicButton();
    return;
  }

  try {
    await lofiAudio.play();
    lofiPlaying = true;
  } catch (err) {
    console.warn('Could not start lo-fi music:', err);
    lofiPlaying = false;
  }

  updateMusicButton();
}

async function nextLofiTrack() {
  initLofiPlayer();
  if (!lofiAudio || OPEN_LOFI_TRACKS.length === 0) return;

  const shouldPlay = lofiPlaying || lofiAudio.ended;
  setLofiTrack(pickRandomLofiIndex());

  if (shouldPlay) {
    try {
      await lofiAudio.play();
      lofiPlaying = true;
    } catch (err) {
      console.warn('Could not play next lo-fi track:', err);
      lofiPlaying = false;
    }
  }

  updateMusicButton();
}

function changeTZ(dir) {
  selectedTZIndex = (selectedTZIndex + dir + TIME_ZONES.length) % TIME_ZONES.length;
}
function getDayDelta(utcDate, localDate) {
  const utcDayStart = Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
  const localDayStart = Date.UTC(localDate.getUTCFullYear(), localDate.getUTCMonth(), localDate.getUTCDate());
  return Math.round((localDayStart - utcDayStart) / 86400000);
}

const SEASONAL_EVENTS = [
  { month: 1, day: 1, name: "New Year's Day", greeting: 'Happy New Year!', followsLocalDate: true },
  { month: 3, day: 20, name: 'March Equinox', greeting: 'Happy Spring!' },
  { month: 6, day: 21, name: 'June Solstice', greeting: 'Happy Summer!' },
  { month: 9, day: 22, name: 'September Equinox', greeting: 'Happy Autumn!' },
  { month: 12, day: 21, name: 'December Solstice', greeting: 'Happy Winter!' },
  { month: 12, day: 25, name: 'Christmas', greeting: 'Merry Christmas!', followsLocalDate: true }
];
let lastSeasonalUpdateSecond = -1;
let lastSeasonalUpdateZoneIndex = -1;
let lastHolidayPopupCheckMs = null;
let activeHolidayPopup = null;
const holidayPopupQueue = [];
const HOLIDAY_POPUP_DURATION_MS = 7000;
const MAX_HOLIDAY_POPUP_CITIES = 6;

function formatUTCOffset(offset) {
  if (offset === 0) return 'UTC+00:00';
  const totalMinutes = Math.round(Math.abs(offset) * 60);
  const hours = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const minutes = String(totalMinutes % 60).padStart(2, '0');
  return `UTC${offset > 0 ? '+' : '-'}${hours}:${minutes}`;
}

function getNextSeasonalEvent(now) {
  const candidates = [];
  const year = now.getUTCFullYear();
  SEASONAL_EVENTS.forEach(event => {
    for (let eventYear = year; eventYear <= year + 1; eventYear += 1) {
      const eventDateUTC = Date.UTC(eventYear, event.month - 1, event.day);
      const countdownLabel = event.month === 1 ? String(eventYear) : event.name;

      if (event.followsLocalDate) {
        TIME_ZONES.forEach(zone => {
          const timestamp = eventDateUTC - zone.offset * 3600000;
          if (timestamp > now.getTime()) {
            candidates.push({ ...event, countdownLabel, eventOffset: zone.offset, timestamp });
          }
        });
      } else if (eventDateUTC > now.getTime()) {
        candidates.push({
          ...event,
          countdownLabel,
          eventOffset: TIME_ZONES[selectedTZIndex].offset,
          timestamp: eventDateUTC
        });
      }
    }
  });
  return candidates.reduce((next, event) => event.timestamp < next.timestamp ? event : next);
}

function getHolidayTransitionsBetween(startMs, endMs) {
  const firstYear = new Date(startMs).getUTCFullYear() - 1;
  const lastYear = new Date(endMs).getUTCFullYear() + 1;
  const transitions = [];

  for (let year = firstYear; year <= lastYear; year += 1) {
    SEASONAL_EVENTS.filter(event => event.followsLocalDate).forEach(event => {
      const eventDateUTC = Date.UTC(year, event.month - 1, event.day);
      TIME_ZONES.forEach(zone => {
        const timestamp = eventDateUTC - zone.offset * 3600000;
        if (timestamp > startMs && timestamp <= endMs) {
          transitions.push({ event, offset: zone.offset, timestamp });
        }
      });
    });
  }

  return transitions.sort((a, b) => a.timestamp - b.timestamp);
}

function getInclusiveHolidayCities(offset) {
  const bestCityByCountry = new Map();
  CITIES.filter(city => Number.isFinite(city.utcOffset) && Math.abs(city.utcOffset - offset) < 0.05)
    .forEach(city => {
      const countryKey = city.popupCountryKey || city.iso || `${city.name}:${city.lat}:${city.lon}`;
      const population = Number(city.population) || 0;
      const current = bestCityByCountry.get(countryKey);
      if (!current || population > (Number(current.population) || 0)) {
        bestCityByCountry.set(countryKey, city);
      }
    });

  return [...bestCityByCountry.values()]
    .sort((a, b) => (Number(b.population) || 0) - (Number(a.population) || 0) || a.name.localeCompare(b.name))
    .slice(0, MAX_HOLIDAY_POPUP_CITIES)
    .map(city => city.name);
}

function updateHolidayPopup(now) {
  const nowMs = now.getTime();
  if (lastHolidayPopupCheckMs === null) {
    lastHolidayPopupCheckMs = nowMs;
  } else if (nowMs > lastHolidayPopupCheckMs) {
    holidayPopupQueue.push(...getHolidayTransitionsBetween(lastHolidayPopupCheckMs, nowMs));
    lastHolidayPopupCheckMs = nowMs;
  } else if (nowMs < lastHolidayPopupCheckMs) {
    lastHolidayPopupCheckMs = nowMs;
  }

  if (activeHolidayPopup && nowMs >= activeHolidayPopup.until) {
    activeHolidayPopup = null;
  }
  if (!activeHolidayPopup && holidayPopupQueue.length > 0) {
    activeHolidayPopup = {
      ...holidayPopupQueue.shift(),
      until: nowMs + HOLIDAY_POPUP_DURATION_MS
    };
  }

  const seasonalGreeting = SEASONAL_EVENTS.find(event =>
    !event.followsLocalDate && event.month === now.getUTCMonth() + 1 && event.day === now.getUTCDate()
  );
  const holidayCities = activeHolidayPopup ? getInclusiveHolidayCities(activeHolidayPopup.offset) : [];
  const message = activeHolidayPopup
    ? `${activeHolidayPopup.event.greeting} · ${formatUTCOffset(activeHolidayPopup.offset)} · ${holidayCities.join(', ')}`
    : seasonalGreeting?.greeting || '';
  const greeting = document.getElementById('event-greeting');

  if (!message) {
    greeting.classList.remove('is-visible');
    greeting.hidden = true;
    return;
  }

  if (greeting.hidden || greeting.textContent !== message) {
    greeting.textContent = message;
    greeting.hidden = false;
    greeting.classList.remove('is-visible');
    requestAnimationFrame(() => {
      if (!greeting.hidden && greeting.textContent === message) greeting.classList.add('is-visible');
    });
  }
}

function updateSeasonalEvent(now) {
  const currentSecond = Math.floor(now.getTime() / 1000);
  if (currentSecond === lastSeasonalUpdateSecond && selectedTZIndex === lastSeasonalUpdateZoneIndex) return;
  lastSeasonalUpdateSecond = currentSecond;
  lastSeasonalUpdateZoneIndex = selectedTZIndex;

  const nextEvent = getNextSeasonalEvent(now);
  const remaining = Math.floor((nextEvent.timestamp - now.getTime()) / 1000);
  const days = Math.floor(remaining / 86400);
  const hours = Math.floor((remaining % 86400) / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;
  const countdown = days > 0
    ? `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`
    : `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  const localEventDate = new Date(nextEvent.timestamp + nextEvent.eventOffset * 3600000);
  const localEventTime = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC'
  }).format(localEventDate);
  document.getElementById('special-countdown').textContent =
    `Next ${nextEvent.countdownLabel} · ${formatUTCOffset(nextEvent.eventOffset)} · ${localEventTime} · ${countdown}`;

  updateHolidayPopup(now);
}

// Main Render Loop
function draw() {
  const now = Date.now();
  const currentDate = new Date(now);
  const w = canvas.parentElement.clientWidth;
  const h = canvas.parentElement.clientHeight;
  const sun = Astronomy.getSunPosition(currentDate);

  if (mode === 'follow') {
    centerLon = sun.midnightLon;
  }
  clampView();

  document.getElementById('utc-clock').innerText = `UTC: ${currentDate.toUTCString()}`;
  updateSeasonalEvent(currentDate);

  const baseScale = (w / (2 * Math.PI)) * zoomLevel;
  const projection = d3.geoEquirectangular()
    .scale(baseScale)
    .rotate(new Array(-centerLon, 0))
    .center(new Array(0, centerLat))
    .translate(new Array(w / 2, h / 2));

  currentProjection = projection;
  const path = d3.geoPath(projection, ctx);

  // 1. Ocean Background
  ctx.fillStyle = '#101827';
  ctx.fillRect(0, 0, w, h);

  // Graticule Grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  path(d3.geoGraticule10());
  ctx.stroke();

  // 2. Land Base
  if (landGeoJSON) {
    ctx.fillStyle = 'rgba(71, 85, 105, 0.92)';
    ctx.beginPath();
    path(landGeoJSON);
    ctx.fill();
  }

  // 3. Real-World Time Zone Regions (3 Colors + DST Overlays + Clean Borders + Selected Highlight)
  const selectedOffset = TIME_ZONES[selectedTZIndex].offset;
  const selectedFeatures = [];
  if (tzPolygons.length > 0) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.7;

    tzPolygons.forEach(feature => {
      const zoneOffset = feature.properties.zone;
      if (typeof zoneOffset !== 'number') return;

      const localTime = new Date(now + zoneOffset * 3600 * 1000);
      const dayDelta = getDayDelta(currentDate, localTime);
      const isSelected = Math.abs(zoneOffset - selectedOffset) < 0.05;
      const dstKind = getFeatureDstKind(feature, zoneOffset);
      const showDstOverlay = dstKind && (includeActiveDst || dstKind !== 'extraneous');

      ctx.beginPath();
      path(feature);

      if (dayDelta === -1) {
        ctx.fillStyle = 'rgba(168, 85, 247, 0.34)';
      } else if (dayDelta === 1) {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.34)';
      } else {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      }
      ctx.fill();

      if (showDstOverlay && !isSelected) {
        if (dstUnhighlightedFill) {
          ctx.fillStyle = dstUnhighlightedFill;
          ctx.fill();
        }
        ctx.save();
        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // Clean time zone border
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.stroke();

      if (isSelected) selectedFeatures.push(feature);
    });

    // Draw selected time zone highlight on top
    selectedFeatures.forEach(feature => {
      const zoneOffset = feature.properties.zone;
      const selectedDstKind = getFeatureDstKind(feature, zoneOffset);

      ctx.beginPath();
      path(feature);
      ctx.fillStyle = 'rgba(251, 191, 36, 0.46)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.95)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      if (includeActiveDst && selectedDstKind === 'extraneous') {
        if (dstExtraneousFill) {
          ctx.fillStyle = dstExtraneousFill;
          ctx.fill();
        }
        ctx.save();
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      } else if (selectedDstKind === 'excluded') {
        if (dstExcludedFill) {
          ctx.fillStyle = dstExcludedFill;
          ctx.fill();
        }
        ctx.save();
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    });

    ctx.restore();
  }

  // 4. Country Borders
  if (landGeoJSON) {
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    path(bordersGeoJSON);
    ctx.stroke();
  }

  // 5. Spherical Day/Night Terminator Wave
  const nightGeo = Astronomy.getNightGeoJSON(sun);
  ctx.fillStyle = 'rgba(2, 6, 23, 0.30)';
  ctx.beginPath();
  path(nightGeo);
  ctx.fill();

  const projectNightCircle = d3.geoPath(projection);
  const twilightBands = [
    { outer: 90, inner: 84, color: 'rgba(91, 143, 169, 0.10)' },
    { outer: 84, inner: 78, color: 'rgba(30, 58, 95, 0.16)' },
    { outer: 78, inner: 72, color: 'rgba(12, 24, 45, 0.32)' }
  ];
  twilightBands.forEach(band => {
    const bandPath = new Path2D();
    bandPath.addPath(new Path2D(projectNightCircle(Astronomy.getNightGeoJSON(sun, band.outer))));
    bandPath.addPath(new Path2D(projectNightCircle(Astronomy.getNightGeoJSON(sun, band.inner))));
    ctx.fillStyle = band.color;
    ctx.fill(bandPath, 'evenodd');
  });

  ctx.fillStyle = 'rgba(2, 6, 23, 0.34)';
  ctx.beginPath();
  path(Astronomy.getNightGeoJSON(sun, 72));
  ctx.fill();

  if (landGeoJSON) {
    ctx.save();
    ctx.beginPath();
    path(nightGeo);
    ctx.clip();

    ctx.fillStyle = 'rgba(71, 85, 105, 0.42)';
    ctx.beginPath();
    path(landGeoJSON);
    ctx.fill();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    path(bordersGeoJSON);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    path(landGeoJSON);
    ctx.clip();
    selectedFeatures.forEach(feature => {
      ctx.beginPath();
      path(feature);
      ctx.fillStyle = 'rgba(251, 191, 36, 0.5)';
      ctx.fill();
    });
    ctx.restore();

    selectedFeatures.forEach(feature => {
      ctx.beginPath();
      path(feature);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.95)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    });
    ctx.restore();
  }

  ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 5. Official International Date Line (Dashed)
  if (derivedIDL) {
    ctx.save();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(new Array(6, 5));
    ctx.beginPath();
    path(derivedIDL);
    ctx.stroke();
    ctx.restore();
  }

  // 6. Solar Noon Meridian & Subsolar Point
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 2;
  ctx.beginPath();
  path({ type: "LineString", coordinates: [[sun.noonLon, 89.9], [sun.noonLon, -89.9]] });
  ctx.stroke();

  const sunXY = projection([sun.noonLon, sun.declination]);
  if (sunXY) {
    ctx.fillStyle = '#facc15';
    ctx.font = 'bold 11px sans-serif';
    const labelWidth = ctx.measureText('☀ NOON').width;

    const noonCopies = [sunXY[0]];
    [-w, w].forEach(offset => {
      const wrappedX = sunXY[0] + offset;
      if (wrappedX >= 0 && wrappedX <= w) noonCopies.push(wrappedX);
    });

    noonCopies.forEach(x => {
      ctx.beginPath();
      ctx.arc(x, sunXY[1], 5.5, 0, Math.PI * 2);
      ctx.fill();

      if (mode === 'follow') {
        ctx.fillText('☀ NOON', x - labelWidth - 8, sunXY[1] + 4);
      } else {
        ctx.fillText('☀ NOON', x + 8, sunXY[1] + 4);
      }
    });
  }

  // 7. Solar Midnight Meridian
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  path({ type: "LineString", coordinates: [[sun.midnightLon, 89.9], [sun.midnightLon, -89.9]] });
  ctx.stroke();

  const midLabelXY = projection([sun.midnightLon, -62]);
  if (midLabelXY) {
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('🌙 MIDNIGHT', midLabelXY[0] + 6, midLabelXY[1]);
  }

  const santaRouteProgress = getSantaRouteProgress(now);
  if (santaRouteProgress) {
    const routeGeometry = getSantaRouteGeometry(santaRouteProgress.elapsedHours);
    if (routeGeometry.coordinates.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#fb923c';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      const routeProjection = d3.geoEquirectangular()
        .scale(baseScale)
        .rotate(new Array(-centerLon, 0))
        .center(new Array(0, centerLat))
        .translate(new Array(w / 2, h / 2))
        .precision(3);
      d3.geoPath(routeProjection, ctx)({ type: 'LineString', coordinates: routeGeometry.coordinates });
      ctx.stroke();
      ctx.restore();
    }

    const santaXY = projection(routeGeometry.position);
    if (santaXY) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.96)';
      ctx.beginPath();
      ctx.arc(santaXY[0], santaXY[1], 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '23px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🎅', santaXY[0], santaXY[1]);
      ctx.restore();
    }
  }

  const santaRouteVisible = Boolean(santaRouteProgress);
  if (santaRouteVisible !== santaRouteWasVisible) {
    const santaRouteLegend = document.getElementById('santa-route-legend');
    if (santaRouteLegend) santaRouteLegend.hidden = !santaRouteVisible;
    santaRouteWasVisible = santaRouteVisible;
  }

  // 8. Cities & Westward Midnight Crossing Detection
  let closestCity = null;
  let minHoursToMidnight = 25;
  const cityLabelCandidates = [];
  const regularCityScale = w <= 760 ? 0.65 : w <= 1200 ? 0.82 : 1;
  CITIES.forEach(city => {
    const xy = projection([city.lon, city.lat]);
    const degWest = (sun.midnightLon - city.lon + 360) % 360;
    const hoursAway = degWest / 15;

    if (hoursAway < minHoursToMidnight) {
      minHoursToMidnight = hoursAway;
      closestCity = city;
    }

    if (!xy) return;

    const isCrossing = degWest <= 1.5 || degWest >= 358.5;
    const populationCityScale = city.kind === 'population coverage' ? 0.5 : 1;
    ctx.fillStyle = isCrossing ? '#38bdf8' : '#cbd5e1';
    ctx.beginPath();
    ctx.arc(xy[0], xy[1], isCrossing ? 5 : 2.8 * regularCityScale * populationCityScale, 0, Math.PI * 2);
    ctx.fill();

    const isVisible = xy[0] >= 0 && xy[0] <= w && xy[1] >= 0 && xy[1] <= h;
    if (isCrossing || (zoomLevel >= 4 && isVisible)) {
      cityLabelCandidates.push({
        city,
        xy,
        isCrossing,
        midnightDistance: Math.min(degWest, 360 - degWest)
      });
    }
  });

  cityLabelCandidates.sort((a, b) => {
    if (a.isCrossing !== b.isCrossing) return a.isCrossing ? -1 : 1;
    return a.isCrossing ? a.midnightDistance - b.midnightDistance : 0;
  });

  const visibleCityLabels = [];
  cityLabelCandidates.forEach(({ city, xy, isCrossing }) => {
    const fontSize = isCrossing ? 12 : 10 * regularCityScale;
    const label = isCrossing ? `★ ${city.name} (MIDNIGHT!)` : city.name;
    ctx.font = isCrossing ? 'bold 12px sans-serif' : `${fontSize}px sans-serif`;
    const width = ctx.measureText(label).width;
    const bounds = {
      left: xy[0] + 3,
      right: xy[0] + 9 + width,
      top: xy[1] + 3 - fontSize - 2,
      bottom: xy[1] + 3 + fontSize * 0.25 + 2
    };
    const overlaps = visibleCityLabels.some(other =>
      bounds.left < other.right && bounds.right > other.left &&
      bounds.top < other.bottom && bounds.bottom > other.top
    );
    if (overlaps) return;

    visibleCityLabels.push(bounds);
    ctx.fillStyle = isCrossing ? '#38bdf8' : '#cbd5e1';
    ctx.fillText(label, xy[0] + 6, xy[1] + 3);
  });

  if (closestCity) {
    const totalMins = Math.round(minHoursToMidnight * 60);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const timeStr = hrs > 0 ? `${hrs}h ${mins}m` : `${mins} min`;
    document.getElementById('next-city-info').innerHTML =
      `<span style="color:#f8fafc; font-weight:600;">${closestCity.name}</span> in ~${timeStr}`;
  }

  // 9. Update Selected Time Zone Countdown & Special Days
  const selTZ = TIME_ZONES[selectedTZIndex];
  const tzLocalMs = now + selTZ.offset * 3600 * 1000;
  const tzDate = new Date(tzLocalMs);
  const nextMidnightMs = Date.UTC(
    tzDate.getUTCFullYear(),
    tzDate.getUTCMonth(),
    tzDate.getUTCDate() + 1,
    0, 0, 0
  );
  const remSec = Math.max(0, Math.floor((nextMidnightMs - tzLocalMs) / 1000));
  const hh = String(Math.floor(remSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
  const ss = String(remSec % 60).padStart(2, '0');
  const specialToday = Astronomy.getSpecialDay(tzDate);
  const specialTomorrow = Astronomy.getSpecialDay(new Date(nextMidnightMs));

  let badgeHTML = '';
  if (specialToday) {
    badgeHTML = `<span class="holiday-badge">Today: ${specialToday}</span>`;
  } else if (specialTomorrow) {
    badgeHTML = `<span class="holiday-badge" style="background:#0369a1;">Next: ${specialTomorrow}</span>`;
  }

  document.getElementById('tz-label').innerHTML =
    `${formatUTCOffset(selTZ.offset)} (${tzDate.toUTCString().slice(0, 11)}) ${badgeHTML}`;
  document.getElementById('tz-timer').innerText = `Next Day in: ${hh}:${mm}:${ss}`;

  requestAnimationFrame(draw);
}
init();