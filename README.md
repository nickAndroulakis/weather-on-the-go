# Weather on the Go 🌦️

A weather forecast app for multi-stop trips. Build an itinerary — one or more locations per day — and see the forecast for every stop, from a simple daily summary down to hour-by-hour detail.

**Live app:** [weather-on-the-go.vercel.app](https://weather-on-the-go.vercel.app)

## What it does

- Add stops by date, optional time and location. You pick the location from the suggestions as you type, so the right "Paris" or "Córdoba" is used. Each day has **Add stop to this day** (prefilled 30 minutes after its latest stop), and **Add another day** starts the day after your trip at 08:00.
- Bulk-import stops as CSV (`date,time,location`, with optional `lat,lon`), from a file or by pasting the text. A template is downloadable. Clear matches are added directly. Places that match several locations, or none, are listed for you to choose before anything is added. Skipped rows are listed with the reason.
- A stop means "I'll be here from this time until my next stop". The forecast switches at each arrival time, and your last stop of a day carries over into the next day until that day's first stop (for consecutive dates). A stop without a time counts from the start of the day. Add in-between stops if you want more detail along a drive. The hourly chart marks where each stop takes over.
- Every day shows its weather at a glance (icon, high/low, rain chance), even when collapsed. Expanded days add an hourly chart with rain-chance bars, a "now" marker, and an hourly table.
- Edit or remove any stop from **Manage stops**, with undo. Forecasts refresh when you return to the app or come back online, or on demand per day or for the whole trip.
- **Running late?** Push back a stop and the rest of that day's stops by +15 min to +2 h, or by entering your new arrival time. A preview shows the new times, nothing moves past 23:59, later days stay as planned, and it can be undone.
- **Share a trip as a link.** The itinerary is encoded in the URL itself, so nothing is uploaded. Opening a link lets you replace your trip or merge it in.
- No GPS or location permission required: every forecast comes from the locations you type in or import.
- Your itinerary and the latest forecasts are saved in the browser (`localStorage`), so the app still shows your last forecast offline. It can be installed to your home screen as a PWA. Past days are grouped away, and days beyond the 16-day forecast range show when their forecast will become available.
- °C/°F units, light/dark/system themes, keyboard and screen-reader friendly.

## Trip links for AI agents

Agents (or scripts) can create a ready-made trip by building a link with the itinerary as CSV after `#import=`:

```
https://weather-on-the-go.vercel.app/#import=<percent-encoded CSV: date,time,location[,lat,lon]>
```

The full instructions for agents are in [`llms.txt`](llms.txt), served at `/llms.txt` and linked from the page's `<head>`. Places with coordinates, or with a single or clearly dominant match, are added directly and shown by their proper name. Unclear ones are shown to the user to choose. CSV files and pasted text use the same rules.

## Tech stack

- **No framework, no build step.** Plain HTML, CSS, and vanilla JavaScript, served as static files.
- **[Open-Meteo](https://open-meteo.com/)** for geocoding (place name → coordinates) and weather forecasts — free, no API key or account required.
- **`localStorage`** for all persistence; there is no backend or database. Share links carry the trip in the URL hash.
- A small **service worker** (`sw.js`) caches the app shell for offline use.
- **Deployed on [Vercel](https://vercel.com/)** as a static site, auto-deployed from this repository.

## Running locally

No build tools needed — just serve the directory statically, e.g.:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.
