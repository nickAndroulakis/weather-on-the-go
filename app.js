(() => {
  "use strict";

  const STORAGE_KEY = "weather-on-the-go-itinerary-v2";
  const FORECAST_STORE_KEY = "weather-on-the-go-forecasts-v1";
  const THEME_KEY = "weather-on-the-go-theme";
  const UNITS_KEY = "weather-on-the-go-units";
  const MAX_FORECAST_DAYS = 16; // Open-Meteo supports forecast_days 0-16 (today + 15)
  // A stop with no time means "I'm here from the start of the day".
  const DEFAULT_WAYPOINT_MINUTES = 0;
  const STALE_AFTER_MS = 60 * 60 * 1000; // refetch forecasts older than an hour
  const RAIN_LIKELY_PCT = 50;

  // [description, Font Awesome solid icon (no "fa-" prefix), colour tone]
  const WEATHER_CODES = {
    0: ["Clear sky", "sun", "sun"],
    1: ["Mainly clear", "cloud-sun", "sun"],
    2: ["Partly cloudy", "cloud-sun", "cloud"],
    3: ["Overcast", "cloud", "cloud"],
    45: ["Fog", "smog", "fog"],
    48: ["Rime fog", "smog", "fog"],
    51: ["Light drizzle", "cloud-sun-rain", "rain"],
    53: ["Moderate drizzle", "cloud-sun-rain", "rain"],
    55: ["Dense drizzle", "cloud-sun-rain", "rain"],
    56: ["Light freezing drizzle", "cloud-rain", "snow"],
    57: ["Dense freezing drizzle", "cloud-rain", "snow"],
    61: ["Slight rain", "cloud-rain", "rain"],
    63: ["Moderate rain", "cloud-rain", "rain"],
    65: ["Heavy rain", "cloud-showers-heavy", "rain"],
    66: ["Light freezing rain", "cloud-rain", "snow"],
    67: ["Heavy freezing rain", "cloud-showers-heavy", "snow"],
    71: ["Slight snow", "snowflake", "snow"],
    73: ["Moderate snow", "snowflake", "snow"],
    75: ["Heavy snow", "snowflake", "snow"],
    77: ["Snow grains", "snowflake", "snow"],
    80: ["Slight rain showers", "cloud-sun-rain", "rain"],
    81: ["Moderate rain showers", "cloud-sun-rain", "rain"],
    82: ["Violent rain showers", "cloud-showers-heavy", "storm"],
    85: ["Slight snow showers", "snowflake", "snow"],
    86: ["Heavy snow showers", "snowflake", "snow"],
    95: ["Thunderstorm", "cloud-bolt", "storm"],
    96: ["Thunderstorm with hail", "cloud-bolt", "storm"],
    99: ["Severe thunderstorm", "cloud-bolt", "storm"],
  };

  function weatherInfo(code) {
    const [desc, icon, tone] = WEATHER_CODES[code] || ["Unknown", "circle-question", "cloud"];
    return { desc, icon, tone };
  }

  function iconHtml(name, extraClass) {
    return `<i class="fa-solid fa-${name}${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true"></i>`;
  }

  function weatherIconHtml(code, extraClass) {
    const { icon, tone } = weatherInfo(code);
    return iconHtml(icon, `wx wx-${tone}${extraClass ? ` ${extraClass}` : ""}`);
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- units ----------

  function defaultUnits() {
    const lang = (navigator.language || "").toLowerCase();
    return /^en-(us|lr)$|^my\b/.test(lang) ? "imperial" : "metric";
  }

  let units = (() => {
    const stored = safeGet(UNITS_KEY);
    return stored === "metric" || stored === "imperial" ? stored : defaultUnits();
  })();

  const toDisplayTemp = (c) => (units === "imperial" ? (c * 9) / 5 + 32 : c);
  const fmtTemp = (c) => `${Math.round(toDisplayTemp(c))}°`;
  const tempUnit = () => (units === "imperial" ? "F" : "C");
  const fmtWind = (kmh) => (units === "imperial" ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`);
  const fmtPrecip = (mm) =>
    units === "imperial" ? `${(mm / 25.4).toFixed(2)} in` : `${Math.round(mm * 10) / 10} mm`;

  // ---------- date/time helpers (all local-time, no UTC shifting) ----------

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const uses12h = (() => {
    const opts = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
    if (opts.hourCycle) return opts.hourCycle === "h11" || opts.hourCycle === "h12";
    return Boolean(opts.hour12);
  })();

  function todayStr() {
    return formatDate(new Date());
  }

  function formatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function parseLocalDate(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(dateStr, n) {
    const d = parseLocalDate(dateStr);
    d.setDate(d.getDate() + n);
    return formatDate(d);
  }

  function daysBetween(a, b) {
    return Math.round((parseLocalDate(b) - parseLocalDate(a)) / 86400000);
  }

  function maxForecastDateStr() {
    return addDays(todayStr(), MAX_FORECAST_DAYS - 1);
  }

  function classifyDate(dateStr) {
    if (dateStr < todayStr()) return "past";
    if (dateStr > maxForecastDateStr()) return "out-of-range";
    return "forecastable";
  }

  function relativeDayLabel(dateStr) {
    const diff = daysBetween(todayStr(), dateStr);
    if (diff === 0) return "Today";
    if (diff === 1) return "Tomorrow";
    if (diff === -1) return "Yesterday";
    return null;
  }

  function formatDisplayDate(dateStr, opts = {}) {
    const d = parseLocalDate(dateStr);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, {
      weekday: opts.weekday === false ? undefined : "short",
      month: "short",
      day: "numeric",
      year: sameYear ? undefined : "numeric",
    });
  }

  function timeToMinutes(t) {
    if (!t) return null;
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  }

  function timeToMinutesOrDefault(t) {
    const m = timeToMinutes(t);
    return m === null ? DEFAULT_WAYPOINT_MINUTES : m;
  }

  function minutesToTime(mins) {
    return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  }

  function formatMinutes(mins) {
    return timeFmt.format(new Date(2000, 0, 1, Math.floor(mins / 60), mins % 60));
  }

  function formatTimeLabel(t) {
    const m = timeToMinutes(t);
    return m === null ? null : formatMinutes(m);
  }

  function formatHourShort(h) {
    if (uses12h) return `${h % 12 || 12}${h >= 12 ? "pm" : "am"}`;
    return `${String(h).padStart(2, "0")}:00`;
  }

  function formatRelativeTime(ts) {
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} h ago`;
    const days = Math.round(hours / 24);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }

  function isValidDateStr(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = parseLocalDate(s);
    return formatDate(d) === s;
  }

  function parseFlexibleDate(str) {
    const s = str.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidDateStr(s) ? s : null;
    // dd/mm/yyyy, dd.mm.yyyy or dd-mm-yyyy
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) {
      const [, dd, mm, yyyy] = m;
      const iso = `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
      return isValidDateStr(iso) ? iso : null;
    }
    return null;
  }

  function parseFlexibleTime(str) {
    const s = (str || "").trim();
    if (!s) return null;
    let m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const h = Number(m[1]);
      const mm = Number(m[2]);
      if (h <= 23 && mm <= 59) return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      return undefined;
    }
    m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]\.?$/);
    if (m) {
      const hRaw = Number(m[1]);
      const mm = Number(m[2] || 0);
      if (hRaw < 1 || hRaw > 12 || mm > 59) return undefined;
      let h = hRaw % 12;
      if (/p/i.test(m[3])) h += 12;
      return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
    return undefined; // present but unparseable
  }

  // ---------- storage ----------

  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (err) {
      console.warn("Could not write to localStorage", err);
    }
  }

  function safeRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }

  // ---------- state ----------

  /**
   * itinerary: Array<Day>
   * Day: { id, date, waypoints: Array<Waypoint> }
   * Waypoint: { id, time: 'HH:MM'|null, location, geo, forecast, fetchedAt, offline,
   *             status: 'idle'|'loading'|'ready'|'error', error, errorKind: 'not-found'|'network' }
   */
  let itinerary = [];
  const collapsedDays = new Set();
  const openHourlyTables = new Set();
  const geocodeCache = new Map(); // query(lowercased) -> Promise<geo>
  let forecastStore = loadForecastStore(); // key -> { data, fetchedAt }

  function loadItinerary() {
    try {
      const raw = safeGet(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(hydrateDay) : [];
    } catch (err) {
      console.error("Failed to load itinerary from storage", err);
      return [];
    }
  }

  function hydrateWaypoint(w) {
    return {
      id: w.id || newId(),
      time: w.time || null,
      location: w.location,
      geo: w.geo || null,
      forecast: null,
      fetchedAt: null,
      offline: false,
      status: "idle",
      error: "",
      errorKind: null,
    };
  }

  function hydrateDay(d) {
    return {
      id: d.id || newId(),
      date: d.date,
      waypoints: (d.waypoints || []).map(hydrateWaypoint),
    };
  }

  function serializeDay(d) {
    return {
      id: d.id,
      date: d.date,
      waypoints: d.waypoints.map((w) => ({
        id: w.id,
        time: w.time || null,
        location: w.location,
        geo: w.geo || null,
      })),
    };
  }

  function snapshotItinerary() {
    return JSON.stringify(itinerary.map(serializeDay));
  }

  function persistItinerary() {
    safeSet(STORAGE_KEY, snapshotItinerary());
  }

  function newId() {
    return (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random()}`;
  }

  function loadForecastStore() {
    try {
      const parsed = JSON.parse(safeGet(FORECAST_STORE_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function forecastKey(geo, dateStr) {
    return `${geo.lat.toFixed(3)},${geo.lon.toFixed(3)},${dateStr}`;
  }

  function saveForecastStore() {
    // drop entries for past dates or that no stop references any more
    const wanted = new Set();
    for (const day of itinerary) {
      for (const w of day.waypoints) if (w.geo) wanted.add(forecastKey(w.geo, day.date));
      if (day.carry && day.carry.geo) wanted.add(forecastKey(day.carry.geo, day.date));
    }
    const today = todayStr();
    for (const key of Object.keys(forecastStore)) {
      const date = key.split(",")[2];
      if (date < today || !wanted.has(key)) delete forecastStore[key];
    }
    safeSet(FORECAST_STORE_KEY, JSON.stringify(forecastStore));
  }

  // ---------- API calls ----------

  // Open-Meteo's place index doesn't recognize common country abbreviations
  // (e.g. "UK" fails outright, and worse, matching it bare can silently hit
  // an unrelated village literally named "Uk" in Russia), so expand the ones
  // people actually type.
  const COUNTRY_ALIASES = {
    uk: "United Kingdom",
    "u.k.": "United Kingdom",
    usa: "United States",
    "u.s.a.": "United States",
    us: "United States",
    "u.s.": "United States",
    uae: "United Arab Emirates",
  };

  const US_STATES = {
    al: "Alabama", ak: "Alaska", az: "Arizona", ar: "Arkansas", ca: "California", co: "Colorado",
    ct: "Connecticut", de: "Delaware", fl: "Florida", ga: "Georgia", hi: "Hawaii", id: "Idaho",
    il: "Illinois", in: "Indiana", ia: "Iowa", ks: "Kansas", ky: "Kentucky", la: "Louisiana",
    me: "Maine", md: "Maryland", ma: "Massachusetts", mi: "Michigan", mn: "Minnesota",
    ms: "Mississippi", mo: "Missouri", mt: "Montana", ne: "Nebraska", nv: "Nevada",
    nh: "New Hampshire", nj: "New Jersey", nm: "New Mexico", ny: "New York", nc: "North Carolina",
    nd: "North Dakota", oh: "Ohio", ok: "Oklahoma", or: "Oregon", pa: "Pennsylvania",
    ri: "Rhode Island", sc: "South Carolina", sd: "South Dakota", tn: "Tennessee", tx: "Texas",
    ut: "Utah", vt: "Vermont", va: "Virginia", wa: "Washington", wv: "West Virginia",
    wi: "Wisconsin", wy: "Wyoming",
  };

  function normalize(s) {
    return (s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .trim();
  }

  // Splits free text like "13 Rue X, 14800 Deauville, France" into a bare
  // place name plus qualifiers (region/country) we can use to pick between
  // same-named places.
  function cleanLocationParts(raw) {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const cleaned = [];
    for (const part of parts) {
      const postalCity = part.match(/^\d{4,6}\s+(.+)$/); // "14800 Deauville"
      if (postalCity) {
        cleaned.push(postalCity[1].trim());
        continue;
      }
      if (/^\d+\s+\S/.test(part)) continue; // street address
      if (/^\d+$/.test(part)) continue; // bare postal code
      const lower = part.toLowerCase();
      cleaned.push(COUNTRY_ALIASES[lower] || (cleaned.length && US_STATES[lower]) || part);
    }
    return cleaned;
  }

  function toGeo(r) {
    return {
      lat: r.latitude,
      lon: r.longitude,
      resolvedName: [r.name, r.admin1, r.country].filter(Boolean).join(", "),
      timezone: r.timezone,
    };
  }

  async function searchPlacesRaw(name, count = 10) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      name
    )}&count=${count}&language=en&format=json`;
    const res = await fetch(url);
    if (!res.ok) throw Object.assign(new Error("Place search failed"), { kind: "network" });
    const data = await res.json();
    return data.results || [];
  }

  function matchesQualifiers(r, qualifiers) {
    const hay = [r.country, r.country_code, r.admin1, r.admin2, r.admin3].map(normalize);
    return qualifiers.every((q) => {
      const nq = normalize(q);
      return hay.some((h) => h && (h === nq || h.startsWith(nq)));
    });
  }

  // Suggestions for the location autocomplete.
  async function searchPlaces(query) {
    const parts = cleanLocationParts(query);
    if (!parts.length) return [];
    const [name, ...qualifiers] = parts;
    if (name.length < 2) return [];
    const results = await searchPlacesRaw(name, qualifiers.length ? 20 : 8);
    const filtered = qualifiers.length ? results.filter((r) => matchesQualifiers(r, qualifiers)) : results;
    const seen = new Set();
    return filtered
      .map(toGeo)
      .filter((g) => (seen.has(g.resolvedName) ? false : seen.add(g.resolvedName)))
      .slice(0, 6);
  }

  // Best-effort geocoding for stops that weren't picked from suggestions
  // (CSV imports, older saved trips). Tries the place names from last to first
  // and prefers a result whose region/country matches the rest of the text.
  async function geocodeUncached(raw) {
    const parts = cleanLocationParts(raw);
    if (!parts.length) throw Object.assign(new Error(`Couldn't find "${raw}"`), { kind: "not-found" });

    const nameCandidates = [];
    for (let i = parts.length - 1; i >= 0; i--) nameCandidates.push(i);
    // a single-part query or the first part is usually the place itself
    nameCandidates.sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : 0));

    for (const idx of nameCandidates) {
      const name = parts[idx];
      const qualifiers = parts.slice(idx + 1);
      const results = await searchPlacesRaw(name, qualifiers.length ? 20 : 1);
      if (!results.length) continue;
      if (qualifiers.length) {
        const match = results.find((r) => matchesQualifiers(r, qualifiers));
        if (match) return toGeo(match);
        // a wrong country string should never mask a real place name
        const loose = results.find((r) => matchesQualifiers(r, qualifiers.slice(-1)));
        if (loose) return toGeo(loose);
        continue;
      }
      return toGeo(results[0]);
    }
    // last resort: first part with qualifiers ignored
    const results = await searchPlacesRaw(parts[0], 1);
    if (results.length) return toGeo(results[0]);
    throw Object.assign(new Error(`Couldn't find "${raw}"`), { kind: "not-found" });
  }

  function geocodeLocation(locationName) {
    const key = locationName.trim().toLowerCase();
    if (!geocodeCache.has(key)) {
      const p = geocodeUncached(locationName);
      geocodeCache.set(key, p);
      p.catch(() => geocodeCache.delete(key));
    }
    return geocodeCache.get(key);
  }

  // ---------- resolving imported places (CSV, pasted text, import links) ----------
  //
  // Imported rows aren't picked from suggestions by a person, so each one is
  // classified before it's added:
  //   matched   - unambiguous: has coordinates, has a single match, or one
  //               match is far bigger than the rest (10x the population)
  //   ambiguous - several plausible places, or the country/region in the text
  //               didn't match any of them: the user chooses
  //   not-found / error - the user searches for the place or skips the row
  // Stops always get a place name to display; coordinates only make the
  // forecast precise.

  const IMPORT_MAX_ROWS = 200;
  const COORD_MATCH_KM = 30;
  const DOMINANT_POPULATION_RATIO = 10;

  function distanceKm(aLat, aLon, bLat, bLon) {
    const rad = (d) => (d * Math.PI) / 180;
    const h =
      Math.sin(rad(bLat - aLat) / 2) ** 2 +
      Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLon - aLon) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }

  function uniqueByName(results) {
    const seen = new Set();
    return results.filter((r) => {
      const key = toGeo(r).resolvedName;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function resolveImportStop(stop) {
    const parts = cleanLocationParts(stop.location);
    const hasCoords = Number.isFinite(stop.lat) && Number.isFinite(stop.lon);
    // with coordinates the place is certain; the typed text is the fallback label
    const coordGeo = () => ({
      lat: stop.lat,
      lon: stop.lon,
      resolvedName: (parts.length ? parts.join(", ") : stop.location).slice(0, 200),
      timezone: null,
    });
    if (!parts.length) return hasCoords ? { status: "matched", geo: coordGeo() } : { status: "not-found", candidates: [] };
    const [name, ...qualifiers] = parts;

    let results;
    try {
      results = await searchPlacesRaw(name, 20);
    } catch {
      return hasCoords ? { status: "matched", geo: coordGeo() } : { status: "error", candidates: [] };
    }

    if (hasCoords) {
      // take the proper name of the matching place nearest the coordinates
      const near = results
        .filter((r) => normalize(r.name) === normalize(name))
        .map((r) => ({ r, d: distanceKm(stop.lat, stop.lon, r.latitude, r.longitude) }))
        .filter((x) => x.d <= COORD_MATCH_KM)
        .sort((a, b) => a.d - b.d)[0];
      const geo = near ? { ...toGeo(near.r), lat: stop.lat, lon: stop.lon } : coordGeo();
      return { status: "matched", geo };
    }

    const exact = results.filter((r) => normalize(r.name) === normalize(name));
    let pool = exact.length ? exact : results; // no exact name: likely a typo, so review
    let qualifierMiss = false;
    if (qualifiers.length) {
      const strict = pool.filter((r) => matchesQualifiers(r, qualifiers));
      const loose = strict.length ? strict : pool.filter((r) => matchesQualifiers(r, qualifiers.slice(-1)));
      if (loose.length) pool = loose;
      else qualifierMiss = true;
    }
    const candidates = uniqueByName(pool).sort((a, b) => (b.population || 0) - (a.population || 0));
    if (!candidates.length) return { status: "not-found", candidates: [] };
    const geos = candidates.slice(0, 6).map(toGeo);
    if (qualifierMiss || !exact.length) return { status: "ambiguous", candidates: geos };
    if (candidates.length === 1) return { status: "matched", geo: geos[0] };
    const [top, second] = candidates;
    if ((top.population || 0) > 0 && top.population >= DOMINANT_POPULATION_RATIO * (second.population || 0)) {
      return { status: "matched", geo: geos[0] };
    }
    return { status: "ambiguous", candidates: geos };
  }

  // Resolves every stop (duplicates are looked up once, a few at a time).
  async function resolveImportStops(stops) {
    const keyOf = (s) => `${normalize(s.location)}|${s.lat ?? ""},${s.lon ?? ""}`;
    const unique = [...new Map(stops.map((s) => [keyOf(s), s])).values()];
    const results = new Map();
    let next = 0;
    const worker = async () => {
      while (next < unique.length) {
        const stop = unique[next++];
        results.set(keyOf(stop), await resolveImportStop(stop));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker));
    return stops.map((stop) => ({ stop, result: results.get(keyOf(stop)) }));
  }

  function importedStop(stop, geo) {
    return { date: stop.date, time: stop.time, location: geo.resolvedName, geo };
  }

  const inflightForecasts = new Map();

  function fetchForecast(geo, dateStr) {
    const key = forecastKey(geo, dateStr);
    if (inflightForecasts.has(key)) return inflightForecasts.get(key);
    const params = new URLSearchParams({
      latitude: geo.lat,
      longitude: geo.lon,
      start_date: dateStr,
      end_date: dateStr,
      daily:
        "weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,windspeed_10m_max",
      hourly: "temperature_2m,precipitation_probability,weathercode,windspeed_10m",
      timezone: geo.timezone || "auto",
    });
    const p = fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`)
      .then((res) => {
        if (!res.ok) throw Object.assign(new Error("Forecast request failed"), { kind: "network" });
        return res.json();
      })
      .finally(() => inflightForecasts.delete(key));
    inflightForecasts.set(key, p);
    return p;
  }

  async function resolveWaypoint(day, w, { force = false } = {}) {
    w.status = "loading";
    w.error = "";
    w.errorKind = null;
    try {
      if (!w.geo) {
        w.geo = await geocodeLocation(w.location);
        persistItinerary();
      }
      const key = forecastKey(w.geo, day.date);
      const cached = forecastStore[key];
      if (cached && !w.forecast) {
        w.forecast = cached.data;
        w.fetchedAt = cached.fetchedAt;
        renderDay(day);
      }
      const isStale = !cached || Date.now() - cached.fetchedAt > STALE_AFTER_MS;
      if (force || isStale) {
        try {
          const data = await fetchForecast(w.geo, day.date);
          const fetchedAt = Date.now();
          forecastStore[key] = { data, fetchedAt };
          saveForecastStore();
          w.forecast = data;
          w.fetchedAt = fetchedAt;
          w.offline = false;
        } catch (err) {
          if (!w.forecast) throw err;
          w.offline = true; // keep showing the saved forecast
        }
      }
      w.status = "ready";
    } catch (err) {
      console.error(err);
      w.status = "error";
      w.errorKind = err.kind || (err instanceof TypeError ? "network" : "not-found");
      w.error =
        w.errorKind === "network" ? "Couldn't reach the weather service." : err.message || "Failed to load";
    }
    renderDay(day);
  }

  // ---------- carry-over between consecutive days ----------
  //
  // A stop means "I'm here from this time until my next recorded stop", and
  // that holds overnight: the last stop of a day is where you are at the start
  // of the following day, until that day's first stop. Only consecutive dates
  // carry over (a gap means we don't know where you were). The carried stop is
  // derived, never saved, shared or listed in Manage stops.

  function previousDayLastStop(day) {
    const prev = itinerary.find((d) => d.date === addDays(day.date, -1));
    if (!prev || !prev.waypoints.length) return null;
    const ws = sortedWaypoints(prev);
    return ws[ws.length - 1];
  }

  function syncCarry(day) {
    const own = sortedWaypoints(day);
    const source = previousDayLastStop(day);
    const firstArrival = own.length ? timeToMinutesOrDefault(own[0].time) : 0;
    // a first stop arriving before 1:00 owns the 00:00 hour, leaving nothing to carry
    if (!source || firstArrival < 60) {
      day.carry = null;
      return;
    }
    const sourceKey = `${source.id}|${source.location}`;
    if (day.carry && day.carry.sourceKey === sourceKey) return;
    day.carry = {
      ...hydrateWaypoint({ time: "00:00", location: source.location, geo: source.geo }),
      id: `carry-${day.id}`,
      carried: true,
      sourceId: source.id,
      sourceKey,
    };
  }

  // The stops that shape a day's forecast, in arrival order.
  function effectiveWaypoints(day) {
    const own = sortedWaypoints(day);
    return day.carry ? [day.carry, ...own] : own;
  }

  function refreshForecasts({ force = false, onlyDay = null } = {}) {
    itinerary.forEach(syncCarry);
    const jobs = [];
    for (const day of onlyDay ? [onlyDay] : itinerary) {
      if (classifyDate(day.date) !== "forecastable") continue;
      for (const w of effectiveWaypoints(day)) {
        if (w.status === "loading") continue;
        const stale = !w.fetchedAt || Date.now() - w.fetchedAt > STALE_AFTER_MS;
        if (force || w.status === "idle" || w.status === "error" || stale || w.offline) {
          jobs.push(resolveWaypoint(day, w, { force }));
        }
      }
    }
    renderItinerary();
    return Promise.allSettled(jobs);
  }

  // ---------- CSV import ----------

  const isCoord = (v, max) => v !== "" && /^-?\d+(\.\d+)?$/.test(v) && Math.abs(Number(v)) <= max;

  // Rows are date,time,location with optional lat,lon columns at the end.
  // Coordinates are detected from a header that names them, or from two
  // trailing numeric cells in range.
  function parseCSV(text) {
    const lines = text.split(/\r?\n/);
    const stops = [];
    const skipped = [];
    const today = todayStr();
    let headerHasCoords = false;

    lines.forEach((rawLine, idx) => {
      const line = rawLine.trim();
      const lineNo = idx + 1;
      if (!line) return;
      // rows copied from a spreadsheet arrive tab-separated
      let row = splitCsvLine(line, line.includes("\t") ? "\t" : ",").map((c) => c.trim());
      if (stops.length === 0 && skipped.length === 0 && /date/i.test(row[0] || "")) {
        const cols = row.map((c) => c.toLowerCase());
        headerHasCoords = cols.some((c) => /^lat/.test(c)) && cols.some((c) => /^(lon|lng)/.test(c));
        return; // header
      }

      let lat = null;
      let lon = null;
      if (row.length >= 5) {
        const [rawLat, rawLon] = row.slice(-2);
        const looksLikeCoords = isCoord(rawLat, 90) && isCoord(rawLon, 180);
        if (looksLikeCoords || (headerHasCoords && !rawLat && !rawLon)) {
          row = row.slice(0, -2);
          if (looksLikeCoords) [lat, lon] = [Number(rawLat), Number(rawLon)];
        } else if (headerHasCoords) {
          skipped.push({ lineNo, reason: `"${rawLat}, ${rawLon}" aren't valid coordinates` });
          return;
        }
      }

      let rawDate, rawTime, location;
      if (row.length >= 3) {
        [rawDate, rawTime] = row;
        location = row.slice(2).join(", ");
      } else if (row.length === 2) {
        [rawDate, location] = row;
        rawTime = "";
      } else {
        skipped.push({ lineNo, reason: "expected date, time, location" });
        return;
      }

      const date = parseFlexibleDate(rawDate);
      if (!date) {
        skipped.push({ lineNo, reason: `"${rawDate}" isn't a valid date` });
        return;
      }
      if (date < today) {
        skipped.push({ lineNo, reason: "date is in the past" });
        return;
      }
      if (!location) {
        skipped.push({ lineNo, reason: "missing location" });
        return;
      }
      const time = parseFlexibleTime(rawTime);
      if (time === undefined) {
        skipped.push({ lineNo, reason: `"${rawTime}" isn't a valid time` });
        return;
      }
      stops.push(lat === null ? { date, time, location } : { date, time, location, lat, lon });
    });
    return { stops, skipped };
  }

  function splitCsvLine(line, delimiter = ",") {
    const result = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = !inQuotes;
      } else if (c === delimiter && !inQuotes) {
        result.push(cur);
        cur = "";
      } else {
        cur += c;
      }
    }
    result.push(cur);
    return result;
  }

  function buildCsvTemplate() {
    const d1 = addDays(todayStr(), 3);
    const d2 = addDays(todayStr(), 4);
    const dmy = (s) => s.split("-").reverse().join("/");
    return [
      "date,time,location",
      `${dmy(d1)},,"Lisbon, Portugal"`,
      `${dmy(d2)},09:00,"Lisbon, Portugal"`,
      `${dmy(d2)},13:00,"Evora, Portugal"`,
      `${dmy(d2)},18:00,"Seville, Spain"`,
      "",
    ].join("\n");
  }

  // ---------- share links ----------

  function base64UrlEncode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlDecode(str) {
    const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }

  function encodeTrip() {
    const days = [...itinerary]
      .filter((d) => classifyDate(d.date) !== "past")
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => [
        d.date,
        sortedWaypoints(d).map((w) => {
          const entry = [w.time || "", w.geo ? w.geo.resolvedName : w.location];
          if (w.geo) entry.push(+w.geo.lat.toFixed(4), +w.geo.lon.toFixed(4), w.geo.timezone || "");
          return entry;
        }),
      ]);
    return base64UrlEncode(JSON.stringify({ v: 1, d: days }));
  }

  function shareUrl() {
    return `${location.origin}${location.pathname}#trip=${encodeTrip()}`;
  }

  // Returns a list of {date, time, location, geo} or throws.
  function decodeTrip(encoded) {
    const data = JSON.parse(base64UrlDecode(encoded));
    if (!data || data.v !== 1 || !Array.isArray(data.d)) throw new Error("Unsupported trip link");
    const stops = [];
    for (const [date, wps] of data.d) {
      if (!isValidDateStr(date) || !Array.isArray(wps)) continue;
      for (const [time, loc, lat, lon, tz] of wps) {
        if (typeof loc !== "string" || !loc.trim()) continue;
        const t = time && parseFlexibleTime(time);
        const hasGeo = Number.isFinite(lat) && Number.isFinite(lon);
        stops.push({
          date,
          time: t || null,
          location: loc.slice(0, 200),
          geo: hasGeo ? { lat, lon, resolvedName: loc.slice(0, 200), timezone: typeof tz === "string" && tz ? tz : null } : null,
        });
      }
    }
    if (!stops.length) throw new Error("Empty trip link");
    return stops;
  }

  // ---------- rendering ----------

  const listEl = document.getElementById("itinerary-list");
  const pastGroupEl = document.getElementById("past-group");
  const pastListEl = document.getElementById("past-list");
  const pastLabelEl = document.getElementById("past-group-label");
  const itinerarySectionEl = document.getElementById("itinerary-section");
  const welcomeCardEl = document.getElementById("welcome-card");
  const announcerEl = document.getElementById("sr-announcer");

  function announce(msg) {
    announcerEl.textContent = "";
    requestAnimationFrame(() => (announcerEl.textContent = msg));
  }

  function sortedItinerary() {
    return [...itinerary].sort((a, b) => a.date.localeCompare(b.date));
  }

  function sortedWaypoints(day) {
    return [...day.waypoints].sort(
      (a, b) => timeToMinutesOrDefault(a.time) - timeToMinutesOrDefault(b.time)
    );
  }

  function placeName(w) {
    return w.geo ? w.geo.resolvedName : w.location;
  }

  function shortPlace(w) {
    return placeName(w).split(",")[0];
  }

  // Preserve keyboard focus across re-renders: focusable elements carry a
  // stable data-focus-key, which we look up again after rebuilding the DOM.
  function withFocusPreserved(fn) {
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.focusKey : null;
    fn();
    if (key && !document.activeElement?.dataset?.focusKey) {
      const el = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
      if (el) el.focus({ preventScroll: true });
    }
  }

  function updateChromeState() {
    const hasData = itinerary.length > 0;
    document.body.classList.toggle("has-trip", hasData);
    document.querySelectorAll("#app-menu [data-needs-trip]").forEach((el) => {
      el.disabled = !hasData;
    });
  }

  function renderItinerary() {
    const sorted = sortedItinerary();
    itinerarySectionEl.hidden = sorted.length === 0;
    welcomeCardEl.hidden = sorted.length > 0;
    updateChromeState();

    const past = sorted.filter((d) => classifyDate(d.date) === "past");
    const current = sorted.filter((d) => classifyDate(d.date) !== "past");

    withFocusPreserved(() => {
      pastGroupEl.hidden = past.length === 0;
      pastLabelEl.textContent = `Past days (${past.length})`;
      pastListEl.replaceChildren(...past.map(renderDayCard));
      listEl.replaceChildren(...current.map(renderDayCard), renderAddDayButton());
    });
    renderTripMeta(current, sorted);
  }

  // ---------- adding stops: defaults ----------

  let openAddStop = () => {}; // assigned in init once the dialog exists

  // A new stop on an existing day defaults to 30 minutes after that day's
  // latest timed stop (or no time, if none of its stops have one).
  function nextStopTimeForDay(day) {
    const timed = day.waypoints.map((w) => timeToMinutes(w.time)).filter((m) => m !== null);
    if (!timed.length) return null;
    return minutesToTime(Math.min(Math.max(...timed) + 30, 23 * 60 + 59));
  }

  const NEW_DAY_TIME = "08:00";

  // The day after the last one in the trip (never in the past).
  function nextNewDayDate() {
    const sorted = sortedItinerary();
    const today = todayStr();
    if (!sorted.length) return today;
    const next = addDays(sorted[sorted.length - 1].date, 1);
    return next < today ? today : next;
  }

  function renderAddDayButton() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "add-day-btn";
    btn.dataset.focusKey = "add-day";
    btn.setAttribute("aria-haspopup", "dialog");
    const date = nextNewDayDate();
    btn.innerHTML = `${iconHtml("calendar-plus")} <span>Add another day</span>
      <span class="add-day-hint">${escapeHtml(formatDisplayDate(date))} · ${escapeHtml(formatTimeLabel(NEW_DAY_TIME))}</span>`;
    btn.addEventListener("click", () => openAddStop({ date: nextNewDayDate(), time: NEW_DAY_TIME }));
    return btn;
  }

  // "Running late?" is offered on today and upcoming days with timed stops.
  function runningLateButton(day) {
    if (classifyDate(day.date) === "past" || !day.waypoints.some((w) => w.time)) return null;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-btn late-btn";
    btn.dataset.focusKey = `late:${day.id}`;
    btn.setAttribute("aria-haspopup", "dialog");
    btn.innerHTML = `${iconHtml("clock-rotate-left")} Running late?`;
    btn.setAttribute("aria-label", `Running late on ${formatDisplayDate(day.date)}? Push back stops`);
    btn.addEventListener("click", () => openDelayDialog(day));
    return btn;
  }

  function dayActions(day) {
    const actions = document.createElement("span");
    actions.className = "entry-actions";
    const late = runningLateButton(day);
    if (late) actions.appendChild(late);
    actions.appendChild(addToDayButton(day));
    return actions;
  }

  function addToDayButton(day) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-btn add-to-day-btn";
    btn.dataset.focusKey = `add-to-day:${day.id}`;
    btn.setAttribute("aria-haspopup", "dialog");
    btn.innerHTML = `${iconHtml("plus")} Add stop to this day`;
    btn.setAttribute("aria-label", `Add stop to ${formatDisplayDate(day.date)}`);
    btn.addEventListener("click", () => openAddStop({ date: day.date, time: nextStopTimeForDay(day) }));
    return btn;
  }

  const rangeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

  function renderTripMeta(current, all) {
    const meta = document.getElementById("trip-meta");
    if (!current.length) {
      meta.textContent = all.length ? "All days are in the past" : "";
      return;
    }
    const first = parseLocalDate(current[0].date);
    const last = parseLocalDate(current[current.length - 1].date);
    const range =
      current.length === 1 ? rangeFmt.format(first) : rangeFmt.formatRange ? rangeFmt.formatRange(first, last) : `${rangeFmt.format(first)} – ${rangeFmt.format(last)}`;
    const stops = current.reduce((n, d) => n + d.waypoints.length, 0);
    meta.textContent = `${range} · ${current.length} day${current.length === 1 ? "" : "s"} · ${stops} stop${stops === 1 ? "" : "s"}`;
  }

  function renderDay(day) {
    const existing = document.querySelector(`.entry-card[data-day-id="${CSS.escape(day.id)}"]`);
    if (!existing || !itinerary.includes(day)) return;
    withFocusPreserved(() => existing.replaceWith(renderDayCard(day)));
  }

  function dayState(day) {
    const cls = classifyDate(day.date);
    if (cls !== "forecastable") return { status: cls, ready: [], errored: [], pending: false };
    const ws = effectiveWaypoints(day);
    const ready = ws.filter((w) => w.forecast);
    const errored = ws.filter((w) => w.status === "error" && !w.forecast);
    const pending = ws.some((w) => w.status === "loading" || w.status === "idle");
    let status;
    if (!ready.length) status = pending ? "loading" : "error";
    else if (errored.length) status = "partial";
    else status = "ready";
    return { status, ready, errored, pending };
  }

  function renderDayCard(day) {
    const waypoints = classifyDate(day.date) === "forecastable" ? effectiveWaypoints(day) : sortedWaypoints(day);
    const state = dayState(day);
    const card = document.createElement("article");
    card.className = "entry-card";
    card.dataset.dayId = day.id;
    card.classList.add(`is-${state.status}`);

    const titleId = `day-title-${day.id}`;
    card.setAttribute("aria-labelledby", titleId);

    const rel = relativeDayLabel(day.date);
    const dateHtml = `<span class="entry-date" id="${titleId}">${escapeHtml(formatDisplayDate(day.date))}${
      rel ? ` <span class="day-badge${rel === "Today" ? " is-today" : ""}">${rel}</span>` : ""
    }</span>`;
    const routeHtml = `<span class="entry-route">${renderRouteLabel(waypoints)}</span>`;

    // Past and out-of-range days have nothing to expand: render them flat.
    if (state.status === "past" || state.status === "out-of-range") {
      const availableFrom = addDays(day.date, -(MAX_FORECAST_DAYS - 1));
      const tag =
        state.status === "past"
          ? ""
          : `<span class="entry-tag out-of-range">${iconHtml("hourglass-half")} Forecast available from ${escapeHtml(
              formatDisplayDate(availableFrom, { weekday: false })
            )}</span>`;
      card.innerHTML = `<div class="entry-static"><span class="entry-meta">${dateHtml}${routeHtml}${tag}</span></div>`;
      if (state.status === "out-of-range") card.firstElementChild.appendChild(dayActions(day));
      return card;
    }

    const isCollapsed = collapsedDays.has(day.id);
    if (isCollapsed) card.classList.add("is-collapsed");
    const bodyId = `day-body-${day.id}`;

    const heading = document.createElement("h3");
    heading.className = "entry-heading";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "entry-toggle";
    toggle.dataset.focusKey = `toggle:${day.id}`;
    toggle.setAttribute("aria-expanded", String(!isCollapsed));
    toggle.setAttribute("aria-controls", bodyId);
    toggle.innerHTML = `
      ${iconHtml("chevron-right", "chevron day-chevron")}
      <span class="entry-meta">${dateHtml}${routeHtml}${renderTag(state)}</span>
      ${isCollapsed ? renderCollapsedSummary(state) : ""}
    `;
    toggle.addEventListener("click", () => toggleDayCollapsed(day.id));
    heading.appendChild(toggle);
    card.appendChild(heading);

    const body = document.createElement("div");
    body.className = "entry-body";
    body.id = bodyId;
    body.hidden = isCollapsed;
    if (!isCollapsed) body.appendChild(renderForecastBody(day, waypoints, state));
    card.appendChild(body);

    return card;
  }

  function toggleDayCollapsed(dayId) {
    if (collapsedDays.has(dayId)) collapsedDays.delete(dayId);
    else collapsedDays.add(dayId);
    const day = itinerary.find((d) => d.id === dayId);
    if (day) renderDay(day);
  }

  function renderRouteLabel(waypoints) {
    return waypoints
      .map((w) => {
        const name = escapeHtml(waypoints.length > 1 ? shortPlace(w) : placeName(w));
        return w.carried ? `<span class="is-carried" title="Where you are from the previous day">${name}</span>` : name;
      })
      .join(` ${iconHtml("arrow-right", "route-label-arrow")} `);
  }

  function renderTag(state) {
    switch (state.status) {
      case "loading":
        return `<span class="entry-tag loading">${iconHtml("spinner", "fa-spin-pulse")} Loading forecast…</span>`;
      case "error":
        return `<span class="entry-tag error">${iconHtml("triangle-exclamation")} Forecast unavailable</span>`;
      case "partial":
        return `<span class="entry-tag warn">${iconHtml("triangle-exclamation")} ${state.ready.length} of ${
          state.ready.length + state.errored.length
        } stops loaded</span>`;
      default:
        return state.pending ? `<span class="entry-tag loading">${iconHtml("rotate", "fa-spin")} Updating…</span>` : "";
    }
  }

  // ---------- forecast summaries ----------

  function nearestHourValue(w, hourIndex) {
    const h = w.forecast.hourly;
    const idx = Math.min(hourIndex, h.time.length - 1);
    return {
      temp: h.temperature_2m[idx],
      precip: h.precipitation_probability ? h.precipitation_probability[idx] : null,
      wind: h.windspeed_10m ? h.windspeed_10m[idx] : null,
      code: h.weathercode[idx],
    };
  }

  // One row per hour. Each hour takes the forecast of the stop you've most
  // recently arrived at (readyWaypoints must be in arrival order), so a stop at
  // 8:30 takes over from the 8:00 row, so there's data around the arrival time.
  // Hours before the first known stop fall
  // back to that first stop, the best guess we have.
  function buildCompositeHourly(readyWaypoints) {
    const withMinutes = readyWaypoints.map((w) => ({ w, minutes: timeToMinutesOrDefault(w.time) }));
    const hours = readyWaypoints[0].forecast.hourly.time.length;
    const rows = [];
    for (let hourIndex = 0; hourIndex < Math.min(24, hours); hourIndex++) {
      let active = withMinutes[0];
      for (const entry of withMinutes) if (Math.floor(entry.minutes / 60) <= hourIndex) active = entry;
      rows.push({ hourIndex, ...nearestHourValue(active.w, hourIndex), waypoint: active.w });
    }
    return rows;
  }

  function daySummary(readyWaypoints, rows) {
    if (readyWaypoints.length === 1) {
      const d = readyWaypoints[0].forecast.daily;
      return {
        code: d.weathercode[0],
        hi: d.temperature_2m_max[0],
        lo: d.temperature_2m_min[0],
        precip: d.precipitation_probability_max ? d.precipitation_probability_max[0] : null,
      };
    }
    const temps = rows.map((r) => r.temp);
    const precips = rows.map((r) => r.precip).filter((p) => p !== null);
    return {
      code: Math.max(...rows.map((r) => r.code)), // worst weather you'll actually be in
      hi: Math.max(...temps),
      lo: Math.min(...temps),
      precip: precips.length ? Math.max(...precips) : null,
    };
  }

  function rainOutlook(rows) {
    const daytime = rows.filter((r) => r.hourIndex >= 6 && r.hourIndex <= 22 && r.precip !== null);
    if (!daytime.length) return null;
    const first = daytime.find((r) => r.precip >= RAIN_LIKELY_PCT);
    if (first) {
      const allDay = daytime.filter((r) => r.precip >= RAIN_LIKELY_PCT).length > daytime.length * 0.75;
      return allDay ? "Rain likely most of the day" : `Rain likely from ${formatMinutes(first.hourIndex * 60)}`;
    }
    const max = Math.max(...daytime.map((r) => r.precip));
    if (max < 20) return "Dry day";
    return `Rain chance up to ${max}%`;
  }

  function renderCollapsedSummary(state) {
    if (!state.ready.length) return "";
    const rows = buildCompositeHourly(state.ready);
    const s = daySummary(state.ready, rows);
    const { desc } = weatherInfo(s.code);
    return `
      <span class="entry-summary">
        <span class="entry-summary-icon" title="${escapeHtml(desc)}">${weatherIconHtml(s.code)}<span class="visually-hidden">${escapeHtml(desc)},</span></span>
        <span class="entry-summary-temps">${fmtTemp(s.hi)}<span class="lo">/${fmtTemp(s.lo)}</span></span>
        ${s.precip !== null ? `<span class="entry-summary-rain">${iconHtml("umbrella")}<span class="visually-hidden">rain chance</span> ${s.precip}%</span>` : ""}
      </span>`;
  }

  function renderForecastBody(day, waypoints, state) {
    const wrap = document.createElement("div");
    wrap.className = "entry-forecast";

    if (state.status === "loading") {
      wrap.innerHTML = `
        <div class="skeleton" aria-hidden="true">
          <div class="skeleton-row"><span class="sk sk-icon"></span><span class="sk sk-line"></span><span class="sk sk-line short"></span></div>
          <div class="sk sk-chart"></div>
        </div>
        <span class="visually-hidden">Loading forecast…</span>`;
      wrap.appendChild(renderDayFooter(day, state));
      return wrap;
    }

    if (state.ready.length) {
      const rows = buildCompositeHourly(state.ready);
      wrap.appendChild(
        state.ready.length === 1 ? renderSingleStopSummary(state.ready[0]) : renderRouteSummary(state.ready, rows)
      );
      const single = state.ready.length === 1 ? state.ready[0] : null;
      wrap.appendChild(
        createHourlyChart(rows, {
          dayId: day.id,
          dateStr: day.date,
          multiStop: state.ready.length > 1,
          highlightMinutes: single && single.time ? timeToMinutes(single.time) : null,
        })
      );
      wrap.appendChild(renderHourlyTable(day, rows, state.ready.length > 1));
    }

    if (state.errored.length) wrap.appendChild(renderErrors(day, state.errored));

    wrap.appendChild(renderDayFooter(day, state));
    return wrap;
  }

  function renderDayFooter(day, state) {
    const footer = document.createElement("div");
    footer.className = "entry-footer";
    const status = document.createElement("span");
    status.className = "entry-footer-status";

    const fetchedTimes = state.ready.map((w) => w.fetchedAt).filter(Boolean);
    if (fetchedTimes.length) {
      const oldest = Math.min(...fetchedTimes);
      const offline = state.ready.some((w) => w.offline);
      status.innerHTML = `
        <span class="updated-label${offline ? " is-offline" : ""}">
          ${offline ? `${iconHtml("wifi")} Offline. ` : ""}Updated <time data-fetched-at="${oldest}" datetime="${new Date(oldest).toISOString()}">${formatRelativeTime(oldest)}</time>
        </span>`;
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "link-btn";
      refresh.dataset.focusKey = `refresh:${day.id}`;
      refresh.innerHTML = `${iconHtml("rotate")} Refresh`;
      refresh.disabled = state.pending;
      refresh.addEventListener("click", () => refreshForecasts({ force: true, onlyDay: day }));
      status.appendChild(refresh);
    }

    footer.append(status, dayActions(day));
    return footer;
  }

  function renderErrors(day, errored) {
    const box = document.createElement("div");
    box.className = "error-box";
    const list = errored
      .map(
        (w) =>
          `<li><strong>${escapeHtml(w.location)}</strong>${w.carried ? " (from the previous day)" : ""}: ${escapeHtml(
            w.errorKind === "not-found" ? "we couldn't find this place." : w.error
          )}</li>`
      )
      .join("");
    box.innerHTML = `<ul class="error-list">${list}</ul>`;
    const actions = document.createElement("div");
    actions.className = "error-actions";

    const anyNetwork = errored.some((w) => w.errorKind !== "not-found");
    if (anyNetwork) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn btn-secondary btn-small";
      retry.dataset.focusKey = `retry:${day.id}`;
      retry.innerHTML = `${iconHtml("rotate-right")} Retry`;
      retry.addEventListener("click", () => refreshForecasts({ onlyDay: day }));
      actions.appendChild(retry);
    }
    const notFound = errored.find((w) => w.errorKind === "not-found");
    if (notFound) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "btn btn-secondary btn-small";
      edit.innerHTML = `${iconHtml("pen")} Fix location`;
      edit.addEventListener("click", () => openManageDialog({ editWaypointId: notFound.sourceId || notFound.id }));
      actions.appendChild(edit);
    }
    box.appendChild(actions);
    return box;
  }

  function renderSingleStopSummary(w) {
    const daily = w.forecast.daily;
    const code = daily.weathercode[0];
    const { desc } = weatherInfo(code);
    const precipProb = daily.precipitation_probability_max ? daily.precipitation_probability_max[0] : null;
    const precipSum = daily.precipitation_sum ? daily.precipitation_sum[0] : null;
    const wind = daily.windspeed_10m_max ? daily.windspeed_10m_max[0] : null;

    let atTime = "";
    if (w.time) {
      const v = nearestHourValue(w, Math.floor(timeToMinutes(w.time) / 60));
      atTime = `<div class="forecast-at">${iconHtml("clock")} At ${escapeHtml(formatTimeLabel(w.time))}: <strong>${fmtTemp(
        v.temp
      )}</strong>, ${escapeHtml(weatherInfo(v.code).desc.toLowerCase())}${v.precip !== null ? `, ${v.precip}% rain` : ""}</div>`;
    }

    const el = document.createElement("div");
    el.className = "forecast-simple";
    el.innerHTML = `
      <div class="forecast-icon">${weatherIconHtml(code)}</div>
      <div class="forecast-main">
        <div class="forecast-temps">${fmtTemp(daily.temperature_2m_max[0])}<span class="unit">${tempUnit()}</span> <span class="lo">/ ${fmtTemp(
      daily.temperature_2m_min[0]
    )}</span></div>
        <div class="forecast-desc">${escapeHtml(desc)}</div>
      </div>
      <dl class="forecast-stats">
        ${precipProb !== null ? `<div><dt>${iconHtml("umbrella")}<span class="visually-hidden">Rain chance</span></dt><dd>${precipProb}% chance</dd></div>` : ""}
        ${precipSum !== null ? `<div><dt>${iconHtml("droplet")}<span class="visually-hidden">Rain total</span></dt><dd>${fmtPrecip(precipSum)}</dd></div>` : ""}
        ${wind !== null ? `<div><dt>${iconHtml("wind")}<span class="visually-hidden">Max wind</span></dt><dd>${fmtWind(wind)}</dd></div>` : ""}
      </dl>
      ${atTime}
    `;
    return el;
  }

  function renderRouteSummary(readyWaypoints, rows) {
    const wrap = document.createElement("div");
    const s = daySummary(readyWaypoints, rows);
    const outlook = rainOutlook(rows);
    const summary = document.createElement("p");
    summary.className = "route-summary";
    summary.innerHTML = `${weatherIconHtml(s.code)} <strong>${fmtTemp(s.lo)} to ${fmtTemp(s.hi)}${tempUnit()}</strong> along the way${
      outlook ? ` · ${escapeHtml(outlook)}` : ""
    }`;
    wrap.appendChild(summary);

    const route = document.createElement("ol");
    route.className = "route-forecast";
    readyWaypoints.forEach((w, i) => {
      const next = readyWaypoints[i + 1];
      let hour;
      let timeLabel;
      if (w.carried) {
        // show the last hour you're still there
        const leave = next ? timeToMinutesOrDefault(next.time) : 24 * 60;
        hour = Math.max(0, Math.floor(leave / 60) - 1);
        timeLabel = next ? `Until ${formatTimeLabel(next.time)}` : "All day";
      } else {
        hour = Math.min(23, Math.floor(timeToMinutesOrDefault(w.time) / 60));
        timeLabel = formatTimeLabel(w.time) || "Start of day";
      }
      const { temp, precip, wind, code } = nearestHourValue(w, hour);
      const { desc } = weatherInfo(code);
      const li = document.createElement("li");
      li.className = `route-stop${w.carried ? " is-carried" : ""}`;
      li.innerHTML = `
        <div class="route-stop-time">${escapeHtml(timeLabel)}${w.carried ? ` <span class="route-stop-note">from previous day</span>` : ""}</div>
        <div class="route-stop-place" title="${escapeHtml(placeName(w))}">${escapeHtml(placeName(w))}</div>
        <div class="route-stop-wx">
          <span class="route-stop-icon">${weatherIconHtml(code)}</span>
          <span class="route-stop-temp">${fmtTemp(temp)}</span>
        </div>
        <div class="route-stop-desc">${escapeHtml(desc)}</div>
        <div class="route-stop-desc">${precip !== null ? `${iconHtml("umbrella")} ${precip}%` : ""}${
        wind !== null ? ` · ${iconHtml("wind")} ${fmtWind(wind)}` : ""
      }</div>
      `;
      route.appendChild(li);
    });
    wrap.appendChild(route);
    return wrap;
  }

  function renderHourlyTable(day, rows, multiStop) {
    const details = document.createElement("details");
    details.className = "hourly-details";
    details.open = openHourlyTables.has(day.id);
    details.addEventListener("toggle", () => {
      if (details.open) openHourlyTables.add(day.id);
      else openHourlyTables.delete(day.id);
    });
    const body = rows
      .map((r) => {
        const { desc } = weatherInfo(r.code);
        return `<tr>
          <th scope="row">${escapeHtml(formatMinutes(r.hourIndex * 60))}</th>
          ${multiStop ? `<td class="col-place">${escapeHtml(shortPlace(r.waypoint))}</td>` : ""}
          <td class="col-cond">${weatherIconHtml(r.code)} ${escapeHtml(desc)}</td>
          <td class="num">${fmtTemp(r.temp)}</td>
          <td class="num">${r.precip !== null ? `${r.precip}%` : "–"}</td>
          <td class="num">${r.wind !== null ? fmtWind(r.wind) : "–"}</td>
        </tr>`;
      })
      .join("");
    details.innerHTML = `
      <summary data-focus-key="table:${escapeHtml(day.id)}">${iconHtml("table-list")} Hourly details</summary>
      <div class="hourly-table-wrap">
        <table class="hourly-table">
          <thead><tr>
            <th scope="col">Time</th>${multiStop ? `<th scope="col">Stop</th>` : ""}
            <th scope="col">Conditions</th><th scope="col" class="num">Temp</th>
            <th scope="col" class="num">Rain</th><th scope="col" class="num">Wind</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>`;
    return details;
  }

  // ---------- hourly chart ----------

  const chartObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const draw = entry.target._drawChart;
      if (draw) draw(entry.contentRect.width);
    }
  });

  function createHourlyChart(rows, opts) {
    const container = document.createElement("div");
    container.className = "temp-chart";
    container.tabIndex = 0;
    container.dataset.focusKey = `chart:${opts.dayId}`;
    container.setAttribute("role", "group");
    const temps = rows.map((r) => toDisplayTemp(r.temp));
    const lo = Math.round(Math.min(...temps));
    const hi = Math.round(Math.max(...temps));
    container.setAttribute(
      "aria-label",
      `Hourly forecast chart, ${lo}° to ${hi}°. Use the left and right arrow keys to step through the hours.`
    );

    const tooltip = document.createElement("div");
    tooltip.className = "chart-tooltip";
    tooltip.setAttribute("aria-hidden", "true");
    const live = document.createElement("div");
    live.className = "visually-hidden";
    live.setAttribute("aria-live", "polite");

    let geom = null;
    let current = null; // hour index shown, or null
    let lastWidth = 0;
    let pinnedByTouch = false;

    const n = rows.length;
    const isToday = opts.dateStr === todayStr();

    function draw(width) {
      if (!container.isConnected) return teardown();
      const W = Math.max(260, Math.round(width));
      if (W === lastWidth) return;
      lastWidth = W;

      const H = W < 420 ? 200 : 210;
      const padL = 32;
      const padR = 12;
      const iconRow = 18;
      const padT = iconRow + 14;
      const rainH = 24;
      const rainGap = 8;
      const axisH = 20;
      const plotW = W - padL - padR;
      const plotH = H - padT - rainH - rainGap - axisH;
      const step = plotW / Math.max(1, n - 1);

      const rawMin = Math.min(...temps);
      const rawMax = Math.max(...temps);
      const pad = Math.max(1, (rawMax - rawMin) * 0.15);
      const dMin = Math.floor(rawMin - pad);
      const dMax = Math.ceil(rawMax + pad);

      const xAt = (i) => padL + i * step;
      const yAt = (t) => padT + (1 - (t - dMin) / (dMax - dMin)) * plotH;
      const rainTop = padT + plotH + rainGap;
      geom = { xAt, yAt, padL, plotW, W, step, padT, plotH, rainTop, rainH };

      const pts = temps.map((t, i) => [xAt(i), yAt(t)]);
      const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      const base = (padT + plotH).toFixed(1);
      const area = `${line} L${pts[n - 1][0].toFixed(1)},${base} L${pts[0][0].toFixed(1)},${base} Z`;

      const yTicks = [...new Set([dMin, Math.round((dMin + dMax) / 2), dMax])];
      const grid = yTicks
        .map((t) => {
          const y = yAt(t).toFixed(1);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid" />
            <text x="${padL - 6}" y="${y}" class="chart-axis-label" text-anchor="end" dominant-baseline="middle">${t}°</text>`;
        })
        .join("");

      // stop segments on multi-stop days: alternating bands + labels
      let segments = "";
      if (opts.multiStop) {
        const runs = [];
        rows.forEach((r, i) => {
          const lastRun = runs[runs.length - 1];
          if (lastRun && lastRun.w === r.waypoint) lastRun.end = i;
          else runs.push({ w: r.waypoint, start: i, end: i });
        });
        segments = runs
          .map((run, k) => {
            const x0 = run.start === 0 ? padL : xAt(run.start) - step / 2;
            const x1 = run.end === n - 1 ? W - padR : xAt(run.end) + step / 2;
            const label = shortPlace(run.w);
            const maxChars = Math.floor((x1 - x0 - 8) / 6.2);
            const text = maxChars < 3 ? "" : label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
            return `
              ${k % 2 ? `<rect x="${x0.toFixed(1)}" y="${padT}" width="${(x1 - x0).toFixed(1)}" height="${plotH}" class="chart-band" />` : ""}
              ${k > 0 ? `<line x1="${x0.toFixed(1)}" y1="${padT}" x2="${x0.toFixed(1)}" y2="${rainTop + rainH}" class="chart-divider" />` : ""}
              ${text ? `<text x="${(x0 + 5).toFixed(1)}" y="${padT + 11}" class="chart-stop-label">${escapeHtml(text)}</text>` : ""}`;
          })
          .join("");
      }

      // hourly weather icons, thinned out on narrow charts
      const iconEvery = Math.max(1, Math.ceil(17 / step));
      const iconSize = 14;
      const icons = rows
        .map((r, i) => {
          if (i % iconEvery) return "";
          const x = (xAt(i) - iconSize / 2).toFixed(1);
          return `<foreignObject x="${x}" y="2" width="${iconSize}" height="${iconSize}"><div class="chart-hour-icon">${weatherIconHtml(r.code)}</div></foreignObject>`;
        })
        .join("");

      // rain probability bars
      const barW = Math.max(2, Math.min(14, step * 0.62));
      const bars = rows
        .map((r, i) => {
          if (r.precip === null || r.precip <= 0) return "";
          const h = Math.max(1.5, (r.precip / 100) * rainH);
          return `<rect x="${(xAt(i) - barW / 2).toFixed(1)}" y="${(rainTop + rainH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" class="chart-rain${r.precip >= RAIN_LIKELY_PCT ? " is-likely" : ""}" />`;
        })
        .join("");
      const rainAxis = `
        <line x1="${padL}" y1="${rainTop + rainH}" x2="${W - padR}" y2="${rainTop + rainH}" class="chart-grid" />
        <text x="${padL - 6}" y="${rainTop + rainH / 2}" class="chart-axis-label" text-anchor="end" dominant-baseline="middle">💧</text>`;

      // x axis labels: pick an interval that leaves room for each label
      const labelEvery = [1, 2, 3, 4, 6, 12].find((k) => step * k >= 36) || 12;
      const xLabels = rows
        .map((r, i) =>
          i % labelEvery
            ? ""
            : `<text x="${xAt(i).toFixed(1)}" y="${H - 5}" class="chart-axis-label" text-anchor="middle">${formatHourShort(r.hourIndex)}</text>`
        )
        .join("");

      // "now" marker for today
      let nowMarker = "";
      if (isToday) {
        const now = new Date();
        const frac = now.getHours() + now.getMinutes() / 60;
        const x = padL + Math.min(n - 1, frac) * step;
        nowMarker = `<line x1="${x.toFixed(1)}" y1="${padT - 4}" x2="${x.toFixed(1)}" y2="${rainTop + rainH}" class="chart-now" />
          <text x="${x.toFixed(1)}" y="${padT - 6}" class="chart-now-label" text-anchor="middle">Now</text>`;
      }

      // highlighted stop time on single-stop days
      let highlight = "";
      if (opts.highlightMinutes !== null && opts.highlightMinutes !== undefined) {
        const frac = Math.min(n - 1, opts.highlightMinutes / 60);
        const x = padL + frac * step;
        const t = temps[Math.min(n - 1, Math.floor(frac))];
        highlight = `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" class="chart-highlight" />
          <circle cx="${x.toFixed(1)}" cy="${yAt(t).toFixed(1)}" r="4" class="chart-highlight-dot" />`;
      }

      // label the warmest and coolest hours
      const iMax = temps.indexOf(Math.max(...temps));
      const iMin = temps.indexOf(Math.min(...temps));
      const extreme = (i, above) => {
        const [x, y] = pts[i];
        const ty = above ? Math.max(padT + 10, y - 8) : Math.min(padT + plotH - 3, y + 15);
        const anchor = i < 2 ? "start" : i > n - 3 ? "end" : "middle";
        return `<text x="${x.toFixed(1)}" y="${ty.toFixed(1)}" class="chart-extreme-label" text-anchor="${anchor}">${Math.round(temps[i])}°</text>`;
      };

      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.setAttribute("width", W);
      svg.setAttribute("height", H);
      svg.innerHTML = `
        ${segments}
        ${icons}
        ${grid}
        <path d="${area}" class="chart-area"></path>
        <path d="${line}" class="chart-line"></path>
        ${bars}
        ${rainAxis}
        ${xLabels}
        ${nowMarker}
        ${highlight}
        ${extreme(iMax, true)}
        ${iMin !== iMax ? extreme(iMin, false) : ""}
        <line class="chart-crosshair" x1="0" y1="${padT}" x2="0" y2="${rainTop + rainH}"></line>
        <circle class="chart-hover-dot" r="4.5" cx="0" cy="0"></circle>
      `;
      if (current !== null) showAt(current, { announce: false });
    }

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "temp-chart-svg");
    svg.setAttribute("aria-hidden", "true");
    container.append(svg, tooltip, live);

    function showAt(index, { announce: speak = false } = {}) {
      if (!geom) return;
      const i = Math.max(0, Math.min(n - 1, index));
      current = i;
      const row = rows[i];
      const x = geom.xAt(i);
      const y = geom.yAt(temps[i]);
      const { desc } = weatherInfo(row.code);

      const crosshair = svg.querySelector(".chart-crosshair");
      const dot = svg.querySelector(".chart-hover-dot");
      crosshair.setAttribute("x1", x);
      crosshair.setAttribute("x2", x);
      crosshair.classList.add("is-visible");
      dot.setAttribute("cx", x);
      dot.setAttribute("cy", y);
      dot.classList.add("is-visible");

      const time = formatMinutes(row.hourIndex * 60);
      tooltip.innerHTML = `
        ${opts.multiStop ? `<div class="tt-place">${escapeHtml(shortPlace(row.waypoint))}${row.waypoint.carried ? " · from previous day" : ""}</div>` : ""}
        <div class="tt-main">${weatherIconHtml(row.code)} ${escapeHtml(time)} · ${fmtTemp(row.temp)}</div>
        <div class="tt-desc">${escapeHtml(desc)}</div>
        <div class="tt-desc">${row.precip !== null ? `${iconHtml("umbrella")} ${row.precip}%` : ""}${
        row.wind !== null ? ` · ${iconHtml("wind")} ${fmtWind(row.wind)}` : ""
      }</div>`;
      tooltip.classList.add("is-visible");
      const tw = tooltip.offsetWidth;
      const th = tooltip.offsetHeight;
      let tx = x + 12;
      if (tx + tw > geom.W - 2) tx = x - tw - 12;
      if (tx < 0) tx = 0;
      let ty = y - th - 10;
      if (ty < 0) ty = Math.min(y + 12, geom.rainTop - th);
      tooltip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(Math.max(0, ty))}px)`;

      if (speak) {
        live.textContent = `${opts.multiStop ? `${shortPlace(row.waypoint)}, ` : ""}${time}: ${fmtTemp(row.temp)}, ${desc}${
          row.precip !== null ? `, ${row.precip}% chance of rain` : ""
        }`;
      }
    }

    function hide() {
      current = null;
      pinnedByTouch = false;
      svg.querySelector(".chart-crosshair")?.classList.remove("is-visible");
      svg.querySelector(".chart-hover-dot")?.classList.remove("is-visible");
      tooltip.classList.remove("is-visible");
    }

    function indexFromClientX(clientX) {
      const rect = svg.getBoundingClientRect();
      const localX = ((clientX - rect.left) / rect.width) * geom.W;
      return Math.round((localX - geom.padL) / geom.step);
    }

    svg.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse" || pinnedByTouch) showAt(indexFromClientX(e.clientX));
    });
    svg.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse") pinnedByTouch = true;
      showAt(indexFromClientX(e.clientX));
    });
    svg.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse") hide();
    });
    const listeners = new AbortController();
    function teardown() {
      chartObserver.unobserve(container);
      listeners.abort();
    }
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!container.isConnected) return teardown();
        if (pinnedByTouch && !container.contains(e.target)) hide();
      },
      { signal: listeners.signal }
    );

    container.addEventListener("keydown", (e) => {
      let next = null;
      const start = current ?? (isToday ? new Date().getHours() : 12);
      if (e.key === "ArrowRight") next = current === null ? start : current + 1;
      else if (e.key === "ArrowLeft") next = current === null ? start : current - 1;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = n - 1;
      else if (e.key === "Escape" && current !== null) {
        e.stopPropagation();
        hide();
        return;
      }
      if (next !== null) {
        e.preventDefault();
        showAt(next, { announce: true });
      }
    });
    container.addEventListener("blur", hide);

    container._drawChart = draw;
    chartObserver.observe(container);
    return container;
  }

  // ---------- mutation actions ----------

  function makeWaypoint({ time, location, geo }) {
    return { ...hydrateWaypoint({ time, location, geo }), id: newId() };
  }

  function insertStop({ date, time, location, geo }) {
    let day = itinerary.find((d) => d.date === date);
    const waypoint = makeWaypoint({ time, location, geo });
    if (day) day.waypoints.push(waypoint);
    else {
      day = { id: newId(), date, waypoints: [waypoint] };
      itinerary.push(day);
    }
    return { day, waypoint };
  }

  // expand: "all" opens every day that received a stop; "first" opens only
  // the earliest upcoming one (used for bulk imports and shared trips).
  function addStops(stops, { expand = "all" } = {}) {
    const added = stops.map(insertStop);
    persistItinerary();
    const days = [...new Set(added.map((a) => a.day))].sort((a, b) => a.date.localeCompare(b.date));
    const firstUpcoming = days.find((d) => classifyDate(d.date) === "forecastable");
    days.forEach((day) => {
      if (expand === "all" || day === firstUpcoming) collapsedDays.delete(day.id);
      else collapsedDays.add(day.id);
    });
    refreshForecasts();
    return added;
  }

  function removeWaypoint(dayId, waypointId) {
    const day = itinerary.find((d) => d.id === dayId);
    if (!day) return;
    day.waypoints = day.waypoints.filter((w) => w.id !== waypointId);
    if (day.waypoints.length === 0) itinerary = itinerary.filter((d) => d.id !== dayId);
    persistItinerary();
    saveForecastStore();
    refreshForecasts();
  }

  function updateWaypoint(dayId, waypointId, { date, time, location, geo }) {
    const day = itinerary.find((d) => d.id === dayId);
    if (!day) return;
    const w = day.waypoints.find((x) => x.id === waypointId);
    if (!w) return;

    const locationChanged = location !== w.location;
    const dateChanged = date !== day.date;
    w.time = time || null;
    if (locationChanged || geo) {
      w.location = location;
      w.geo = geo || null;
    }
    if (locationChanged || dateChanged) {
      w.forecast = null;
      w.fetchedAt = null;
      w.status = "idle";
      w.offline = false;
    }
    if (dateChanged) {
      day.waypoints = day.waypoints.filter((x) => x.id !== waypointId);
      if (!day.waypoints.length) itinerary = itinerary.filter((d) => d.id !== dayId);
      let target = itinerary.find((d) => d.date === date);
      if (!target) {
        target = { id: newId(), date, waypoints: [] };
        itinerary.push(target);
      }
      target.waypoints.push(w);
      collapsedDays.delete(target.id);
    }
    persistItinerary();
    refreshForecasts();
  }

  function restoreSnapshot(snapshot) {
    itinerary = JSON.parse(snapshot).map(hydrateDay);
    persistItinerary();
    refreshForecasts();
  }

  function clearAllData() {
    itinerary = [];
    geocodeCache.clear();
    forecastStore = {};
    collapsedDays.clear();
    safeRemove(STORAGE_KEY);
    safeRemove(FORECAST_STORE_KEY);
    renderItinerary();
  }

  function sampleTrip() {
    const t = todayStr();
    const lisbon = { lat: 38.7167, lon: -9.1333, resolvedName: "Lisbon, Lisbon District, Portugal", timezone: "Europe/Lisbon" };
    const evora = { lat: 38.5667, lon: -7.9, resolvedName: "Evora, Évora District, Portugal", timezone: "Europe/Lisbon" };
    const seville = { lat: 37.3828, lon: -5.9732, resolvedName: "Seville, Andalusia, Spain", timezone: "Europe/Madrid" };
    const cordoba = { lat: 37.8916, lon: -4.7727, resolvedName: "Córdoba, Andalusia, Spain", timezone: "Europe/Madrid" };
    const granada = { lat: 37.1882, lon: -3.6067, resolvedName: "Granada, Andalusia, Spain", timezone: "Europe/Madrid" };
    const stop = (offset, time, geo) => ({ date: addDays(t, offset), time, location: geo.resolvedName, geo });
    return [
      stop(1, null, lisbon),
      stop(2, "09:00", lisbon),
      stop(2, "13:00", evora),
      stop(2, "18:00", seville),
      stop(3, null, seville),
      stop(4, "08:30", seville),
      stop(4, "12:30", cordoba),
      stop(4, "17:00", granada),
    ];
  }

  // ---------- toasts ----------

  const toastRegion = document.getElementById("toast-region");

  function showToast(message, { actionLabel, onAction, duration } = {}) {
    const toast = document.createElement("div");
    toast.className = "toast";
    const text = document.createElement("span");
    text.textContent = message;
    toast.appendChild(text);
    let timer;
    const dismiss = () => {
      clearTimeout(timer);
      toast.classList.add("is-leaving");
      setTimeout(() => toast.remove(), prefersReducedMotion() ? 0 : 180);
    };
    if (actionLabel) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-action";
      btn.textContent = actionLabel;
      btn.addEventListener("click", () => {
        dismiss();
        onAction();
      });
      toast.appendChild(btn);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", "Dismiss");
    close.innerHTML = iconHtml("xmark");
    close.addEventListener("click", dismiss);
    toast.appendChild(close);

    toastRegion.appendChild(toast);
    while (toastRegion.children.length > 3) toastRegion.firstElementChild.remove();
    const ms = duration || (actionLabel ? 7000 : 4000);
    const start = () => (timer = setTimeout(dismiss, ms));
    toast.addEventListener("mouseenter", () => clearTimeout(timer));
    toast.addEventListener("mouseleave", start);
    toast.addEventListener("focusin", () => clearTimeout(timer));
    toast.addEventListener("focusout", start);
    start();
  }

  // ---------- dialogs ----------

  function setupDialog(id, { onOpen, onClose } = {}) {
    const dialog = document.getElementById(id);
    let returnFocus = null;
    dialog.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => dialog.close()));
    // click on the backdrop (outside the dialog box) closes it
    dialog.addEventListener("click", (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (onClose) onClose();
      // the opener may have been re-rendered or hidden (e.g. the welcome card
      // disappears once a stop exists), so fall back to something visible
      const visible = (el) => el && el.isConnected && el.getClientRects().length > 0;
      const target = [returnFocus, document.getElementById("add-stop-btn")].find(visible) || document.getElementById("main");
      target.focus({ preventScroll: true });
      returnFocus = null;
    });
    return {
      el: dialog,
      open(arg) {
        returnFocus = document.activeElement;
        if (!dialog.open) dialog.showModal();
        if (onOpen) onOpen(arg);
      },
      close: () => dialog.close(),
    };
  }

  // ---------- location autocomplete (ARIA combobox) ----------

  let comboboxCount = 0;

  function attachLocationAutocomplete(input) {
    const listId = `place-suggestions-${++comboboxCount}`;
    const wrap = input.parentElement;
    wrap.classList.add("combobox");
    const list = document.createElement("ul");
    list.id = listId;
    list.className = "combobox-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Suggested places");
    list.hidden = true;
    wrap.appendChild(list);
    const check = document.createElement("span");
    check.className = "combobox-check";
    check.innerHTML = `${iconHtml("circle-check")}<span class="visually-hidden">Place selected</span>`;
    wrap.appendChild(check);

    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", listId);
    input.setAttribute("autocomplete", "off");

    let results = [];
    let active = -1;
    let picked = null;
    let timer = null;
    let seq = 0;

    function close() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
    }

    function render(message) {
      list.innerHTML = "";
      if (message) {
        const li = document.createElement("li");
        li.className = "combobox-empty";
        li.textContent = message;
        list.appendChild(li);
      }
      results.forEach((geo, i) => {
        const li = document.createElement("li");
        li.id = `${listId}-${i}`;
        li.className = "combobox-option";
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === active));
        const [name, ...rest] = geo.resolvedName.split(", ");
        li.innerHTML = `${iconHtml("location-dot")} <span><strong>${escapeHtml(name)}</strong>${
          rest.length ? ` <span class="combobox-sub">${escapeHtml(rest.join(", "))}</span>` : ""
        }</span>`;
        li.addEventListener("mousedown", (e) => e.preventDefault());
        li.addEventListener("click", () => pick(i));
        list.appendChild(li);
      });
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      if (active >= 0) input.setAttribute("aria-activedescendant", `${listId}-${active}`);
      else input.removeAttribute("aria-activedescendant");
    }

    function setActive(i) {
      active = i;
      render();
      list.children[active]?.scrollIntoView({ block: "nearest" });
    }

    function pick(i) {
      const geo = results[i];
      if (!geo) return;
      picked = geo;
      input.value = geo.resolvedName;
      wrap.classList.add("is-picked");
      input.removeAttribute("aria-invalid");
      close();
      input.dispatchEvent(new CustomEvent("place-picked", { detail: geo }));
    }

    async function search(q) {
      const mySeq = ++seq;
      try {
        const found = await searchPlaces(q);
        if (mySeq !== seq || document.activeElement !== input) return;
        results = found;
        active = results.length ? 0 : -1; // Enter picks the top match
        if (results.length) render();
        else render("No matching places. Try another spelling or a nearby town.");
      } catch {
        if (mySeq !== seq) return;
        results = [];
        render("Couldn't search for places. Check your connection and try again.");
      }
    }

    input.addEventListener("input", () => {
      picked = null;
      wrap.classList.remove("is-picked");
      input.removeAttribute("aria-invalid");
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) {
        seq++;
        results = [];
        close();
        return;
      }
      timer = setTimeout(() => search(q), 220);
    });

    input.addEventListener("keydown", (e) => {
      const isOpen = !list.hidden && results.length > 0;
      if (e.key === "ArrowDown" && results.length) {
        e.preventDefault();
        setActive(isOpen ? (active + 1) % results.length : 0);
      } else if (e.key === "ArrowUp" && isOpen) {
        e.preventDefault();
        setActive(active <= 0 ? results.length - 1 : active - 1);
      } else if (e.key === "Enter" && isOpen && active >= 0) {
        e.preventDefault();
        pick(active);
      } else if (e.key === "Escape" && !list.hidden) {
        e.preventDefault(); // don't close the dialog too
        e.stopPropagation();
        close();
      }
    });

    input.addEventListener("blur", () => setTimeout(close, 120));

    return {
      // the geo for the current text, if it came from a suggestion
      getPicked: () => (picked && picked.resolvedName === input.value.trim() ? picked : null),
      setPicked: (geo) => {
        picked = geo;
        wrap.classList.toggle("is-picked", Boolean(geo) && geo.resolvedName === input.value.trim());
      },
      // re-open the suggestions so the user can choose one
      prompt() {
        input.setAttribute("aria-invalid", "true");
        input.focus();
        if (results.length) render();
        else if (input.value.trim().length >= 2) search(input.value.trim());
      },
      reset() {
        picked = null;
        wrap.classList.remove("is-picked");
        input.removeAttribute("aria-invalid");
        results = [];
        seq++;
        close();
      },
    };
  }

  // ---------- manage stops ----------

  let manageDialog;
  let editingWaypointId = null;

  function openManageDialog({ editWaypointId = null } = {}) {
    editingWaypointId = editWaypointId;
    manageDialog.open();
  }

  function renderManageList() {
    const container = document.getElementById("manage-list");
    container.innerHTML = "";

    const steps = [];
    for (const day of sortedItinerary()) for (const w of sortedWaypoints(day)) steps.push({ day, w });

    if (!steps.length) {
      container.innerHTML = `<p class="placeholder-msg">No stops yet.</p>`;
      return;
    }

    let lastDate = null;
    let focusTarget = null;
    for (const { day, w } of steps) {
      if (day.date !== lastDate) {
        lastDate = day.date;
        const h = document.createElement("h3");
        h.className = "manage-date";
        const rel = relativeDayLabel(day.date);
        h.textContent = `${formatDisplayDate(day.date)}${rel ? ` · ${rel}` : ""}`;
        container.appendChild(h);
      }
      const row = w.id === editingWaypointId ? renderManageEditRow(day, w) : renderManageRow(day, w);
      if (w.id === editingWaypointId) focusTarget = row.querySelector("input[type=text]");
      container.appendChild(row);
    }
    if (focusTarget) {
      focusTarget.focus();
      focusTarget.select();
    }
  }

  function renderManageRow(day, w) {
    const row = document.createElement("div");
    row.className = "manage-row";
    if (w.status === "error") row.classList.add("has-error");
    const timeLabel = formatTimeLabel(w.time);
    row.innerHTML = `
      <div class="manage-info">
        <div class="manage-time">${escapeHtml(timeLabel || "Start of day")}</div>
        <div class="manage-place">${escapeHtml(placeName(w))}${
      w.status === "error" && w.errorKind === "not-found" ? ` <span class="manage-error">${iconHtml("triangle-exclamation")} not found</span>` : ""
    }</div>
      </div>`;

    const actions = document.createElement("div");
    actions.className = "manage-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "icon-btn";
    edit.title = "Edit stop";
    edit.setAttribute("aria-label", `Edit ${placeName(w)}`);
    edit.innerHTML = iconHtml("pen");
    edit.addEventListener("click", () => {
      editingWaypointId = w.id;
      renderManageList();
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn icon-btn-danger";
    remove.title = "Remove stop";
    remove.setAttribute("aria-label", `Remove ${placeName(w)}`);
    remove.innerHTML = iconHtml("trash-can");
    remove.addEventListener("click", () => {
      const snapshot = snapshotItinerary();
      // keep focus inside the dialog: move to the next row's remove button
      const allRemoves = [...document.querySelectorAll("#manage-list .icon-btn-danger")];
      const idx = allRemoves.indexOf(remove);
      removeWaypoint(day.id, w.id);
      renderManageList();
      const after = [...document.querySelectorAll("#manage-list .icon-btn-danger")];
      (after[Math.min(idx, after.length - 1)] || document.querySelector("#manage-dialog .modal-close")).focus();
      showToast(`Removed ${shortPlace(w)}`, {
        actionLabel: "Undo",
        onAction: () => {
          restoreSnapshot(snapshot);
          if (manageDialog.el.open) renderManageList();
        },
      });
    });

    actions.append(edit, remove);
    row.appendChild(actions);
    return row;
  }

  function renderManageEditRow(day, w) {
    const form = document.createElement("form");
    form.className = "manage-row manage-edit";
    form.noValidate = true;
    const uid = w.id.replace(/[^a-z0-9]/gi, "").slice(0, 12);
    form.innerHTML = `
      <div class="field">
        <label for="ed-date-${uid}">Date</label>
        <input type="date" id="ed-date-${uid}" required value="${escapeHtml(day.date)}" />
      </div>
      <div class="field">
        <label for="ed-time-${uid}">Time <span class="optional">(optional)</span></label>
        <input type="time" id="ed-time-${uid}" value="${escapeHtml(w.time || "")}" />
      </div>
      <div class="field field-grow">
        <label for="ed-loc-${uid}">Location</label>
        <input type="text" id="ed-loc-${uid}" required value="${escapeHtml(placeName(w))}" />
      </div>
      <p class="feedback error" role="alert" hidden></p>
      <div class="manage-edit-actions">
        <button type="button" class="btn btn-secondary btn-small" data-cancel>Cancel</button>
        <button type="submit" class="btn btn-primary btn-small">Save</button>
      </div>`;

    const dateInput = form.querySelector('input[type="date"]');
    const timeInput = form.querySelector('input[type="time"]');
    const locInput = form.querySelector('input[type="text"]');
    const errorEl = form.querySelector(".feedback");
    dateInput.min = todayStr();
    const ac = attachLocationAutocomplete(locInput);
    if (w.geo) ac.setPicked(w.geo);

    const finish = () => {
      editingWaypointId = null;
      renderManageList();
      const btn = [...document.querySelectorAll("#manage-list .icon-btn")].find(
        (b) => b.getAttribute("aria-label") === `Edit ${placeName(w)}`
      );
      if (btn) btn.focus();
    };

    form.querySelector("[data-cancel]").addEventListener("click", finish);
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        finish();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const date = dateInput.value;
      const location = locInput.value.trim();
      if (!date || !location) {
        errorEl.textContent = !date ? "Pick a date." : "Enter a location.";
        errorEl.hidden = false;
        return;
      }
      const geo = ac.getPicked();
      const unchangedPlace = Boolean(w.geo) && location === placeName(w);
      if (!unchangedPlace && !geo) {
        errorEl.textContent = "Choose a place from the suggestions.";
        errorEl.hidden = false;
        ac.prompt();
        return;
      }
      updateWaypoint(day.id, w.id, {
        date,
        time: timeInput.value || null,
        location: unchangedPlace ? w.location : location,
        geo: unchangedPlace ? w.geo : geo,
      });
      showToast(`Updated ${location.split(",")[0]}`);
      finish();
    });
    return form;
  }

  // ---------- menu ----------

  function setupMenu(button, menu) {
    const items = () => [...menu.querySelectorAll(".menu-item:not(:disabled)")];
    const open = () => {
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      items()[0]?.focus();
    };
    const close = ({ restoreFocus = true } = {}) => {
      if (menu.hidden) return;
      menu.hidden = true;
      button.setAttribute("aria-expanded", "false");
      if (restoreFocus) button.focus();
    };
    button.addEventListener("click", () => (menu.hidden ? open() : close()));
    button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" && menu.hidden) {
        e.preventDefault();
        open();
      }
    });
    menu.addEventListener("keydown", (e) => {
      const list = items();
      const idx = list.indexOf(document.activeElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(idx + 1) % list.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(idx - 1 + list.length) % list.length].focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0].focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        close({ restoreFocus: false });
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close({ restoreFocus: false });
    });
    return { close };
  }

  // ---------- theme & units ----------

  const systemLight = window.matchMedia("(prefers-color-scheme: light)");

  function themeChoice() {
    const stored = safeGet(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  }

  function applyTheme() {
    const choice = themeChoice();
    const theme = choice === "system" ? (systemLight.matches ? "light" : "dark") : choice;
    document.documentElement.setAttribute("data-theme", theme);
    document.querySelectorAll("[data-theme-choice]").forEach((el) => {
      el.setAttribute("aria-checked", String(el.dataset.themeChoice === choice));
    });
  }

  function setThemeChoice(choice) {
    if (choice === "system") safeRemove(THEME_KEY);
    else safeSet(THEME_KEY, choice);
    applyTheme();
  }

  function applyUnitsUI() {
    document.querySelectorAll("[data-units-choice]").forEach((el) => {
      el.setAttribute("aria-checked", String(el.dataset.unitsChoice === units));
    });
  }

  function setUnits(next) {
    units = next;
    safeSet(UNITS_KEY, next);
    applyUnitsUI();
    renderItinerary();
  }

  // ---------- initial view ----------

  function pickInitiallyExpandedDay() {
    const upcoming = sortedItinerary().filter((d) => classifyDate(d.date) === "forecastable");
    return upcoming[0] || null;
  }

  function scrollToDay(day) {
    if (!day) return;
    requestAnimationFrame(() => {
      const el = document.querySelector(`.entry-card[data-day-id="${CSS.escape(day.id)}"]`);
      if (!el || el === listEl.firstElementChild) return;
      el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    });
  }

  function handleIncomingShareLink(sharedDialog) {
    const imp = location.hash.match(/^#import=([\s\S]+)$/);
    if (imp) {
      history.replaceState(null, "", location.pathname + location.search);
      handleImportLink(imp[1]);
      return;
    }
    const m = location.hash.match(/^#trip=([A-Za-z0-9_-]+)$/);
    if (!m) return;
    history.replaceState(null, "", location.pathname + location.search);
    let stops;
    try {
      stops = decodeTrip(m[1]);
    } catch (err) {
      console.error(err);
      showToast("That share link couldn't be opened. It may be incomplete.");
      return;
    }
    const days = new Set(stops.map((s) => s.date)).size;
    const summary = `${stops.length} stop${stops.length === 1 ? "" : "s"} across ${days} day${days === 1 ? "" : "s"}`;

    if (!itinerary.length) {
      addStops(stops, { expand: "first" });
      showToast(`Opened shared trip: ${summary}.`);
      scrollToDay(pickInitiallyExpandedDay());
      return;
    }
    sharedDialog.pending = stops;
    document.getElementById("shared-trip-summary").textContent = `This link contains a trip with ${summary}.`;
    sharedDialog.open();
  }

  // ---------- running late ----------
  //
  // Pushes back one stop and every later timed stop on the same day. Untimed
  // stops ("from the start of the day") don't move, later days don't move, and
  // nothing goes past 23:59.

  const LAST_MINUTE = 23 * 60 + 59;
  let delayDialog; // set up in init

  function formatDuration(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  // Timed stops of a day in order; these are the ones a delay can move.
  function timedStops(day) {
    return sortedWaypoints(day).filter((w) => w.time);
  }

  // On today, the stop you're late for is the first one still ahead of you.
  function defaultDelayStart(day) {
    const stops = timedStops(day);
    if (day.date === todayStr()) {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      return stops.find((w) => timeToMinutes(w.time) > nowMin) || stops[stops.length - 1];
    }
    return stops[0];
  }

  // [{ w, from, to, capped }] for the stops a delay would move.
  function planDelay(day, fromId, delayMin) {
    const stops = timedStops(day);
    const start = stops.findIndex((w) => w.id === fromId);
    if (start < 0 || !(delayMin > 0)) return [];
    return stops.slice(start).map((w) => {
      const from = timeToMinutes(w.time);
      const wanted = from + delayMin;
      return { w, from, to: Math.min(wanted, LAST_MINUTE), capped: wanted > LAST_MINUTE, wanted };
    });
  }

  function applyDelay(day, plan, delayMin) {
    if (!plan.length) return;
    const snapshot = snapshotItinerary();
    plan.forEach(({ w, to }) => (w.time = minutesToTime(to)));
    persistItinerary();
    refreshForecasts();
    showToast(`Pushed back ${countLabel(plan.length, "stop")} by ${formatDuration(delayMin)}.`, {
      actionLabel: "Undo",
      onAction: () => restoreSnapshot(snapshot),
    });
  }

  function openDelayDialog(day) {
    const stops = timedStops(day);
    if (!stops.length) return;
    const fromList = document.getElementById("delay-from");
    const byChips = document.querySelectorAll('#delay-form input[name="delay-by"]');
    const arrivalInput = document.getElementById("delay-arrival");
    const arrivalLabel = document.getElementById("delay-arrival-label");
    const previewEl = document.getElementById("delay-preview");
    const noteEl = document.getElementById("delay-note");
    const errorEl = document.getElementById("delay-error");
    const applyBtn = document.getElementById("delay-apply-btn");

    document.getElementById("delay-day").textContent = formatDisplayDate(day.date);
    const start = defaultDelayStart(day);
    fromList.innerHTML = stops
      .map(
        (w) => `<label class="delay-stop"><input type="radio" name="delay-from" value="${escapeHtml(w.id)}"${
          w === start ? " checked" : ""
        } /> <span class="delay-stop-time">${escapeHtml(formatTimeLabel(w.time))}</span> ${escapeHtml(shortPlace(w))}</label>`
      )
      .join("");
    byChips.forEach((c) => (c.checked = false));
    arrivalInput.value = "";
    errorEl.textContent = "";

    const selectedStop = () => {
      const id = fromList.querySelector("input:checked")?.value;
      return stops.find((w) => w.id === id) || start;
    };

    // delay in minutes from the chips or the "new arrival" time, or null
    const currentDelay = () => {
      const chip = [...byChips].find((c) => c.checked);
      if (chip) return Number(chip.value);
      if (!arrivalInput.value) return null;
      return timeToMinutes(arrivalInput.value) - timeToMinutes(selectedStop().time);
    };

    const update = () => {
      const stop = selectedStop();
      arrivalLabel.textContent = `Or new arrival at ${shortPlace(stop)}`;
      arrivalInput.min = stop.time;
      const delay = currentDelay();
      errorEl.textContent = "";
      if (delay === null) {
        previewEl.innerHTML = `<li class="delay-empty">Choose how late you are.</li>`;
        noteEl.textContent = "";
        applyBtn.disabled = true;
        applyBtn.textContent = "Push back";
        return;
      }
      if (delay <= 0) {
        previewEl.innerHTML = "";
        noteEl.textContent = "";
        errorEl.textContent = `Pick a time after ${formatTimeLabel(stop.time)}, the planned arrival.`;
        applyBtn.disabled = true;
        return;
      }
      const plan = planDelay(day, stop.id, delay);
      previewEl.innerHTML = plan
        .map(
          ({ w, from, to, capped, wanted }) => `<li${capped ? ' class="is-capped"' : ""}>
            <span class="delay-place">${escapeHtml(shortPlace(w))}</span>
            <span class="delay-times">${escapeHtml(formatMinutes(from))} ${iconHtml("arrow-right", "route-label-arrow")} <strong>${escapeHtml(
              formatMinutes(to)
            )}</strong>${capped ? ` <span class="delay-capped">capped, would be ${escapeHtml(formatMinutes(wanted - 24 * 60))} next day</span>` : ""}</span>
          </li>`
        )
        .join("");
      const cappedCount = plan.filter((p) => p.capped).length;
      noteEl.textContent = cappedCount
        ? `Stops can't move past midnight, so ${cappedCount === 1 ? "1 stop is" : `${cappedCount} stops are`} kept at ${formatMinutes(LAST_MINUTE)}. Later days stay as planned.`
        : "Later days stay as planned.";
      applyBtn.disabled = false;
      applyBtn.textContent = `Push back ${countLabel(plan.length, "stop")}`;
    };

    fromList.onchange = update;
    byChips.forEach((c) => (c.onchange = () => {
      arrivalInput.value = "";
      update();
    }));
    arrivalInput.oninput = () => {
      byChips.forEach((c) => (c.checked = false));
      update();
    };

    document.getElementById("delay-form").onsubmit = (e) => {
      e.preventDefault();
      const delay = currentDelay();
      const plan = delay > 0 ? planDelay(day, selectedStop().id, delay) : [];
      if (!plan.length) return;
      delayDialog.close();
      applyDelay(day, plan, delay);
    };

    update();
    delayDialog.open();
    fromList.querySelector("input:checked")?.focus();
  }

  // ---------- import review ----------

  let importDialog; // set up in init

  function countLabel(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
  }

  // Shows only the rows that need a decision, plus a list of the places that
  // matched automatically. Resolves to { mode: "add"|"replace", stops } or null
  // if the user cancels.
  function openImportReview({ items, skipped = [], source }) {
    const review = items.filter((i) => i.result.status !== "matched");
    const matched = items.filter((i) => i.result.status === "matched");
    const reviewEl = document.getElementById("import-review");
    const errorEl = document.getElementById("import-error");
    const addBtn = document.getElementById("import-add-btn");
    const replaceBtn = document.getElementById("import-replace-btn");
    const matchedEl = document.getElementById("import-matched");

    document.getElementById("import-title").textContent = review.length ? "Check imported places" : "Open trip from link?";
    const days = new Set(items.map((i) => i.stop.date)).size;
    document.getElementById("import-summary").textContent = [
      `${countLabel(items.length, "stop")} across ${countLabel(days, "day")}.`,
      review.length ? `${review.length === 1 ? "1 place needs" : `${review.length} places need`} your choice.` : "",
      skipped.length ? `${countLabel(skipped.length, "row")} skipped (past or invalid dates, times or places).` : "",
    ]
      .filter(Boolean)
      .join(" ");

    errorEl.textContent = "";
    reviewEl.innerHTML = "";
    const choices = review.map((item, idx) => {
      const { stop, result } = item;
      const fs = document.createElement("fieldset");
      fs.className = "import-row";
      const when = `${formatDisplayDate(stop.date)}${stop.time ? ` · ${formatTimeLabel(stop.time)}` : ""}`;
      const note =
        result.status === "ambiguous"
          ? "Several places match. Which one do you mean?"
          : result.status === "error"
            ? "We couldn't look this place up. Search for it below, or skip it."
            : "We couldn't find this place. Search for it below, or skip it.";
      fs.innerHTML = `
        <legend><span class="import-when">${escapeHtml(when)}</span> “${escapeHtml(stop.location)}”</legend>
        <p class="import-note">${escapeHtml(note)}</p>
        ${(result.candidates || [])
          .map((g, k) => {
            const [name, ...rest] = g.resolvedName.split(", ");
            return `<label class="import-option"><input type="radio" name="imp-${idx}" value="c${k}" />
              <span><strong>${escapeHtml(name)}</strong> <span class="combobox-sub">${escapeHtml(rest.join(", "))}</span></span></label>`;
          })
          .join("")}
        <div class="import-option import-other">
          <input type="radio" name="imp-${idx}" value="other" aria-label="Another place" />
          <div class="field field-grow">
            <label for="imp-${idx}-search">${result.candidates && result.candidates.length ? "Another place" : "Search for the place"}</label>
            <input type="text" id="imp-${idx}-search" placeholder="Search for a place" />
          </div>
        </div>
        <label class="import-option import-skip"><input type="radio" name="imp-${idx}" value="skip" /> Skip this stop</label>`;
      reviewEl.appendChild(fs);
      const search = fs.querySelector(`#imp-${idx}-search`);
      const ac = attachLocationAutocomplete(search);
      const otherRadio = fs.querySelector('input[value="other"]');
      search.addEventListener("focus", () => (otherRadio.checked = true));
      search.addEventListener("place-picked", () => (otherRadio.checked = true));
      return { item, fs, ac };
    });

    matchedEl.hidden = matched.length === 0;
    matchedEl.open = review.length === 0;
    document.getElementById("import-matched-label").textContent = review.length
      ? `${countLabel(matched.length, "place")} matched automatically`
      : `${countLabel(matched.length, "place")}`;
    document.getElementById("import-matched-list").innerHTML = matched
      .map(({ stop, result }) => {
        const same = normalize(result.geo.resolvedName) === normalize(stop.location);
        return `<li><span class="import-when">${escapeHtml(formatDisplayDate(stop.date))}${
          stop.time ? ` · ${escapeHtml(formatTimeLabel(stop.time))}` : ""
        }</span> ${same ? "" : `${escapeHtml(stop.location)} ${iconHtml("arrow-right", "route-label-arrow")} `}<strong>${escapeHtml(
          result.geo.resolvedName
        )}</strong></li>`;
      })
      .join("");

    const hasTrip = itinerary.length > 0;
    if (source === "link") {
      addBtn.hidden = !hasTrip;
      addBtn.textContent = "Add to my trip";
      addBtn.className = "btn btn-secondary";
      replaceBtn.hidden = false;
      replaceBtn.textContent = hasTrip ? "Replace my trip" : "Create trip";
    } else {
      addBtn.hidden = false;
      addBtn.textContent = "Add stops";
      addBtn.className = "btn btn-primary";
      replaceBtn.hidden = true;
    }

    return new Promise((resolve) => {
      const form = document.getElementById("import-form");
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        form.removeEventListener("submit", onSubmit);
        importDialog.el.removeEventListener("close", onClose);
        resolve(value);
      };
      const onClose = () => finish(null);
      const onSubmit = (e) => {
        e.preventDefault();
        const stops = matched.map(({ stop, result }) => importedStop(stop, result.geo));
        for (const { item, fs, ac } of choices) {
          const choice = fs.querySelector("input[type=radio]:checked");
          const fail = (msg, focusEl) => {
            errorEl.textContent = msg;
            (focusEl || fs.querySelector("input")).focus();
          };
          if (!choice) return fail(`Choose a place for “${item.stop.location}”, or skip it.`);
          if (choice.value === "skip") continue;
          if (choice.value === "other") {
            const geo = ac.getPicked();
            if (!geo) return fail(`Pick a place from the suggestions for “${item.stop.location}”.`, fs.querySelector("input[type=text]"));
            stops.push(importedStop(item.stop, geo));
          } else {
            stops.push(importedStop(item.stop, item.result.candidates[Number(choice.value.slice(1))]));
          }
        }
        const mode = (e.submitter && e.submitter.value) || (replaceBtn.hidden ? "add" : "replace");
        finish({ mode, stops });
        importDialog.close();
      };
      form.addEventListener("submit", onSubmit);
      importDialog.el.addEventListener("close", onClose);
      importDialog.open();
      if (choices.length) choices[0].fs.querySelector("input").focus();
    });
  }

  // Adds or replaces with imported stops, with undo for a replaced trip.
  function applyImport({ mode, stops }) {
    if (!stops.length) return;
    if (mode === "replace" && itinerary.length) {
      const snapshot = snapshotItinerary();
      itinerary = [];
      collapsedDays.clear();
      addStops(stops, { expand: "first" });
      showToast(`Replaced your trip with ${countLabel(stops.length, "stop")}.`, {
        actionLabel: "Undo",
        onAction: () => restoreSnapshot(snapshot),
      });
    } else {
      const wasEmpty = !itinerary.length;
      addStops(stops, { expand: "first" });
      showToast(wasEmpty ? `Created your trip with ${countLabel(stops.length, "stop")}.` : `Added ${countLabel(stops.length, "stop")}.`);
    }
    scrollToDay(pickInitiallyExpandedDay());
  }

  // #import=<url-encoded CSV>: the agent-friendly link format (see /llms.txt).
  async function handleImportLink(raw) {
    let text;
    try {
      // tolerate "+" for spaces (form-style encoding); dates, times and place names never contain "+"
      text = decodeURIComponent(raw.replace(/\+/g, " "));
    } catch {
      showToast("That trip link couldn't be read. It may be incomplete.");
      return;
    }
    const { stops, skipped } = parseCSV(text);
    if (!stops.length) {
      showToast("That trip link has no upcoming stops we could read.");
      return;
    }
    if (stops.length > IMPORT_MAX_ROWS) {
      showToast(`That trip link has too many stops (the limit is ${IMPORT_MAX_ROWS}).`);
      return;
    }
    announce("Looking up the places in this trip link");
    const items = await resolveImportStops(stops);
    const clear = items.every((i) => i.result.status === "matched");
    if (clear && !itinerary.length) {
      applyImport({ mode: "replace", stops: items.map((i) => importedStop(i.stop, i.result.geo)) });
      if (skipped.length) showToast(`${countLabel(skipped.length, "row")} in the link couldn't be used (past or invalid).`);
      return;
    }
    const choice = await openImportReview({ items, skipped, source: "link" });
    if (choice) applyImport(choice);
  }

  // ---------- wiring ----------

  function init() {
    itinerary = loadItinerary();
    const firstOpen = pickInitiallyExpandedDay();
    itinerary.forEach((day) => {
      if (!firstOpen || day.id !== firstOpen.id) collapsedDays.add(day.id);
    });

    // --- add stop dialog ---
    const form = document.getElementById("entry-form");
    const dateInput = document.getElementById("entry-date");
    const timeInput = document.getElementById("entry-time");
    const locationInput = document.getElementById("entry-location");
    const entryFeedback = document.getElementById("entry-feedback");
    const csvFeedback = document.getElementById("csv-feedback");
    const locationAc = attachLocationAutocomplete(locationInput);

    function renderDateStops() {
      const box = document.getElementById("date-stops");
      const day = itinerary.find((d) => d.date === dateInput.value);
      if (!day) {
        box.hidden = true;
        return;
      }
      document.getElementById("date-stops-title").textContent = `Already on ${formatDisplayDate(day.date)}:`;
      document.getElementById("date-stops-list").innerHTML = sortedWaypoints(day)
        .map(
          (w) =>
            `<li><span class="date-stops-time">${escapeHtml(formatTimeLabel(w.time) || "Start of day")}</span> ${escapeHtml(
              placeName(w)
            )}</li>`
        )
        .join("");
      box.hidden = false;
    }

    let resetPastePanel = () => {}; // set up with the CSV paste panel below
    const addDialog = setupDialog("add-stop-dialog", {
      // date/time prefill the form (from a day's "Add stop" or "Add another
      // day"); opening without them starts from an empty form.
      onOpen: ({ date = "", time = "" } = {}) => {
        dateInput.min = todayStr();
        dateInput.value = date;
        timeInput.value = time || "";
        locationInput.value = "";
        entryFeedback.textContent = "";
        csvFeedback.innerHTML = "";
        resetPastePanel();
        renderDateStops();
        (date ? locationInput : dateInput).focus();
      },
      onClose: () => locationAc.reset(),
    });
    openAddStop = (prefill) => addDialog.open(prefill);
    const openAdd = () => openAddStop();
    document.getElementById("add-stop-btn").addEventListener("click", openAdd);
    document.getElementById("welcome-add-btn").addEventListener("click", openAdd);
    dateInput.addEventListener("change", renderDateStops);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const date = dateInput.value;
      const time = timeInput.value || null;
      const location = locationInput.value.trim();
      if (!date || !location) {
        entryFeedback.className = "feedback error";
        entryFeedback.textContent = !date ? "Pick a date for this stop." : "Enter a location.";
        (!date ? dateInput : locationInput).focus();
        return;
      }
      if (date < todayStr()) {
        entryFeedback.className = "feedback error";
        entryFeedback.textContent = "That date has already passed.";
        dateInput.focus();
        return;
      }
      const geo = locationAc.getPicked();
      if (!geo) {
        entryFeedback.className = "feedback error";
        entryFeedback.textContent = "Choose a place from the suggestions so we know exactly where you mean.";
        locationAc.prompt();
        return;
      }
      addStops([{ date, time, location: geo.resolvedName, geo }]);
      entryFeedback.className = "feedback success";
      entryFeedback.innerHTML = `${iconHtml("circle-check")} Added ${escapeHtml(location.split(",")[0])} on ${escapeHtml(
        formatDisplayDate(date)
      )}. Add another stop or close this window.`;
      // keep the date and suggest a time 30 min later, so building a
      // multi-stop day is quick
      timeInput.value = time ? minutesToTime(Math.min(timeToMinutes(time) + 30, 23 * 60 + 59)) : "";
      locationInput.value = "";
      locationAc.reset();
      renderDateStops();
      locationInput.focus();
    });

    // --- CSV import ---
    const csvFileInput = document.getElementById("csv-file");
    const templateLink = document.getElementById("csv-template-link");
    templateLink.addEventListener("click", () => {
      templateLink.href = URL.createObjectURL(new Blob([buildCsvTemplate()], { type: "text/csv" }));
    });

    // Shared by file upload and pasted text. Places are looked up first; any
    // that aren't clear-cut go through the review dialog. Returns true if any
    // stops were added.
    let importBusy = false;
    async function importCsvText(text) {
      if (importBusy) return false;
      const { stops, skipped } = parseCSV(text);
      const skippedHtml = skipped.length
        ? `<details class="csv-skipped"${stops.length ? "" : " open"}><summary>${skipped.length} row${
            skipped.length === 1 ? "" : "s"
          } skipped</summary><ul>${skipped
            .slice(0, 20)
            .map((s) => `<li>Line ${s.lineNo}: ${escapeHtml(s.reason)}</li>`)
            .join("")}${skipped.length > 20 ? `<li>…and ${skipped.length - 20} more</li>` : ""}</ul></details>`
        : "";
      if (!stops.length) {
        csvFeedback.className = "feedback error";
        csvFeedback.innerHTML = `No stops could be imported. Expected rows like <code>29/08/2026,14:00,Paris</code>.${skippedHtml}`;
        return false;
      }
      if (stops.length > IMPORT_MAX_ROWS) {
        csvFeedback.className = "feedback error";
        csvFeedback.textContent = `That's ${stops.length} stops; the limit for one import is ${IMPORT_MAX_ROWS}.`;
        return false;
      }

      importBusy = true;
      csvFeedback.className = "feedback";
      csvFeedback.innerHTML = `${iconHtml("spinner", "fa-spin-pulse")} Looking up ${countLabel(
        new Set(stops.map((s) => normalize(s.location))).size,
        "place"
      )}…`;
      let finalStops;
      try {
        const items = await resolveImportStops(stops);
        if (items.every((i) => i.result.status === "matched")) {
          finalStops = items.map((i) => importedStop(i.stop, i.result.geo));
        } else {
          const choice = await openImportReview({ items, source: "csv" });
          if (!choice) {
            csvFeedback.className = "feedback";
            csvFeedback.textContent = "Import cancelled. Nothing was added.";
            return false;
          }
          finalStops = choice.stops;
        }
      } finally {
        importBusy = false;
      }
      if (!finalStops.length) {
        csvFeedback.className = "feedback";
        csvFeedback.textContent = "All stops were skipped. Nothing was added.";
        return false;
      }

      const dayCount = new Set(finalStops.map((p) => p.date)).size;
      addStops(finalStops, { expand: "first" });
      const msg = `Imported ${countLabel(finalStops.length, "stop")} across ${countLabel(dayCount, "day")}.`;
      if (skipped.length) {
        csvFeedback.className = "feedback warn";
        csvFeedback.innerHTML = `${iconHtml("circle-check")} ${msg}${skippedHtml}`;
      } else {
        addDialog.close();
        showToast(msg);
      }
      return true;
    }

    csvFileInput.addEventListener("change", async () => {
      const file = csvFileInput.files[0];
      if (!file) return;
      try {
        await importCsvText(await file.text());
      } catch (err) {
        console.error(err);
        csvFeedback.className = "feedback error";
        csvFeedback.textContent = "Couldn't read that file. Is it a plain-text CSV?";
      } finally {
        csvFileInput.value = "";
      }
    });

    const pasteToggle = document.getElementById("csv-paste-toggle");
    const pastePanel = document.getElementById("csv-paste-panel");
    const pasteText = document.getElementById("csv-paste-text");
    const setPasteOpen = (open) => {
      pastePanel.hidden = !open;
      pasteToggle.setAttribute("aria-expanded", String(open));
      if (open) pasteText.focus();
    };
    resetPastePanel = () => {
      pasteText.value = "";
      setPasteOpen(false);
    };
    pasteToggle.addEventListener("click", () => setPasteOpen(pastePanel.hidden));
    document.getElementById("csv-paste-cancel").addEventListener("click", () => {
      resetPastePanel();
      pasteToggle.focus();
    });
    pastePanel.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!pasteText.value.trim()) {
        csvFeedback.className = "feedback error";
        csvFeedback.textContent = "Paste some rows first.";
        pasteText.focus();
        return;
      }
      if (await importCsvText(pasteText.value)) pasteText.value = "";
    });
    pasteText.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        pastePanel.requestSubmit();
      }
    });

    document.getElementById("welcome-sample-btn").addEventListener("click", () => {
      const added = addStops(sampleTrip(), { expand: "first" });
      showToast("Loaded a sample road trip through Portugal and Spain.", {
        actionLabel: "Remove",
        onAction: clearAllData,
      });
      document.querySelector(`[data-focus-key="toggle:${added[0].day.id}"]`)?.focus();
    });

    // --- clear ---
    const clearDialog = setupDialog("clear-dialog");
    document.getElementById("clear-confirm-btn").addEventListener("click", () => {
      const snapshot = snapshotItinerary();
      clearAllData();
      clearDialog.close();
      showToast("Cleared your itinerary.", { actionLabel: "Undo", onAction: () => restoreSnapshot(snapshot) });
    });

    // --- manage ---
    manageDialog = setupDialog("manage-dialog", {
      onOpen: renderManageList,
      onClose: () => (editingWaypointId = null),
    });

    // --- share ---
    const shareUrlInput = document.getElementById("share-url");
    const shareNativeBtn = document.getElementById("share-native-btn");
    shareNativeBtn.hidden = !navigator.share;
    const shareDialog = setupDialog("share-dialog", {
      onOpen: () => {
        shareUrlInput.value = shareUrl();
        shareUrlInput.focus();
        shareUrlInput.select();
      },
    });
    const openShare = () => shareDialog.open();
    document.getElementById("share-btn").addEventListener("click", openShare);
    document.getElementById("share-copy-btn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(shareUrlInput.value);
      } catch {
        shareUrlInput.select();
        document.execCommand("copy");
      }
      shareDialog.close();
      showToast("Link copied to clipboard.");
    });
    shareNativeBtn.addEventListener("click", async () => {
      try {
        await navigator.share({ title: "My trip forecast", url: shareUrlInput.value });
        shareDialog.close();
      } catch {
        /* user cancelled */
      }
    });

    delayDialog = setupDialog("delay-dialog");

    importDialog = setupDialog("import-dialog", {
      onClose: () => (document.getElementById("import-review").innerHTML = ""),
    });

    const sharedDialog = setupDialog("shared-trip-dialog", {
      onClose: () => (sharedDialog.pending = null),
    });
    document.getElementById("shared-replace-btn").addEventListener("click", () => {
      const stops = sharedDialog.pending;
      const snapshot = snapshotItinerary();
      sharedDialog.close();
      itinerary = [];
      collapsedDays.clear();
      addStops(stops, { expand: "first" });
      showToast("Replaced your trip with the shared one.", { actionLabel: "Undo", onAction: () => restoreSnapshot(snapshot) });
    });
    document.getElementById("shared-merge-btn").addEventListener("click", () => {
      const stops = sharedDialog.pending;
      sharedDialog.close();
      const existing = new Set(
        itinerary.flatMap((d) => d.waypoints.map((w) => `${d.date}|${w.time || ""}|${normalize(placeName(w))}`))
      );
      const fresh = stops.filter((s) => !existing.has(`${s.date}|${s.time || ""}|${normalize(s.location)}`));
      if (fresh.length) addStops(fresh);
      showToast(fresh.length ? `Added ${fresh.length} stop${fresh.length === 1 ? "" : "s"} from the shared trip.` : "You already have all of those stops.");
    });

    // --- menu ---
    const menu = setupMenu(document.getElementById("menu-btn"), document.getElementById("app-menu"));
    document.getElementById("app-menu").addEventListener("click", (e) => {
      const item = e.target.closest(".menu-item");
      if (!item || item.disabled) return;
      if (item.dataset.themeChoice) return setThemeChoice(item.dataset.themeChoice);
      if (item.dataset.unitsChoice) return setUnits(item.dataset.unitsChoice);
      menu.close(); // focus returns to the menu button, so dialogs can restore it on close
      switch (item.dataset.action) {
        case "manage":
          openManageDialog();
          break;
        case "share":
          openShare();
          break;
        case "refresh":
          refreshForecasts({ force: true });
          announce("Refreshing forecasts");
          break;
        case "clear":
          clearDialog.open();
          break;
      }
    });

    applyTheme();
    systemLight.addEventListener("change", applyTheme);
    applyUnitsUI();

    // --- keep things fresh ---
    setInterval(() => {
      document.querySelectorAll("time[data-fetched-at]").forEach((el) => {
        el.textContent = formatRelativeTime(Number(el.dataset.fetchedAt));
      });
    }, 60000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && itinerary.length) refreshForecasts();
    });
    window.addEventListener("online", () => itinerary.length && refreshForecasts());
    window.addEventListener("hashchange", () => handleIncomingShareLink(sharedDialog));

    refreshForecasts();
    handleIncomingShareLink(sharedDialog);
    scrollToDay(firstOpen);

    if ("serviceWorker" in navigator && location.protocol === "https:") {
      navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker failed", err));
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
