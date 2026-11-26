/*
 * The (K)NEED map look. One place for where map data comes from and how it is drawn.
 *
 * DATA: OpenFreeMap's public vector tiles (OpenStreetMap data, OpenMapTiles schema).
 * Free, commercial use allowed, no account, no key, no view limits. It has no uptime
 * guarantee and says it can stop at any time, so the source is ONE constant below.
 * To move to self-hosted tiles later (e.g. Protomaps on Cloudflare R2), change
 * TILE_SOURCE_URL and GLYPHS_URL; if the new tiles use a different schema, the layer
 * list needs re-pointing too. Decision recorded in the project doc
 * claude/maps-assessment-2026-11-20.md.
 *
 * LOOK: brand ink and warm greys set directly in the style (brand book colours).
 * No CSS filter over the map, which is how the old raster tiles were tinted.
 * Amber is kept for the pins only, so nothing on the map competes with them.
 */

export const TILE_SOURCE_URL = 'https://tiles.openfreemap.org/planet';
export const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const C = {
  land:      '#171411',
  green:     '#1a1a13',
  water:     '#0c0b0a',
  building:  '#211c18',
  roadMinor: '#2f2925',
  roadMid:   '#3a332d',
  roadMajor: '#473e35',
  motorway:  '#554a3f',
  rail:      '#332d28',
  labelRoad: '#8a8178',
  labelArea: '#9a9086',
  labelCity: '#c4baae',
  labelWater:'#4b4640',
  halo:      '#12100d',
};

const roadWidth = (min, max) => ['interpolate', ['exponential', 1.6], ['zoom'], 10, min, 17, max];
const isClass = (...classes) => ['match', ['get', 'class'], classes, true, false];
const name = ['coalesce', ['get', 'name:en'], ['get', 'name']];

export function kneedMapStyle() {
  return {
    version: 8,
    name: 'kneed-ink',
    glyphs: GLYPHS_URL,
    sources: { osm: { type: 'vector', url: TILE_SOURCE_URL } },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': C.land } },
      { id: 'green', type: 'fill', source: 'osm', 'source-layer': 'landcover',
        filter: isClass('wood', 'grass'), paint: { 'fill-color': C.green } },
      { id: 'park', type: 'fill', source: 'osm', 'source-layer': 'park', paint: { 'fill-color': C.green } },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', paint: { 'fill-color': C.water } },
      { id: 'waterway', type: 'line', source: 'osm', 'source-layer': 'waterway', minzoom: 11,
        paint: { 'line-color': C.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 3] } },
      { id: 'building', type: 'fill', source: 'osm', 'source-layer': 'building', minzoom: 14,
        paint: { 'fill-color': C.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, 1] } },

      { id: 'rail', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 11,
        filter: isClass('rail', 'transit'),
        paint: { 'line-color': C.rail, 'line-width': 1, 'line-dasharray': [3, 3] } },
      { id: 'road-path', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 15,
        filter: isClass('path', 'track'),
        paint: { 'line-color': C.roadMinor, 'line-width': 1, 'line-dasharray': [2, 2] } },
      { id: 'road-minor', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 12.5,
        filter: isClass('minor', 'service'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadMinor, 'line-width': roadWidth(0.3, 7) } },
      { id: 'road-mid', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 10,
        filter: isClass('secondary', 'tertiary'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadMid, 'line-width': roadWidth(0.5, 10) } },
      { id: 'road-major', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 7,
        filter: isClass('primary', 'trunk'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadMajor, 'line-width': roadWidth(0.8, 13) } },
      { id: 'road-motorway', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 5,
        filter: isClass('motorway'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.motorway, 'line-width': roadWidth(1, 15) } },

      { id: 'label-water', type: 'symbol', source: 'osm', 'source-layer': 'water_name', minzoom: 9,
        layout: { 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 11, 'text-letter-spacing': 0.08 },
        paint: { 'text-color': C.labelWater, 'text-halo-color': C.water, 'text-halo-width': 1 } },
      { id: 'label-road', type: 'symbol', source: 'osm', 'source-layer': 'transportation_name', minzoom: 14,
        layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'symbol-placement': 'line',
          'text-size': ['interpolate', ['linear'], ['zoom'], 14, 9.5, 17, 12], 'text-letter-spacing': 0.04 },
        paint: { 'text-color': C.labelRoad, 'text-halo-color': C.halo, 'text-halo-width': 1.4 } },
      { id: 'label-suburb', type: 'symbol', source: 'osm', 'source-layer': 'place', minzoom: 10.5,
        filter: isClass('suburb', 'neighbourhood', 'quarter', 'village', 'hamlet'),
        layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-transform': 'uppercase',
          'text-size': ['interpolate', ['linear'], ['zoom'], 11, 9.5, 15, 12], 'text-letter-spacing': 0.14, 'text-max-width': 7 },
        paint: { 'text-color': C.labelArea, 'text-halo-color': C.halo, 'text-halo-width': 1.4 } },
      { id: 'label-city', type: 'symbol', source: 'osm', 'source-layer': 'place', maxzoom: 13,
        filter: isClass('city', 'town'),
        layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase',
          'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 12, 15], 'text-letter-spacing': 0.16, 'text-max-width': 8 },
        paint: { 'text-color': C.labelCity, 'text-halo-color': C.halo, 'text-halo-width': 1.6 } },
    ],
  };
}
