(() => {
  "use strict";

  const STORAGE_KEY = "weather-on-the-go-itinerary-v2";
  const MAX_FORECAST_DAYS = 16; // Open-Meteo supports forecast_days 0-16 (today + 15)
  const DEFAULT_WAYPOINT_MINUTES = 12 * 60; // noon, used when a stop has no time set

  // icon names are Font Awesome Free solid icon classes (without the "fa-" prefix)
  const WEATHER_CODES = {
    0: ["Clear sky", "sun"],
    1: ["Mainly clear", "cloud-sun"],
    2: ["Partly cloudy", "cloud-sun"],
    3: ["Overcast", "cloud"],
    45: ["Fog", "smog"],
    48: ["Rime fog", "smog"],
    51: ["Light drizzle", "cloud-sun-rain"],
    53: ["Moderate drizzle", "cloud-sun-rain"],
    55: ["Dense drizzle", "cloud-sun-rain"],
    56: ["Light freezing drizzle", "cloud-rain"],
    57: ["Dense freezing drizzle", "cloud-rain"],
    61: ["Slight rain", "cloud-rain"],
    63: ["Moderate rain", "cloud-rain"],
    65: ["Heavy rain", "cloud-rain"],
    66: ["Light freezing rain", "cloud-rain"],
    67: ["Heavy freezing rain", "cloud-rain"],
    71: ["Slight snow", "snowflake"],
    73: ["Moderate snow", "snowflake"],
    75: ["Heavy snow", "snowflake"],
    77: ["Snow grains", "snowflake"],
    80: ["Slight rain showers", "cloud-sun-rain"],
    81: ["Moderate rain showers", "cloud-sun-rain"],
    82: ["Violent rain showers", "cloud-bolt"],
    85: ["Slight snow showers", "snowflake"],
    86: ["Heavy snow showers", "snowflake"],
    95: ["Thunderstorm", "cloud-bolt"],
    96: ["Thunderstorm w/ hail", "cloud-bolt"],
    99: ["Severe thunderstorm", "cloud-bolt"],
  };

  function weatherInfo(code) {
    return WEATHER_CODES[code] || ["Unknown", "circle-question"];
  }

  function iconHtml(name, extraClass) {
    return `<i class="fa-solid fa-${name}${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true"></i>`;
  }

  // ---------- date/time helpers (all local-time, no UTC shifting) ----------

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

  function maxForecastDateStr() {
    const d = new Date();
    d.setDate(d.getDate() + MAX_FORECAST_DAYS - 1);
    return formatDate(d);
  }

  function classifyDate(dateStr) {
    const today = todayStr();
    const maxDate = maxForecastDateStr();
    if (dateStr < today) return "past";
    if (dateStr > maxDate) return "out-of-range";
    return "forecastable";
  }

  function formatDisplayDate(dateStr) {
    const d = parseLocalDate(dateStr);
    const weekday = d.toLocaleDateString(undefined, { weekday: "short" });
    const rest = d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    return { weekday, rest };
  }

  function formatHourIndex(hourIndex) {
    const suffix = hourIndex >= 12 ? "PM" : "AM";
    let h12 = hourIndex % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}${suffix}`;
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

  function formatTimeLabel(t) {
    if (!t) return null;
    const mins = timeToMinutes(t);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const suffix = h >= 12 ? "PM" : "AM";
    let h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
  }

  function parseFlexibleDate(str) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    // dd/mm/yyyy
    const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) {
      const [, dd, mm, yyyy] = m;
      const day = Number(dd);
      const month = Number(mm);
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
    }
    return null;
  }

  function parseFlexibleTime(str) {
    if (!str) return null;
    const s = str.trim();
    if (!s) return null;
    let m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const h = Number(m[1]);
      const mm = Number(m[2]);
      if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) {
        return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      }
      return null;
    }
    m = s.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
    if (m) {
      let h = Number(m[1]) % 12;
      const mm = Number(m[2]);
      if (/pm/i.test(m[3])) h += 12;
      return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
    return null;
  }

  // ---------- state ----------

  /**
   * itinerary: Array<Day>
   * Day: { id, date, waypoints: Array<Waypoint>, status }
   * Waypoint: { id, time: 'HH:MM'|null, location, geo, forecast, status, error }
   */
  let itinerary = [];
  const collapsedDays = new Set(); // day ids collapsed by the user
  const geocodeCache = new Map(); // location(lowercased) -> geo result
  const forecastCache = new Map(); // `${lat},${lon},${date}` -> forecast data

  // ---------- persistence ----------

  function loadItinerary() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(hydrateDay) : [];
    } catch (err) {
      console.error("Failed to load itinerary from storage", err);
      return [];
    }
  }

  function hydrateDay(d) {
    return {
      id: d.id,
      date: d.date,
      status: "idle",
      waypoints: (d.waypoints || []).map((w) => ({
        id: w.id,
        time: w.time || null,
        location: w.location,
        geo: w.geo || null,
        forecast: null,
        status: "idle",
        error: "",
      })),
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

  function persistItinerary() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(itinerary.map(serializeDay)));
  }

  function newId() {
    return (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random()}`;
  }

  // ---------- API calls ----------

  // Open-Meteo's geocoder only matches bare place names — it can't handle
  // postal codes or street addresses mixed into the query. Build a list of
  // progressively-simplified candidate queries to retry against.
  // Open-Meteo's place index doesn't recognize common country abbreviations
  // (e.g. "UK" fails outright, and worse, matching it bare can silently hit
  // an unrelated village literally named "Uk" in Russia) — expand the ones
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

  function buildGeocodeCandidates(raw) {
    const candidates = [];
    const push = (q) => {
      const t = (q || "").trim();
      if (t && !candidates.includes(t)) candidates.push(t);
    };

    push(raw);

    const rawParts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const cleaned = [];
    for (const part of rawParts) {
      const postalCity = part.match(/^\d{4,6}\s+(.+)$/); // e.g. "14800 Tourgeville"
      if (postalCity) {
        cleaned.push(postalCity[1].trim());
        continue;
      }
      if (/^\d+\s+\S/.test(part)) continue; // street address, e.g. "13 Chemin de l'Orgueil"
      if (/^\d+$/.test(part)) continue; // bare postal code, e.g. "01000"
      const alias = COUNTRY_ALIASES[part.toLowerCase()];
      cleaned.push(alias || part);
    }

    if (cleaned.length) {
      push(cleaned.join(", "));
      const country = cleaned.length > 1 ? cleaned[cleaned.length - 1] : null;
      const cityCandidates = country ? cleaned.slice(0, -1) : cleaned.slice();
      // try candidates closest to the end first (full addresses tend to have
      // the real place name right before the postal code/country), with and
      // without the country suffix — bare place names resolve more often
      // than expected, and a wrong country string should never mask that.
      for (let i = cityCandidates.length - 1; i >= 0; i--) {
        if (country) push(`${cityCandidates[i]}, ${country}`);
        push(cityCandidates[i]);
      }
    }

    return candidates;
  }

  async function geocodeQuery(query) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      query
    )}&count=1&language=en&format=json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Geocoding request failed");
    const data = await res.json();
    if (!data.results || !data.results.length) return null;
    const r = data.results[0];
    return {
      lat: r.latitude,
      lon: r.longitude,
      resolvedName: [r.name, r.admin1, r.country].filter(Boolean).join(", "),
      timezone: r.timezone,
    };
  }

  async function geocodeLocation(locationName) {
    const key = locationName.trim().toLowerCase();
    if (geocodeCache.has(key)) return geocodeCache.get(key);

    const candidates = buildGeocodeCandidates(locationName);
    for (const candidate of candidates) {
      const result = await geocodeQuery(candidate);
      if (result) {
        geocodeCache.set(key, result);
        return result;
      }
    }
    throw new Error(`Location "${locationName}" not found`);
  }

  async function fetchForecast(geo, dateStr) {
    const cacheKey = `${geo.lat},${geo.lon},${dateStr}`;
    if (forecastCache.has(cacheKey)) return forecastCache.get(cacheKey);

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
    const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Forecast request failed");
    const data = await res.json();
    forecastCache.set(cacheKey, data);
    return data;
  }

  async function resolveWaypoint(waypoint, dateStr) {
    waypoint.status = "loading";
    try {
      if (!waypoint.geo) {
        waypoint.geo = await geocodeLocation(waypoint.location);
        persistItinerary();
      }
      waypoint.forecast = await fetchForecast(waypoint.geo, dateStr);
      waypoint.status = "ready";
    } catch (err) {
      console.error(err);
      waypoint.status = "error";
      waypoint.error = err.message || "Failed to load forecast";
    }
  }

  async function resolveDay(day) {
    const cls = classifyDate(day.date);
    if (cls === "past") {
      day.status = "past";
      return;
    }
    if (cls === "out-of-range") {
      day.status = "out-of-range";
      return;
    }
    day.status = "loading";
    renderItinerary();

    const pendingWaypoints = day.waypoints.filter((w) => w.status === "idle" || w.status === "loading");
    await Promise.allSettled(pendingWaypoints.map((w) => resolveWaypoint(w, day.date)));

    const readyCount = day.waypoints.filter((w) => w.status === "ready").length;
    if (readyCount === day.waypoints.length) day.status = "ready";
    else if (readyCount === 0) day.status = "error";
    else day.status = "partial";

    renderItinerary();
  }

  function resolveAllPending() {
    itinerary.forEach((day) => {
      if (day.status === "idle") {
        const cls = classifyDate(day.date);
        if (cls === "past") day.status = "past";
        else if (cls === "out-of-range") day.status = "out-of-range";
      }
    });
    renderItinerary();

    const pendingDays = itinerary.filter(
      (d) => classifyDate(d.date) === "forecastable" && d.waypoints.some((w) => w.status === "idle")
    );
    if (pendingDays.length) {
      updateStatusBanner(`Fetching forecasts for ${pendingDays.length} day(s)…`);
      Promise.allSettled(pendingDays.map(resolveDay)).then(() => {
        hideStatusBanner();
      });
    }
  }

  // ---------- CSV import ----------

  function parseCSV(text) {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const rows = lines.map((line) => splitCsvLine(line));

    const stops = [];
    for (const row of rows) {
      if (row.length < 2) continue;
      let rawDate, rawTime, location;
      if (row.length >= 3) {
        [rawDate, rawTime, location] = row;
      } else {
        [rawDate, location] = row;
        rawTime = "";
      }
      const parsedDate = parseFlexibleDate(rawDate.trim());
      if (!parsedDate) continue; // likely a header row or bad row, skip
      const loc = (location || "").trim();
      if (!loc) continue;
      const parsedTime = parseFlexibleTime((rawTime || "").trim());
      stops.push({ date: parsedDate, time: parsedTime, location: loc });
    }
    return stops;
  }

  function splitCsvLine(line) {
    const result = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') {
        inQuotes = !inQuotes;
      } else if (c === "," && !inQuotes) {
        result.push(cur);
        cur = "";
      } else {
        cur += c;
      }
    }
    result.push(cur);
    return result;
  }

  // ---------- rendering ----------

  const listEl = document.getElementById("itinerary-list");
  const statusBannerEl = document.getElementById("status-banner");
  const itinerarySectionEl = document.getElementById("itinerary-section");
  const welcomeCardEl = document.getElementById("welcome-card");

  function updateStatusBanner(msg) {
    statusBannerEl.textContent = msg;
    statusBannerEl.hidden = false;
  }
  function hideStatusBanner() {
    statusBannerEl.hidden = true;
  }

  function sortedItinerary() {
    return [...itinerary].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  function sortedWaypoints(day) {
    return [...day.waypoints].sort(
      (a, b) => timeToMinutesOrDefault(a.time) - timeToMinutesOrDefault(b.time)
    );
  }

  function updateHeaderActionState() {
    const hasData = itinerary.length > 0;
    ["edit-itinerary-btn", "clear-data-btn", "mobile-edit-btn", "mobile-clear-btn"].forEach((id) => {
      document.getElementById(id).disabled = !hasData;
    });
  }

  function renderItinerary() {
    const sorted = sortedItinerary();
    itinerarySectionEl.hidden = sorted.length === 0;
    welcomeCardEl.hidden = sorted.length > 0;
    updateHeaderActionState();

    listEl.querySelectorAll(".entry-card").forEach((n) => n.remove());

    for (const day of sorted) {
      listEl.appendChild(renderDayCard(day));
    }
  }

  function renderDayCard(day) {
    const card = document.createElement("div");
    card.className = "entry-card";
    card.dataset.dayId = day.id;
    if (day.status === "past") card.classList.add("is-past");
    if (day.status === "out-of-range") card.classList.add("is-out-of-range");
    const isCollapsed = collapsedDays.has(day.id);
    if (isCollapsed) card.classList.add("is-collapsed");

    const { weekday, rest } = formatDisplayDate(day.date);
    const waypoints = sortedWaypoints(day);

    const top = document.createElement("div");
    top.className = "entry-top";
    top.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      toggleDayCollapsed(day.id);
    });

    const chevron = document.createElement("i");
    chevron.className = `fa-solid ${isCollapsed ? "fa-chevron-right" : "fa-chevron-down"} chevron day-chevron`;
    chevron.setAttribute("aria-hidden", "true");
    top.appendChild(chevron);

    const meta = document.createElement("div");
    meta.className = "entry-meta";
    meta.innerHTML = `
      <div class="entry-date">${rest} <span class="weekday">${weekday}</span></div>
      <div class="entry-route">${renderRouteLabel(waypoints)}</div>
      ${renderTag(day)}
    `;

    top.appendChild(meta);
    card.appendChild(top);

    const waypointsEl = document.createElement("div");
    waypointsEl.className = "waypoint-chips";
    waypoints.forEach((w) => waypointsEl.appendChild(renderWaypointChip(w)));
    card.appendChild(waypointsEl);

    const forecastEl = document.createElement("div");
    forecastEl.className = "entry-forecast";
    forecastEl.appendChild(renderForecastBody(day, waypoints));
    card.appendChild(forecastEl);

    return card;
  }

  function toggleDayCollapsed(dayId) {
    if (collapsedDays.has(dayId)) collapsedDays.delete(dayId);
    else collapsedDays.add(dayId);
    renderItinerary();
  }

  function closestDay() {
    if (!itinerary.length) return null;
    const today = todayStr();
    let closest = itinerary[0];
    let bestDiff = Infinity;
    for (const day of itinerary) {
      const diff = Math.abs(parseLocalDate(day.date) - parseLocalDate(today));
      if (diff < bestDiff) {
        bestDiff = diff;
        closest = day;
      }
    }
    return closest;
  }

  function scrollToClosestDay() {
    const closest = closestDay();
    if (!closest) return;
    requestAnimationFrame(() => {
      const el = listEl.querySelector(`[data-day-id="${closest.id}"]`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  function renderRouteLabel(waypoints) {
    return waypoints
      .map((w) => escapeHtml(w.geo ? w.geo.resolvedName : w.location))
      .join(` ${iconHtml("arrow-right", "route-label-arrow")} `);
  }

  function renderWaypointChip(w) {
    const chip = document.createElement("span");
    chip.className = "waypoint-chip";
    const timeLabel = formatTimeLabel(w.time);
    chip.innerHTML = `${timeLabel ? `<b>${timeLabel}</b> · ` : ""}${escapeHtml(
      w.geo ? w.geo.resolvedName : w.location
    )}`;
    return chip;
  }

  function renderTag(day) {
    switch (day.status) {
      case "past":
        return `<span class="entry-tag past">Past date — no forecast needed</span>`;
      case "out-of-range":
        return `<span class="entry-tag out-of-range">Too far out — forecast not yet available</span>`;
      case "loading":
        return `<span class="entry-tag loading">Loading forecast…</span>`;
      case "error":
        return `<span class="entry-tag error">Could not load forecast for this day</span>`;
      case "partial": {
        const total = day.waypoints.length;
        const ready = day.waypoints.filter((w) => w.status === "ready").length;
        return `<span class="entry-tag out-of-range">Partial — ${ready} of ${total} stops loaded</span>`;
      }
      default:
        return "";
    }
  }

  function renderForecastBody(day, waypoints) {
    const wrap = document.createElement("div");

    if (day.status === "past") {
      wrap.innerHTML = `<p class="placeholder-msg">This date has already passed.</p>`;
      return wrap;
    }
    if (day.status === "out-of-range") {
      wrap.innerHTML = `<p class="placeholder-msg">Forecasts are only available up to ${MAX_FORECAST_DAYS} days ahead. Check back closer to the date.</p>`;
      return wrap;
    }
    if (day.status === "idle" || day.status === "loading") {
      wrap.innerHTML = `<p class="placeholder-msg">Fetching forecast…</p>`;
      return wrap;
    }

    const readyWaypoints = waypoints.filter((w) => w.status === "ready" && w.forecast);
    const erroredWaypoints = waypoints.filter((w) => w.status === "error");

    if (!readyWaypoints.length) {
      wrap.innerHTML = `<p class="placeholder-msg">Could not load a forecast for this day: ${escapeHtml(
        erroredWaypoints.map((w) => w.error).join("; ") || "unknown error"
      )}</p>`;
      return wrap;
    }

    wrap.appendChild(renderSimpleForecast(readyWaypoints));
    wrap.appendChild(renderTemperatureChart(buildCompositeHourly(readyWaypoints)));

    if (erroredWaypoints.length) {
      const p = document.createElement("p");
      p.className = "placeholder-msg";
      p.textContent = `Skipped: ${erroredWaypoints.map((w) => `${w.location} (${w.error})`).join("; ")}`;
      wrap.appendChild(p);
    }

    return wrap;
  }

  function nearestHourValue(w, hourIndex) {
    const h = w.forecast.hourly;
    const idx = Math.min(hourIndex, h.time.length - 1);
    return {
      time: h.time[idx],
      temp: h.temperature_2m[idx],
      precip: h.precipitation_probability ? h.precipitation_probability[idx] : null,
      wind: h.windspeed_10m ? h.windspeed_10m[idx] : null,
      code: h.weathercode[idx],
    };
  }

  function renderSimpleForecast(readyWaypoints) {
    const wrap = document.createElement("div");

    if (readyWaypoints.length === 1) {
      const w = readyWaypoints[0];
      const daily = w.forecast.daily;
      const [desc, icon] = weatherInfo(daily.weathercode[0]);
      const hi = Math.round(daily.temperature_2m_max[0]);
      const lo = Math.round(daily.temperature_2m_min[0]);
      const precipProb = daily.precipitation_probability_max ? daily.precipitation_probability_max[0] : null;
      const precipSum = daily.precipitation_sum ? daily.precipitation_sum[0] : null;
      const wind = daily.windspeed_10m_max ? Math.round(daily.windspeed_10m_max[0]) : null;

      wrap.innerHTML = `
        <div class="forecast-simple">
          <div class="forecast-icon">${iconHtml(icon)}</div>
          <div>
            <div class="forecast-temps">${hi}° <span class="lo">/ ${lo}°</span></div>
            <div class="forecast-desc">${escapeHtml(desc)}</div>
          </div>
          <div class="forecast-stats">
            ${precipProb !== null ? `<span>${iconHtml("umbrella")} ${precipProb}% chance</span>` : ""}
            ${precipSum !== null ? `<span>${iconHtml("droplet")} ${precipSum}mm</span>` : ""}
            ${wind !== null ? `<span>${iconHtml("wind")} ${wind} km/h</span>` : ""}
          </div>
        </div>
      `;
      return wrap;
    }

    // multi-stop day: one mini card per waypoint, at its own local time, in route order
    const route = document.createElement("div");
    route.className = "route-forecast";
    readyWaypoints.forEach((w, i) => {
      const minutes = timeToMinutesOrDefault(w.time);
      const hourIndex = Math.floor(minutes / 60);
      const { temp, precip, wind, code } = nearestHourValue(w, hourIndex);
      const [desc, icon] = weatherInfo(code);
      const timeLabel = formatTimeLabel(w.time) || "Midday (no time set)";
      const stop = document.createElement("div");
      stop.className = "route-stop";
      stop.innerHTML = `
        <div class="route-stop-time">${timeLabel}</div>
        <div class="route-stop-place">${escapeHtml(w.geo ? w.geo.resolvedName : w.location)}</div>
        <div class="route-stop-icon">${iconHtml(icon)}</div>
        <div class="route-stop-temp">${Math.round(temp)}°</div>
        <div class="route-stop-desc">${escapeHtml(desc)}${precip !== null ? ` · ${iconHtml("umbrella")} ${precip}%` : ""}${
        wind !== null ? ` · ${iconHtml("wind")} ${Math.round(wind)} km/h` : ""
      }</div>
      `;
      route.appendChild(stop);
      if (i < readyWaypoints.length - 1) {
        const arrow = document.createElement("div");
        arrow.className = "route-arrow";
        arrow.innerHTML = iconHtml("arrow-right");
        route.appendChild(arrow);
      }
    });
    wrap.appendChild(route);
    return wrap;
  }

  function buildCompositeHourly(readyWaypoints) {
    if (readyWaypoints.length === 1) {
      const w = readyWaypoints[0];
      const h = w.forecast.hourly;
      return h.time.map((t, i) => ({
        hourIndex: i,
        time: t,
        temp: h.temperature_2m[i],
        precip: h.precipitation_probability ? h.precipitation_probability[i] : null,
        wind: h.windspeed_10m ? h.windspeed_10m[i] : null,
        code: h.weathercode[i],
        waypoint: w,
      }));
    }

    const withMinutes = readyWaypoints.map((w) => ({ w, minutes: timeToMinutesOrDefault(w.time) }));
    const rows = [];
    for (let hourIndex = 0; hourIndex < 24; hourIndex++) {
      const hourMinutes = hourIndex * 60;
      let best = withMinutes[0];
      let bestDiff = Infinity;
      for (const entry of withMinutes) {
        const diff = Math.abs(hourMinutes - entry.minutes);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = entry;
        }
      }
      const val = nearestHourValue(best.w, hourIndex);
      rows.push({ hourIndex, ...val, waypoint: best.w });
    }
    return rows;
  }

  // ---------- hourly temperature chart ----------

  function renderTemperatureChart(rows) {
    const width = 600;
    const height = 174;
    const padLeft = 34;
    const padRight = 12;
    const iconRowH = 22;
    const padTop = 14 + iconRowH;
    const padBottom = 22;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const n = rows.length;

    const container = document.createElement("div");
    container.className = "temp-chart";
    if (!n) return container;

    const temps = rows.map((r) => r.temp);
    const rawMin = Math.min(...temps);
    const rawMax = Math.max(...temps);
    const span = Math.max(1, rawMax - rawMin);
    const pad = Math.max(1, span * 0.15);
    const domainMin = Math.floor(rawMin - pad);
    const domainMax = Math.ceil(rawMax + pad);

    const xAt = (i) => (n <= 1 ? padLeft + plotW / 2 : padLeft + (i / (n - 1)) * plotW);
    const yAt = (t) => padTop + (1 - (t - domainMin) / (domainMax - domainMin)) * plotH;

    const points = rows.map((r, i) => [xAt(i), yAt(r.temp)]);
    const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const baseline = (padTop + plotH).toFixed(1);
    const areaPath = `${linePath} L${points[points.length - 1][0].toFixed(1)},${baseline} L${points[0][0].toFixed(1)},${baseline} Z`;

    const yTicks = [...new Set([domainMin, Math.round((domainMin + domainMax) / 2), domainMax])];
    const yGridlines = yTicks
      .map((t) => {
        const y = yAt(t).toFixed(1);
        return `<line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" class="chart-grid" />
          <text x="${padLeft - 6}" y="${y}" class="chart-axis-label" text-anchor="end" dominant-baseline="middle">${t}°</text>`;
      })
      .join("");

    const tickCount = Math.min(4, n);
    const xTickIdxs = [
      ...new Set(
        tickCount <= 1
          ? [0]
          : Array.from({ length: tickCount }, (_, k) => Math.round((k / (tickCount - 1)) * (n - 1)))
      ),
    ];
    const xTicks = xTickIdxs
      .map((i) => `<text x="${xAt(i).toFixed(1)}" y="${height - 4}" class="chart-axis-label" text-anchor="middle">${formatHourIndex(rows[i].hourIndex)}</text>`)
      .join("");

    const last = points[points.length - 1];
    const lastLabelY = last[1] < padTop + 12 ? last[1] + 14 : last[1] - 10;
    const endLabel = `<text x="${last[0].toFixed(1)}" y="${lastLabelY.toFixed(1)}" class="chart-end-label" text-anchor="middle">${Math.round(rows[n - 1].temp)}°</text>`;

    const iconSize = 15;
    const hourIcons = rows
      .map((r, i) => {
        const [, icon] = weatherInfo(r.code);
        const x = (xAt(i) - iconSize / 2).toFixed(1);
        return `<foreignObject x="${x}" y="2" width="${iconSize}" height="${iconSize}"><div class="chart-hour-icon">${iconHtml(icon)}</div></foreignObject>`;
      })
      .join("");

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="temp-chart-svg" role="img" aria-label="Hourly temperature, from ${Math.round(rawMin)}° to ${Math.round(rawMax)}°">
        ${hourIcons}
        ${yGridlines}
        <path d="${areaPath}" class="chart-area"></path>
        <path d="${linePath}" class="chart-line"></path>
        ${xTicks}
        ${endLabel}
        <line class="chart-crosshair" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}"></line>
        <circle class="chart-hover-dot" r="4.5" cx="0" cy="0"></circle>
        <g class="chart-tooltip">
          <rect class="chart-tooltip-bg" width="132" height="52" rx="6"></rect>
          <text class="chart-tooltip-location" x="9" y="15"></text>
          <text class="chart-tooltip-main" x="9" y="33"></text>
          <text class="chart-tooltip-desc" x="9" y="46"></text>
        </g>
        <rect class="chart-hit-area" x="${padLeft}" y="0" width="${plotW}" height="${height}" fill="transparent"></rect>
      </svg>
    `;

    wireChartInteraction(container, rows, { xAt, yAt, padLeft, plotW, width });
    return container;
  }

  function wireChartInteraction(container, rows, geom) {
    const svg = container.querySelector(".temp-chart-svg");
    const hitArea = container.querySelector(".chart-hit-area");
    const crosshair = container.querySelector(".chart-crosshair");
    const dot = container.querySelector(".chart-hover-dot");
    const tooltip = container.querySelector(".chart-tooltip");
    const tooltipLocation = container.querySelector(".chart-tooltip-location");
    const tooltipMain = container.querySelector(".chart-tooltip-main");
    const tooltipDesc = container.querySelector(".chart-tooltip-desc");
    const n = rows.length;

    function showAt(index) {
      const i = Math.max(0, Math.min(n - 1, index));
      const row = rows[i];
      const x = geom.xAt(i);
      const y = geom.yAt(row.temp);
      const [desc] = weatherInfo(row.code);
      const place = row.waypoint.geo ? row.waypoint.geo.resolvedName : row.waypoint.location;

      crosshair.setAttribute("x1", x);
      crosshair.setAttribute("x2", x);
      crosshair.classList.add("is-visible");
      dot.setAttribute("cx", x);
      dot.setAttribute("cy", y);
      dot.classList.add("is-visible");

      tooltipLocation.textContent = place.split(",")[0];
      tooltipMain.textContent = `${formatHourIndex(row.hourIndex)} · ${Math.round(row.temp)}°`;
      tooltipDesc.textContent = desc;

      const tw = 132;
      const th = 52;
      let tx = x + 8;
      if (tx + tw > geom.width - 4) tx = x - tw - 8;
      let ty = y - th - 8;
      if (ty < 2) ty = y + 10;
      tooltip.setAttribute("transform", `translate(${tx}, ${ty})`);
      tooltip.classList.add("is-visible");
    }

    function hide() {
      crosshair.classList.remove("is-visible");
      dot.classList.remove("is-visible");
      tooltip.classList.remove("is-visible");
    }

    function indexFromClientX(clientX) {
      const rect = svg.getBoundingClientRect();
      const scale = geom.width / rect.width;
      const localX = (clientX - rect.left) * scale;
      const ratio = (localX - geom.padLeft) / geom.plotW;
      return Math.round(ratio * (n - 1));
    }

    hitArea.addEventListener("pointermove", (e) => showAt(indexFromClientX(e.clientX)));
    hitArea.addEventListener("pointerdown", (e) => showAt(indexFromClientX(e.clientX)));
    hitArea.addEventListener("pointerleave", hide);
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  // ---------- mutation actions ----------

  function addStop(date, time, location) {
    let day = itinerary.find((d) => d.date === date);
    const waypoint = {
      id: newId(),
      time: time || null,
      location,
      geo: null,
      forecast: null,
      status: "idle",
      error: "",
    };
    if (day) {
      day.waypoints.push(waypoint);
      day.status = "idle";
    } else {
      day = { id: newId(), date, status: "idle", waypoints: [waypoint] };
      itinerary.push(day);
    }
    persistItinerary();
    resolveAllPending();
  }

  function addStops(stops) {
    for (const { date, time, location } of stops) {
      let day = itinerary.find((d) => d.date === date);
      const waypoint = {
        id: newId(),
        time: time || null,
        location,
        geo: null,
        forecast: null,
        status: "idle",
        error: "",
      };
      if (day) {
        day.waypoints.push(waypoint);
        day.status = "idle";
      } else {
        day = { id: newId(), date, status: "idle", waypoints: [waypoint] };
        itinerary.push(day);
      }
    }
    persistItinerary();
    resolveAllPending();
  }

  function removeWaypoint(dayId, waypointId) {
    const day = itinerary.find((d) => d.id === dayId);
    if (!day) return;
    day.waypoints = day.waypoints.filter((w) => w.id !== waypointId);
    if (day.waypoints.length === 0) {
      itinerary = itinerary.filter((d) => d.id !== dayId);
    }
    persistItinerary();
    renderItinerary();
  }

  function clearAllData() {
    itinerary = [];
    geocodeCache.clear();
    forecastCache.clear();
    collapsedDays.clear();
    localStorage.removeItem(STORAGE_KEY);
    renderItinerary();
    hideStatusBanner();
  }

  // ---------- edit itinerary (flattened step list) ----------

  function renderEditStepsList() {
    const container = document.getElementById("edit-steps-list");
    container.innerHTML = "";

    const steps = [];
    for (const day of sortedItinerary()) {
      for (const w of sortedWaypoints(day)) {
        steps.push({ day, waypoint: w });
      }
    }

    if (!steps.length) {
      container.innerHTML = `<p class="placeholder-msg">No stops left to edit.</p>`;
      return;
    }

    for (const { day, waypoint } of steps) {
      const { rest } = formatDisplayDate(day.date);
      const timeLabel = formatTimeLabel(waypoint.time);
      const place = waypoint.geo ? waypoint.geo.resolvedName : waypoint.location;

      const row = document.createElement("div");
      row.className = "edit-step-row";
      row.innerHTML = `
        <div class="edit-step-info">
          <div class="edit-step-date">${rest}${timeLabel ? ` · ${timeLabel}` : ""}</div>
          <div class="edit-step-location">${escapeHtml(place)}</div>
        </div>
      `;

      const removeBtn = document.createElement("button");
      removeBtn.className = "icon-btn edit-step-remove";
      removeBtn.setAttribute("aria-label", `Remove ${place}`);
      removeBtn.innerHTML = iconHtml("trash-can");
      removeBtn.addEventListener("click", () => {
        removeWaypoint(day.id, waypoint.id);
        renderEditStepsList();
      });
      row.appendChild(removeBtn);

      container.appendChild(row);
    }
  }

  // ---------- modal helper ----------

  function setupModal({ overlayId, closeIds = [], onOpen, onClose }) {
    const overlay = document.getElementById(overlayId);

    const open = () => {
      overlay.hidden = false;
      if (onOpen) onOpen();
    };
    const close = () => {
      overlay.hidden = true;
      if (onClose) onClose();
    };

    closeIds.forEach((id) => {
      document.getElementById(id).addEventListener("click", close);
    });
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !overlay.hidden) close();
    });

    return { open, close };
  }

  // ---------- theme ----------

  const THEME_KEY = "weather-on-the-go-theme";

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    const btn = document.getElementById("theme-toggle-btn");
    btn.innerHTML = iconHtml(theme === "light" ? "sun" : "moon");
    btn.setAttribute("aria-label", theme === "light" ? "Switch to dark theme" : "Switch to light theme");
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  }

  // ---------- wiring ----------

  function init() {
    itinerary = loadItinerary();

    const keepExpanded = closestDay();
    itinerary.forEach((day) => {
      if (!keepExpanded || day.id !== keepExpanded.id) collapsedDays.add(day.id);
    });

    const form = document.getElementById("entry-form");
    const dateInput = document.getElementById("entry-date");
    const timeInput = document.getElementById("entry-time");
    const locationInput = document.getElementById("entry-location");
    dateInput.min = todayStr();

    const addStopModal = setupModal({
      overlayId: "add-stop-modal-overlay",
      closeIds: ["add-stop-modal-close"],
      onOpen: () => dateInput.focus(),
      onClose: () => document.getElementById("add-stop-fab").focus(),
    });
    document.getElementById("add-stop-fab").addEventListener("click", addStopModal.open);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const date = dateInput.value;
      const time = timeInput.value || null;
      const location = locationInput.value.trim();
      if (!date || !location) return;
      addStop(date, time, location);
      form.reset();
      dateInput.min = todayStr();
      locationInput.focus();
    });

    const csvFileInput = document.getElementById("csv-file");
    const csvFeedback = document.getElementById("csv-feedback");
    csvFileInput.addEventListener("change", async () => {
      const file = csvFileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseCSV(text);
        if (!parsed.length) {
          csvFeedback.textContent = "No valid rows found. Expected format: date,time,location";
          csvFeedback.className = "feedback error";
          return;
        }
        const dayCount = new Set(parsed.map((p) => p.date)).size;
        addStops(parsed);
        csvFeedback.textContent = `Imported ${parsed.length} stop(s) across ${dayCount} day(s) from CSV.`;
        csvFeedback.className = "feedback success";
        addStopModal.close();
      } catch (err) {
        console.error(err);
        csvFeedback.textContent = "Failed to read CSV file.";
        csvFeedback.className = "feedback error";
      } finally {
        csvFileInput.value = "";
      }
    });

    const clearDataModal = setupModal({
      overlayId: "clear-data-modal-overlay",
      closeIds: ["clear-data-modal-close", "clear-data-cancel-btn"],
    });
    document.getElementById("clear-data-btn").addEventListener("click", clearDataModal.open);
    document.getElementById("clear-data-confirm-btn").addEventListener("click", () => {
      clearAllData();
      clearDataModal.close();
    });

    const editModal = setupModal({
      overlayId: "edit-modal-overlay",
      closeIds: ["edit-modal-close"],
      onOpen: renderEditStepsList,
    });
    document.getElementById("edit-itinerary-btn").addEventListener("click", editModal.open);

    applyTheme(document.documentElement.getAttribute("data-theme") || "dark");
    document.getElementById("theme-toggle-btn").addEventListener("click", toggleTheme);

    const hamburgerBtn = document.getElementById("hamburger-btn");
    const mobileMenu = document.getElementById("mobile-menu");
    const closeMobileMenu = () => {
      mobileMenu.hidden = true;
      hamburgerBtn.setAttribute("aria-expanded", "false");
    };
    hamburgerBtn.addEventListener("click", () => {
      const willOpen = mobileMenu.hidden;
      mobileMenu.hidden = !willOpen;
      hamburgerBtn.setAttribute("aria-expanded", String(willOpen));
    });
    document.addEventListener("click", (e) => {
      if (!mobileMenu.hidden && !mobileMenu.contains(e.target) && !hamburgerBtn.contains(e.target)) {
        closeMobileMenu();
      }
    });
    document.getElementById("mobile-theme-btn").addEventListener("click", () => {
      toggleTheme();
      closeMobileMenu();
    });
    document.getElementById("mobile-clear-btn").addEventListener("click", () => {
      closeMobileMenu();
      document.getElementById("clear-data-btn").click();
    });
    document.getElementById("mobile-edit-btn").addEventListener("click", () => {
      closeMobileMenu();
      document.getElementById("edit-itinerary-btn").click();
    });

    resolveAllPending();
    scrollToClosestDay();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
