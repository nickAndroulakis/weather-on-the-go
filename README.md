# Weather on the Go 🌦️

A weather forecast app for multi-stop trips. Build an itinerary — one or more locations per day — and see the forecast for every stop, from a simple daily summary down to hour-by-hour detail.

**Live app:** [weather-on-the-go.vercel.app](https://weather-on-the-go.vercel.app)

## What it does

- Add stops by hand (date, optional time, location) or bulk-import a CSV with `date,time,location` columns.
- Add more than one stop on the same date to model a travel day — the forecast blends between locations by time, so a morning departure and an evening arrival each get their own conditions.
- No GPS or location permission required — every forecast is driven entirely by the locations you type in or import.
- Your itinerary is saved to the browser automatically (`localStorage`); nothing is sent to a server. Past days are skipped, and dates beyond the forecast horizon show as "not yet available" until they come into range.
- Switch between a simple daily view and an hourly breakdown, collapse days or the whole itinerary, and clear everything with one button.
- Light and dark themes, with your choice remembered.

## Tech stack

- **No framework, no build step.** Plain HTML, CSS, and vanilla JavaScript, served as static files.
- **[Open-Meteo](https://open-meteo.com/)** for geocoding (place name → coordinates) and weather forecasts — free, no API key or account required.
- **`localStorage`** for all persistence; there is no backend or database.
- **Deployed on [Vercel](https://vercel.com/)** as a static site, auto-deployed from this repository.

## Running locally

No build tools needed — just serve the directory statically, e.g.:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.
