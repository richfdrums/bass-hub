// Conditions for a place and dates, for Ask AI: where a place is (Open-Meteo
// geocoding), its forecast (Open-Meteo) and its tides (NOAA CO-OPS, the
// nearest prediction station). All free, keyless services.

export interface Place {
  name: string;
  region: string | null;
  country: string | null;
  lat: number;
  lng: number;
}

const MILES_PER_DEGREE = 69;

const miles = (lat1: number, lng1: number, lat2: number, lng2: number) =>
  Math.hypot((lat2 - lat1) * MILES_PER_DEGREE, (lng2 - lng1) * MILES_PER_DEGREE * Math.cos((lat1 * Math.PI) / 180));

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Places with a name, best match first. "Port Royal, Virginia" narrows the
 * name by its state or country, since the service searches names only.
 */
export async function findPlace(query: string, signal?: AbortSignal): Promise<Place[]> {
  const [name, ...rest] = query.split(',').map((p) => p.trim());
  const within = rest.join(' ').toLowerCase();
  const data = await getJson<{ results?: { name: string; admin1?: string; admin2?: string; country?: string; country_code?: string; latitude: number; longitude: number }[] }>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`,
    signal
  );
  const places = (data.results ?? []).map((r) => ({
    name: r.name,
    region: [r.admin2, r.admin1].filter(Boolean).join(', ') || null,
    country: r.country ?? r.country_code ?? null,
    lat: r.latitude,
    lng: r.longitude,
    code: r.country_code ?? '',
  }));
  const matching = within
    ? places.filter((p) => `${p.region ?? ''} ${p.country ?? ''} ${p.code} ${STATE_CODES[p.region?.split(', ').pop() ?? ''] ?? ''}`.toLowerCase().includes(within))
    : places;
  return (matching.length ? matching : places).slice(0, 5).map(({ code: _code, ...place }) => place);
}

const STATE_CODES: Record<string, string> = {
  Alabama: 'al', Alaska: 'ak', Arizona: 'az', Arkansas: 'ar', California: 'ca', Colorado: 'co', Connecticut: 'ct',
  Delaware: 'de', Florida: 'fl', Georgia: 'ga', Hawaii: 'hi', Idaho: 'id', Illinois: 'il', Indiana: 'in', Iowa: 'ia',
  Kansas: 'ks', Kentucky: 'ky', Louisiana: 'la', Maine: 'me', Maryland: 'md', Massachusetts: 'ma', Michigan: 'mi',
  Minnesota: 'mn', Mississippi: 'ms', Missouri: 'mo', Montana: 'mt', Nebraska: 'ne', Nevada: 'nv', 'New Hampshire': 'nh',
  'New Jersey': 'nj', 'New Mexico': 'nm', 'New York': 'ny', 'North Carolina': 'nc', 'North Dakota': 'nd', Ohio: 'oh',
  Oklahoma: 'ok', Oregon: 'or', Pennsylvania: 'pa', 'Rhode Island': 'ri', 'South Carolina': 'sc', 'South Dakota': 'sd',
  Tennessee: 'tn', Texas: 'tx', Utah: 'ut', Vermont: 'vt', Virginia: 'va', Washington: 'wa', 'West Virginia': 'wv',
  Wisconsin: 'wi', Wyoming: 'wy',
};

/** WMO weather codes, as Open-Meteo reports them. */
const WEATHER: Record<number, string> = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers',
  82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorms', 96: 'thunderstorms with hail',
  99: 'thunderstorms with hail',
};

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (degrees: number) => COMPASS[Math.round(degrees / 45) % 8];

/** How far ahead Open-Meteo forecasts. */
const FORECAST_DAYS = 16;

/** A day-by-day forecast, written for the model. Dates are YYYY-MM-DD, local to the place. */
export async function forecast(lat: number, lng: number, start: string, end: string, signal?: AbortSignal): Promise<string> {
  const daily = [
    'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'precipitation_probability_max',
    'wind_speed_10m_max', 'wind_gusts_10m_max', 'wind_direction_10m_dominant', 'sunrise', 'sunset',
  ].join(',');
  // One day before the start, so the first day's pressure trend has something to compare with.
  const from = new Date(`${start}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 1);
  const data = await getJson<{
    daily: Record<string, (number | string)[]> & { time: string[] };
    hourly: { time: string[]; pressure_msl: (number | null)[] };
  }>(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&daily=${daily}&hourly=pressure_msl` +
      `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto` +
      `&start_date=${from.toISOString().slice(0, 10)}&end_date=${end}`,
    signal
  ).catch((err) => {
    throw new Error(`No forecast for those dates (Open-Meteo forecasts ${FORECAST_DAYS} days ahead): ${err.message}`);
  });

  const pressure = new Map<string, number>();
  data.hourly.time.forEach((t, i) => {
    const value = data.hourly.pressure_msl[i];
    if (value !== null && t.endsWith('T12:00')) pressure.set(t.slice(0, 10), value * 0.02953);
  });
  const d = data.daily;
  const lines: string[] = [];
  d.time.forEach((day, i) => {
    if (day < start) return;
    const noon = pressure.get(day);
    const before = pressure.get(d.time[i - 1]);
    const trend = noon && before ? (noon - before > 0.03 ? 'rising' : before - noon > 0.03 ? 'falling' : 'steady') : null;
    lines.push(
      `${day}: ${WEATHER[d.weather_code[i] as number] ?? 'unknown'}, ${Math.round(d.temperature_2m_min[i] as number)}–` +
        `${Math.round(d.temperature_2m_max[i] as number)}°F, wind ${compass(d.wind_direction_10m_dominant[i] as number)} ` +
        `up to ${Math.round(d.wind_speed_10m_max[i] as number)} mph (gusts ${Math.round(d.wind_gusts_10m_max[i] as number)}), ` +
        `rain ${d.precipitation_probability_max[i]}% / ${d.precipitation_sum[i]} in` +
        (noon ? `, pressure ${noon.toFixed(2)} inHg at noon${trend ? `, ${trend}` : ''}` : '') +
        `, sunrise ${String(d.sunrise[i]).slice(11)}, sunset ${String(d.sunset[i]).slice(11)}`
    );
  });
  return lines.join('\n');
}

interface Station {
  id: string;
  name: string;
  state: string;
  lat: number;
  lng: number;
}

/** NOAA's tide prediction stations, about 3,500 of them. Fetched once per launch. */
let stations: Promise<Station[]> | null = null;

function tideStations(signal?: AbortSignal): Promise<Station[]> {
  stations ??= getJson<{ stations: Station[] }>(
    'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions',
    signal
  )
    .then((d) => d.stations.map(({ id, name, state, lat, lng }) => ({ id, name, state, lat, lng })))
    .catch((err) => {
      stations = null;
      throw err;
    });
  return stations;
}

/** Stations farther than this are too far off to stand for the place. */
const TIDE_RANGE_MILES = 25;

/** High and low tides at the station nearest a place, written for the model. */
export async function tides(lat: number, lng: number, start: string, end: string, signal?: AbortSignal): Promise<string> {
  const nearest = (await tideStations(signal))
    .map((s) => ({ ...s, miles: miles(lat, lng, s.lat, s.lng) }))
    .sort((a, b) => a.miles - b.miles)[0];
  if (!nearest || nearest.miles > TIDE_RANGE_MILES) {
    return `No NOAA tide station within ${TIDE_RANGE_MILES} miles, so the water there is likely not tidal.`;
  }
  const day = (date: string) => date.replaceAll('-', '');
  const data = await getJson<{ predictions?: { t: string; v: string; type: 'H' | 'L' }[]; error?: { message: string } }>(
    'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&datum=MLLW&interval=hilo' +
      `&units=english&time_zone=lst_ldt&format=json&application=bass_hub&station=${nearest.id}` +
      `&begin_date=${day(start)}&end_date=${day(end)}`,
    signal
  );
  if (!data.predictions) throw new Error(data.error?.message ?? 'NOAA returned no predictions.');
  const rows = data.predictions.map((p) => `${p.t} ${p.type === 'H' ? 'high' : 'low'} ${Number(p.v).toFixed(1)} ft`);
  return `Station ${nearest.name}, ${nearest.state} (${nearest.id}), ${nearest.miles.toFixed(1)} miles away. ` +
    `Local time, feet above mean lower low water:\n${rows.join('\n')}`;
}
