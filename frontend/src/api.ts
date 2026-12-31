import { DarkSkyZone, Location, Outlook } from './types';

const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:8000';

const apiError = async (response: Response, fallback: string): Promise<never> => {
  if (response.status === 429) {
    throw new Error('Too many requests. Please wait a minute and try again.');
  }
  let message = fallback;
  try {
    const body = await response.json();
    if (typeof body?.detail === 'string') message = body.detail;
    else if (body?.detail?.message) message = body.detail.message;
  } catch {
    // keep the fallback
  }
  throw new Error(message);
};

const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';
// The same request as backend/weather.py.
const HOURLY = [
  'temperature_2m', 'relative_humidity_2m', 'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high',
  'precipitation_probability', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'weather_code',
];

/** The places' forecasts straight from Open-Meteo, or null if it can't be reached. */
const getForecasts = async (places: DarkSkyZone[], signal?: AbortSignal): Promise<unknown[] | null> => {
  const request = new AbortController();
  const stop = () => request.abort();
  const timer = setTimeout(stop, 10000);
  signal?.addEventListener('abort', stop);
  try {
    const params = new URLSearchParams({
      latitude: places.map((p) => p.latitude.toFixed(2)).join(','),
      longitude: places.map((p) => p.longitude.toFixed(2)).join(','),
      hourly: HOURLY.join(','),
      forecast_days: '16',
      timeformat: 'unixtime',
      timezone: 'auto',
      temperature_unit: 'fahrenheit',
      wind_speed_unit: 'mph',
    });
    const response = await fetch(`${OPEN_METEO}?${params}`, { signal: request.signal });
    if (!response.ok) return null;
    const data = await response.json();
    const all: { timezone: string; hourly: unknown }[] = Array.isArray(data) ? data : [data];
    return all.map(({ timezone, hourly }) => ({ timezone, hourly }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
};

/**
 * Every night for the next month at the dark sky places nearest a location.
 *
 * Open-Meteo limits requests by address, and the server's can run out. When it does, this
 * browser fetches the weather for those places itself and the server scores it.
 */
export const getOutlook = async (location: Location, signal?: AbortSignal): Promise<Outlook> => {
  const outlook = await requestOutlook(location, signal);
  const missing = outlook.places.some((_, i) => !outlook.nights.some((n) => n.places[i]?.weather_available));
  if (!missing) return outlook;
  const forecasts = await getForecasts(outlook.places, signal);
  if (!forecasts) return outlook;
  try {
    return await requestOutlook(location, signal, forecasts);
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    return outlook; // Darkness and the moon are still worth showing.
  }
};

const requestOutlook = async (location: Location, signal?: AbortSignal, forecasts?: unknown[]): Promise<Outlook> => {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/outlook?places=6&days=30`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: location.latitude, longitude: location.longitude, forecasts }),
      signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new Error('Could not reach the forecast. Check your connection and try again.');
  }
  if (!response.ok) return apiError(response, 'The forecast is unavailable right now.');
  return response.json();
};

// Place search through OpenStreetMap's Nominatim: one request per search, never per keystroke.
const NOMINATIM = 'https://nominatim.openstreetmap.org';

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  suburb?: string;
  county?: string;
  state?: string;
  country?: string;
  country_code?: string;
}

/** "New York, NY" style: the place and its region, without the long tail. */
const shortName = (address: NominatimAddress | undefined, fallback: string): string => {
  if (!address) return fallback.split(',').slice(0, 2).join(',').trim();
  const place = address.city || address.town || address.village || address.hamlet || address.suburb || address.county;
  const region = address.country_code === 'us' ? address.state : address.state || address.country;
  return [place, region].filter(Boolean).join(', ') || fallback.split(',')[0];
};

export const searchPlace = async (query: string): Promise<Location | null> => {
  const url = `${NOMINATIM}/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { headers: { 'Accept-Language': navigator.language || 'en' } });
  if (!response.ok) throw new Error('Place search is unavailable right now.');
  const [hit] = await response.json();
  if (!hit) return null;
  return { latitude: Number(hit.lat), longitude: Number(hit.lon), name: shortName(hit.address, hit.display_name) };
};

export const nameOfPlace = async (latitude: number, longitude: number): Promise<string | null> => {
  try {
    const url = `${NOMINATIM}/reverse?format=jsonv2&zoom=10&addressdetails=1&lat=${latitude}&lon=${longitude}`;
    const response = await fetch(url, { headers: { 'Accept-Language': navigator.language || 'en' } });
    if (!response.ok) return null;
    const hit = await response.json();
    return hit?.address ? shortName(hit.address, hit.display_name || '') : null;
  } catch {
    return null;
  }
};

export const getCurrentPosition = (): Promise<{ latitude: number; longitude: number }> =>
  new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('This browser can’t share its location. Search for a place instead.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      () => reject(new Error('Couldn’t get your location. Search for a place instead.')),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
    );
  });
