/*
 * ALL MAP CODE LIVES HERE. Do not add map setup anywhere else.
 *
 * Two map surfaces, each with its own init/destroy pair:
 *
 *   initMainMap / destroyMainMap      ->  /map  (Find Good Bread)
 *   initBakeryMap / destroyBakeryMap  ->  /bakeries/[slug]
 *
 * Library: MapLibre GL (npm, pinned in package.json), fetched on demand with a
 * dynamic import so no map code downloads until a map is about to be shown.
 * Map data and colours: src/scripts/mapStyle.js (OpenFreeMap vector tiles drawn in
 * brand colours). Rebuilt 2026-11-26; before that it was Leaflet from cdnjs with
 * Stadia raster tiles tinted by a CSS filter.
 *
 * Data is passed via data-* attributes (bakery page) or a
 * <script type="application/json"> tag (/map), never via define:vars.
 *
 * MapLibre uses [lng, lat] order. The data on the page is lat/lng. Convert at the
 * edge (the ll() helper) and nowhere else.
 */

var ML = null;              // the MapLibre module, set once loaded
var _styleFn = null;
var _libPromise = null;

function loadMapLibrary(cb) {
  if (ML) { cb(); return; }
  if (!_libPromise) {
    _libPromise = Promise.all([
      import('maplibre-gl'),
      import('./mapStyle.js'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ]).then(function (mods) {
      ML = mods[0].default || mods[0];
      _styleFn = mods[1].kneedMapStyle;
    });
  }
  _libPromise.then(
    function () { cb(); },
    function (e) {
      _libPromise = null; // let the next attempt retry
      console.error('[kneed] map library failed to load:', e);
    }
  );
}

function ll(lat, lng) { return [lng, lat]; }

function _escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Link for "Open in map". Uses Google's documented Maps URLs format.
// Name plus street address lands on that branch's own listing (hours, reviews,
// directions). Name plus coordinates, the old form, returned a list of every
// branch of a multi-location bakery. Coordinates alone are the last resort: they
// drop a bare pin with no business attached.
function googleMapsUrl(name, addr, lat, lng) {
  var base = 'https://www.google.com/maps/search/?api=1&query=';
  if (name && addr) return base + encodeURIComponent(name + ', ' + addr);
  if (addr) return base + encodeURIComponent(addr);
  if (name && lat && lng) return 'https://www.google.com/maps/search/' + encodeURIComponent(name) + '/@' + lat + ',' + lng + ',17z';
  if (lat && lng) return base + lat + ',' + lng;
  return base + encodeURIComponent(name || '');
}

// Shared map options. Rotation and tilt are off: a street map of bakeries has no
// use for them and they are easy to trigger by accident on a phone.
function baseOptions(container, extra) {
  var opts = {
    container: container,
    style: _styleFn(),
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    maxZoom: 18,
    minZoom: 4,
  };
  for (var k in extra) opts[k] = extra[k];
  return opts;
}

function addControls(map) {
  map.addControl(new ML.NavigationControl({ showCompass: false }), 'top-left');
  map.addControl(new ML.AttributionControl({ compact: true }), 'bottom-right');
  if (map.touchZoomRotate && map.touchZoomRotate.disableRotation) map.touchZoomRotate.disableRotation();
  if (map.keyboard && map.keyboard.disableRotation) map.keyboard.disableRotation();
}

// A pin is a wrapper (positioned by MapLibre, never styled by us) holding the dot
// we do style. Scaling the wrapper itself would fight MapLibre's own transform.
function makePin(size, primary) {
  var wrap = document.createElement('div');
  wrap.className = 'kneed-pin';
  wrap.style.cursor = 'pointer';
  var dot = document.createElement('div');
  wrap.appendChild(dot);
  stylePin(wrap, size, primary);
  return wrap;
}

function stylePin(wrap, size, primary) {
  var dot = wrap.firstElementChild;
  dot.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;'
    + 'background:' + (primary ? '#f2ede6' : '#c8833a') + ';'
    + 'border:2px solid ' + (primary ? '#c8833a' : 'rgba(242,237,230,0.9)') + ';'
    + 'box-shadow:' + (primary ? '0 0 0 3px rgba(200,131,58,0.25), 0 2px 12px rgba(0,0,0,0.5)' : '0 2px 8px rgba(0,0,0,0.5)') + ';'
    + 'transition:transform 0.3s ease, width 0.2s, height 0.2s, background 0.2s, box-shadow 0.2s;';
}

// No WebGL, or the map could not be created: say so, and leave a way to the place.
function showMapUnavailable(container, href) {
  container.innerHTML = '';
  container.classList.add('kneed-map-unavailable');
  var a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
  a.textContent = 'Open in Maps';
  container.appendChild(a);
}


// ---------------------------------------------------------------------------
// MAIN MAP  (/map)
// ---------------------------------------------------------------------------
//
//   BAKERIES: one entry per bakery. Drives the sidebar and the popup card.
//   PINS:     one entry per map marker, each with a bakeryIdx into BAKERIES.
//             _mainMarkers[] is indexed the same way as PINS.

var _map          = null;
var _popup        = null;
var _mainMarkers  = [];
var _activeLL     = null;   // [lng, lat] the popup card is attached to
var _bakeries     = null;
var _pins         = null;
var _mainGen      = 0;

function fillPopup(bakery, addr, lat, lng) {
  document.getElementById('map-popup-img').src = bakery.thumbnail;
  document.getElementById('map-popup-img').alt = bakery.name;
  document.getElementById('map-popup-cat').textContent  = bakery.category;
  document.getElementById('map-popup-name').textContent = bakery.name;

  var addrEl   = document.getElementById('map-popup-addr');
  addrEl.innerHTML = '';
  var addrLink = document.createElement('a');
  addrLink.href        = googleMapsUrl(bakery.name, addr, lat, lng);
  addrLink.target      = '_blank';
  addrLink.rel         = 'noopener noreferrer';
  addrLink.textContent = addr;
  addrLink.className   = 'map-popup-addr-link';
  addrEl.appendChild(addrLink);

  var hoursRow = document.getElementById('map-popup-hours-row');
  var hoursEl  = document.getElementById('map-popup-hours');
  if (bakery.hours) {
    hoursEl.textContent    = bakery.hours;
    hoursRow.style.display = '';
  } else {
    hoursRow.style.display = 'none';
  }

  var actions = document.getElementById('map-popup-actions');
  actions.innerHTML = '';

  var watchBtn = document.createElement('a');
  watchBtn.className   = 'map-popup-btn map-popup-btn-primary';
  watchBtn.textContent = 'Watch Story';
  if (bakery.slug) {
    watchBtn.href = '/bakeries/' + bakery.slug;
  } else {
    watchBtn.style.opacity       = '0.4';
    watchBtn.style.pointerEvents = 'none';
  }
  actions.appendChild(watchBtn);

  var webBtn = document.createElement('a');
  webBtn.className   = 'map-popup-btn map-popup-btn-ghost';
  webBtn.textContent = 'Website';
  if (bakery.website) {
    webBtn.href   = bakery.website.startsWith('http') ? bakery.website : 'https://' + bakery.website;
    webBtn.target = '_blank';
    webBtn.rel    = 'noopener noreferrer';
  } else {
    webBtn.style.opacity       = '0.4';
    webBtn.style.pointerEvents = 'none';
  }
  actions.appendChild(webBtn);
}

function positionPopup(lngLat) {
  var pt    = _map.project(lngLat);
  var mapEl = document.getElementById('kneed-map');
  var mapW  = mapEl.offsetWidth;
  var mapH  = mapEl.offsetHeight;
  var popW  = _popup.offsetWidth  || 300;
  var popH  = _popup.offsetHeight || 280;
  var gap   = 14;
  var half  = 7;

  var left, origin;
  if (pt.x + half + gap + popW < mapW - 8) {
    left = pt.x + half + gap; origin = 'left center';
  } else {
    left = pt.x - half - gap - popW; origin = 'right center';
  }
  left = Math.max(8, Math.min(left, mapW - popW - 8));

  var top = Math.round(pt.y - popH / 2);
  top = Math.max(8, Math.min(top, mapH - popH - 8));

  _popup.style.left            = left + 'px';
  _popup.style.top             = top  + 'px';
  _popup.style.transformOrigin = origin;
}

function hideMainPopup() {
  if (_popup) _popup.classList.remove('visible');
  _activeLL = null;
}

function selectBakery(bakeryIdx, pin) {
  _mainMarkers.forEach(function(m, pinIdx) {
    var isSelected = _pins[pinIdx].bakeryIdx === bakeryIdx;
    stylePin(m.getElement(), isSelected ? 16 : 12, isSelected);
    m.setOpacity(isSelected ? '1' : '0.5');
  });
  document.querySelectorAll('.map-bakery-item').forEach(function(el, i) {
    el.classList.toggle('active', i === bakeryIdx);
  });
  var activeItem = document.querySelector('.map-bakery-item[data-index="' + bakeryIdx + '"]');
  if (activeItem) activeItem.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  fillPopup(_bakeries[bakeryIdx], pin.addr, pin.lat, pin.lng);
  _activeLL = ll(pin.lat, pin.lng);
  positionPopup(_activeLL);
  _popup.classList.add('visible');
}

function clearMainSelection() {
  _mainMarkers.forEach(function(m) {
    stylePin(m.getElement(), 12, false);
    m.setOpacity('1');
  });
  document.querySelectorAll('.map-bakery-item').forEach(function(el) {
    el.classList.remove('active');
  });
}

function _doInitMainMap(gen) {
  if (gen !== _mainGen || _map) return;
  var container = document.getElementById('kneed-map');
  if (!container) return;
  // MapLibre measures its box when it is created; wait until the box has a size.
  if (container.offsetHeight === 0 || container.offsetWidth === 0) {
    setTimeout(function() { _doInitMainMap(gen); }, 150);
    return;
  }

  _popup = document.getElementById('map-popup');
  if (!_popup) return;

  try {
    _map = new ML.Map(baseOptions(container, {
      center: ll(-37.814, 144.970),
      zoom: 11,
      scrollZoom: false, // the page scrolls; the map zooms with the buttons, pinch or double-click
    }));
  } catch (e) {
    console.error('[kneed] main map could not start:', e);
    showMapUnavailable(container, 'https://www.google.com/maps/search/bakery/@-37.814,144.970,12z');
    return;
  }
  addControls(_map);

  _pins.forEach(function(pin) {
    var el = makePin(12, false);
    var marker = new ML.Marker({ element: el, anchor: 'center' }).setLngLat(ll(pin.lat, pin.lng)).addTo(_map);
    _mainMarkers.push(marker);
    el.addEventListener('click', function(e) {
      e.stopPropagation(); // don't let the map's own click handler close the card
      selectBakery(pin.bakeryIdx, pin);
    });
  });

  document.querySelectorAll('.map-bakery-item').forEach(function(item) {
    item.onclick = function() {
      if (!_map) return;
      var bakeryIdx  = parseInt(item.dataset.index, 10);
      var bakeryPins = _pins.filter(function(p) { return p.bakeryIdx === bakeryIdx; });
      if (!bakeryPins.length) return;
      var primaryPin = bakeryPins[0];
      selectBakery(bakeryIdx, primaryPin);
      if (bakeryPins.length > 1) {
        var bounds = new ML.LngLatBounds();
        bakeryPins.forEach(function(p) { bounds.extend(ll(p.lat, p.lng)); });
        _map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 500 });
      } else {
        _map.easeTo({ center: ll(primaryPin.lat, primaryPin.lng), zoom: Math.max(_map.getZoom(), 14), duration: 500 });
      }
    };
  });

  var closeBtn = document.getElementById('map-popup-close');
  if (closeBtn) closeBtn.onclick = function() { hideMainPopup(); clearMainSelection(); };

  _map.on('click', function() { hideMainPopup(); clearMainSelection(); });
  _map.on('move', function() {
    if (_activeLL && _popup && _popup.classList.contains('visible')) positionPopup(_activeLL);
  });

  // Start framed on every pin, so the first view shows all the bakeries.
  if (_pins.length > 1) {
    var all = new ML.LngLatBounds();
    _pins.forEach(function(p) { all.extend(ll(p.lat, p.lng)); });
    _map.fitBounds(all, { padding: 60, maxZoom: 13, animate: false });
  }
}

export function initMainMap() {
  _mainGen++;
  var gen = _mainGen;
  try {
    var container = document.getElementById('kneed-map');
    if (!container) return;

    var dataEl = document.getElementById('kneed-map-data');
    if (!dataEl) return;
    var data = JSON.parse(dataEl.textContent);
    _bakeries = data.BAKERIES;
    _pins     = (data.PINS || []).filter(function(p) { return isFinite(p.lat) && isFinite(p.lng) && p.lat && p.lng; });
    loadMapLibrary(function() { _doInitMainMap(gen); });
  } catch (e) {
    console.error('[kneed] initMainMap error:', e);
  }
}

export function destroyMainMap() {
  _mainGen++;
  if (_map) { try { _map.remove(); } catch (e) {} _map = null; }
  _popup       = null;
  _mainMarkers = [];
  _activeLL    = null;
  _bakeries    = null;
  _pins        = null;
}


// ---------------------------------------------------------------------------
// BAKERY MAP  (/bakeries/[slug])
// ---------------------------------------------------------------------------
//
// Small map on the bakery page. Reads lat/lng/locations from data-* attributes
// on #bakery-map. One location or several.
//
// It is built only when BOTH are true:
//   - the box is within 400px of the screen (most visitors never scroll this far,
//     so nothing is downloaded for them), and
//   - the box has a real size (a map created in a box with no size draws in the
//     wrong place; that was the old source of misplaced tiles and pins).

var _bakeryMap     = null;
var _bakeryMarkers = [];
var _bakeryInitGen = 0;
var _bakeryIO      = null;   // waits for the box to come near the screen
var _bakerySizeRO  = null;   // waits for the box to have a size
var _pendingFocus  = null;   // location index clicked before the map was built
var _bakeryPager   = null;   // previous / next control, bakeries with several locations
var _bakeryCurrent = -1;     // which location is in view; -1 = the overview of all

var PIN_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
var CLOCK_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

function _bakeryPopupHtml(name, thumbnail, suburb, addr, hours, lat, lng) {
  var mapsUrl = googleMapsUrl(name, addr, lat, lng);
  return '<div class="kneed-popup">'
    + (thumbnail ? '<img class="kneed-popup-img" src="' + _escHtml(thumbnail) + '" alt="' + _escHtml(name) + '" loading="lazy">' : '')
    + '<div class="kneed-popup-body">'
    + '<div class="kneed-popup-eyebrow">' + _escHtml(name) + '</div>'
    + (suburb ? '<div class="kneed-popup-suburb">' + _escHtml(suburb) + '</div>' : '')
    + (addr   ? '<div class="kneed-popup-detail">' + PIN_SVG + '<span>' + _escHtml(addr)  + '</span></div>' : '')
    + (hours  ? '<div class="kneed-popup-detail">' + CLOCK_SVG + '<span>' + _escHtml(hours) + '</span></div>' : '')
    + '<div class="kneed-popup-actions"><a class="kneed-popup-maps-btn" href="' + _escHtml(mapsUrl) + '" target="_blank" rel="noopener">' + PIN_SVG + 'OPEN IN MAP</a></div>'
    + '</div>'
    + '</div>';
}

// Hovering an address beside the map nudges its pin. Size only, so it never
// undoes the look of the active pin (setActivePin owns colour and opacity).
function highlightLocation(locIdx) {
  _bakeryMarkers.forEach(function(m, i) {
    var dot = m.getElement().firstElementChild;
    if (dot) dot.style.transform = i === locIdx ? 'scale(1.4)' : '';
  });
}

function clearBakeryHighlight() {
  _bakeryMarkers.forEach(function(m) {
    var dot = m.getElement().firstElementChild;
    if (dot) dot.style.transform = '';
  });
}

function wireAddressHovers() {
  document.querySelectorAll('[data-location-index]').forEach(function(el) {
    var locIdx      = parseInt(el.dataset.locationIndex, 10);
    el.onmouseenter = function() { highlightLocation(locIdx); };
    el.onmouseleave = function() { clearBakeryHighlight(); };
  });
}

// The pin for the location in view turns cream and larger; the rest stay amber.
// idx -1 = no location chosen (the overview), so every pin looks the same.
function setActivePin(idx) {
  _bakeryMarkers.forEach(function(m, i) {
    var el = m.getElement();
    stylePin(el, i === idx ? 16 : 12, i === idx);
    m.setOpacity((idx < 0 || i === idx) ? '1' : '0.6'); // MapLibre owns the pin's opacity; set it through the marker
    el.style.zIndex = i === idx ? '2' : '1';
  });
}

// Keep the whole card inside the map. The card always opens above its pin; if it
// would be cut off by an edge, the map slides just far enough to show it all. On a
// map too short for the full card (phones), the photo is dropped so it still fits.
function fitPopupInMap(popup, mapEl) {
  if (!_bakeryMap) return;
  var el = popup.getElement();
  if (!el) return;
  var pad = 12;
  var c = mapEl.getBoundingClientRect();
  if (el.getBoundingClientRect().height > c.height - pad * 2) popup.addClassName('kneed-ml-popup--compact');
  var r = el.getBoundingClientRect();
  var dx = 0, dy = 0;
  if (r.left < c.left + pad) dx = r.left - (c.left + pad);
  else if (r.right > c.right - pad) dx = r.right - (c.right - pad);
  if (r.top < c.top + pad) dy = r.top - (c.top + pad);
  else if (r.bottom > c.bottom - pad) dy = r.bottom - (c.bottom - pad);
  if (dx || dy) _bakeryMap.panBy([dx, dy], { duration: 300 });
}

function _addBakeryMarker(mapEl, lat, lng, html) {
  var idx = _bakeryMarkers.length;
  // focusAfterOpen off: otherwise the button inside the card gets a focus ring as
  // if it had been clicked.
  var popup = new ML.Popup({ offset: 16, anchor: 'bottom', closeButton: true, maxWidth: '260px', className: 'kneed-ml-popup', focusAfterOpen: false }).setHTML(html);
  popup.on('open', function() {
    // A pin was opened (by click, the address list or the pager): make it the
    // active one everywhere, then make sure its card is fully visible.
    _bakeryCurrent = idx;
    _updatePager();
    setActivePin(idx);
    var myGen = _bakeryInitGen;
    var fit = function() { if (myGen === _bakeryInitGen && popup.isOpen()) fitPopupInMap(popup, mapEl); };
    if (_bakeryMap && _bakeryMap.isMoving()) _bakeryMap.once('moveend', fit); else requestAnimationFrame(fit);
  });
  var marker = new ML.Marker({ element: makePin(12, false), anchor: 'center' })
    .setLngLat(ll(lat, lng)).setPopup(popup).addTo(_bakeryMap);
  _bakeryMarkers.push(marker);
}

// Bakeries with more than one location get a small control on the map to step
// through them: "2 of 3 · Yarraville", with previous and next. It calls the same
// focus function as the address list beside the map, so the two stay in step.
function _addLocationPager(mapEl, locs) {
  var bar = document.createElement('div');
  bar.className = 'kneed-map-pager';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Bakery locations');
  var chevron = function(d) {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  };
  var prev = document.createElement('button');
  prev.type = 'button'; prev.className = 'kneed-map-pager-btn'; prev.setAttribute('aria-label', 'Previous location');
  prev.innerHTML = chevron('m15 18-6-6 6-6');
  var label = document.createElement('span');
  label.className = 'kneed-map-pager-label';
  label.setAttribute('aria-live', 'polite');
  var next = document.createElement('button');
  next.type = 'button'; next.className = 'kneed-map-pager-btn'; next.setAttribute('aria-label', 'Next location');
  next.innerHTML = chevron('m9 18 6-6-6-6');
  bar.appendChild(prev); bar.appendChild(label); bar.appendChild(next);

  var n = locs.length;
  prev.onclick = function() { window.__bakeryMapFocus(_bakeryCurrent <= 0 ? n - 1 : _bakeryCurrent - 1); };
  next.onclick = function() { window.__bakeryMapFocus(_bakeryCurrent < 0 || _bakeryCurrent >= n - 1 ? 0 : _bakeryCurrent + 1); };
  // Presses on the control must not also drag, zoom or click the map underneath.
  ['mousedown', 'dblclick', 'touchstart', 'pointerdown', 'click', 'wheel'].forEach(function(evt) {
    bar.addEventListener(evt, function(e) { e.stopPropagation(); });
  });

  mapEl.appendChild(bar);
  _bakeryPager = { el: bar, label: label, locs: locs };
  _updatePager();
}

function _updatePager() {
  if (!_bakeryPager) return;
  var locs = _bakeryPager.locs, i = _bakeryCurrent;
  if (i < 0 || !locs[i]) { _bakeryPager.label.textContent = locs.length + ' locations'; return; }
  var name = locs[i].label || locs[i].addr || '';
  _bakeryPager.label.textContent = (i + 1) + ' of ' + locs.length + (name ? ' \u00b7 ' + name : '');
}

function _doBuildBakeryMap(mapEl, lat, lng, multiLocations, genToken, thumbnail) {
  if (genToken !== _bakeryInitGen || _bakeryMap) return;

  var bakeryName = mapEl.dataset.name || '';
  var many = multiLocations && multiLocations.length > 1;
  if (!many && (!lat || !lng)) return;

  // cooperativeGestures: on a phone one finger scrolls the PAGE and two fingers move
  // the map; on a computer the wheel scrolls the page and Ctrl/Cmd + wheel zooms.
  // Without it the map swallows the scroll as the visitor passes over it.
  var first = many ? multiLocations[0] : { lat: lat, lng: lng };
  try {
    _bakeryMap = new ML.Map(baseOptions(mapEl, {
      center: ll(first.lat, first.lng),
      zoom: 15,
      cooperativeGestures: true,
    }));
  } catch (e) {
    console.error('[kneed] bakery map could not start:', e);
    showMapUnavailable(mapEl, googleMapsUrl(bakeryName, mapEl.dataset.addr || '', first.lat, first.lng));
    return;
  }
  addControls(_bakeryMap);

  if (many) {
    var bounds = new ML.LngLatBounds();
    multiLocations.forEach(function(loc) {
      bounds.extend(ll(loc.lat, loc.lng));
      _addBakeryMarker(mapEl, loc.lat, loc.lng,
        _bakeryPopupHtml(bakeryName, thumbnail, loc.label || '', loc.addr || '', loc.hours || '', loc.lat, loc.lng));
    });
    _bakeryMap.fitBounds(bounds, { padding: 48, maxZoom: 15, animate: false });
    _addLocationPager(mapEl, multiLocations);
  } else {
    _addBakeryMarker(mapEl, lat, lng,
      _bakeryPopupHtml(bakeryName, thumbnail, mapEl.dataset.suburb || '', mapEl.dataset.addr || '', mapEl.dataset.hours || '', lat, lng));
  }

  // Clicking an address elsewhere on the page flies to that pin and opens its card.
  // The view is centred above the pin (offset, in pixels) so the card, which opens
  // upwards, has room.
  window.__bakeryMapFocus = function(idx) {
    if (!_bakeryMap || !_bakeryMarkers[idx]) return;
    var marker = _bakeryMarkers[idx];
    var myGen = _bakeryInitGen;
    _bakeryCurrent = idx;
    _updatePager();
    setActivePin(idx);
    _bakeryMarkers.forEach(function(m) { var p = m.getPopup(); if (p && p.isOpen()) p.remove(); });
    _bakeryMap.flyTo({ center: marker.getLngLat(), zoom: 15, duration: 600, offset: [0, mapEl.offsetHeight * 0.2] });
    _bakeryMap.once('moveend', function() {
      if (myGen !== _bakeryInitGen || !_bakeryMap) return;
      var p = marker.getPopup();
      if (p && !p.isOpen()) marker.togglePopup();
    });
  };

  wireAddressHovers();

  // An address was clicked before the map existed: honour it now.
  if (_pendingFocus !== null) {
    var pending = _pendingFocus;
    _pendingFocus = null;
    window.__bakeryMapFocus(pending);
  }
}

function _stopBakeryWaiting() {
  if (_bakeryIO)     { try { _bakeryIO.disconnect(); }     catch (e) {} _bakeryIO = null; }
  if (_bakerySizeRO) { try { _bakerySizeRO.disconnect(); } catch (e) {} _bakerySizeRO = null; }
}

export function initBakeryMap() {
  _bakeryInitGen++;
  var myGen = _bakeryInitGen;
  try {
    var mapEl = document.getElementById('bakery-map');
    if (!mapEl) return;
    var lat  = parseFloat(mapEl.dataset.lat || '0');
    var lng  = parseFloat(mapEl.dataset.lng || '0');
    var thumbnail = mapEl.dataset.thumbnail || '';
    var multiLocations = null;
    try {
      var raw = mapEl.dataset.locations || '';
      if (raw) multiLocations = JSON.parse(raw);
    } catch (e) {}
    if (multiLocations) {
      multiLocations = multiLocations.filter(function(l) { return l && isFinite(l.lat) && isFinite(l.lng) && l.lat && l.lng; });
    }

    var started = false;
    function start() {
      if (started || myGen !== _bakeryInitGen) return;
      started = true;
      _stopBakeryWaiting();
      loadMapLibrary(function() {
        if (myGen !== _bakeryInitGen) return;
        _doBuildBakeryMap(mapEl, lat, lng, multiLocations, myGen, thumbnail);
      });
    }

    function startWhenSized() {
      if (started || myGen !== _bakeryInitGen) return;
      if (mapEl.offsetWidth > 0 && mapEl.offsetHeight > 0) { start(); return; }
      if (typeof ResizeObserver === 'undefined') { setTimeout(startWhenSized, 150); return; }
      if (_bakerySizeRO) return;
      _bakerySizeRO = new ResizeObserver(function() {
        if (mapEl.offsetWidth > 0 && mapEl.offsetHeight > 0) start();
      });
      _bakerySizeRO.observe(mapEl);
    }

    // Until the map exists, clicking an address (which scrolls to the map) records
    // which location was asked for and starts the map straight away.
    window.__bakeryMapFocus = function(idx) {
      _pendingFocus = idx;
      startWhenSized();
    };

    if (typeof IntersectionObserver === 'undefined') { startWhenSized(); return; }
    _bakeryIO = new IntersectionObserver(function(entries) {
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].isIntersecting) { startWhenSized(); break; }
      }
    }, { rootMargin: '400px 0px' });
    _bakeryIO.observe(mapEl);
  } catch (e) {
    console.error('[kneed] initBakeryMap error:', e);
  }
}

export function destroyBakeryMap() {
  _bakeryInitGen++;
  window.__bakeryMapFocus = null;
  _pendingFocus = null;
  _stopBakeryWaiting();
  if (_bakeryPager) { try { _bakeryPager.el.remove(); } catch (e) {} _bakeryPager = null; }
  _bakeryCurrent = -1;
  if (_bakeryMap) { try { _bakeryMap.remove(); } catch (e) {} _bakeryMap = null; }
  _bakeryMarkers = [];
}
