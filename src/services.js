// Streamingdiensten in Nederland met hun TMDb-provider-id's (watch_region=NL).
export const SERVICES = [
  { key: 'netflix', name: 'Netflix', ids: [8, 175] },
  { key: 'prime', name: 'Prime Video', ids: [119] },
  { key: 'disney', name: 'Disney+', ids: [337] },
  { key: 'hbo', name: 'HBO Max', ids: [1899, 1825] },
  { key: 'npo', name: 'NPO', ids: [1986, 360] }, // NPO Plus + NPO Start
  { key: 'videoland', name: 'Videoland', ids: [72] },
  { key: 'skyshowtime', name: 'SkyShowtime', ids: [1773, 2801] },
  { key: 'appletv', name: 'Apple TV+', ids: [350, 2243] },
  { key: 'viaplay', name: 'Viaplay', ids: [76] },
  { key: 'canal', name: 'Canal+', ids: [381] },
  { key: 'nlziet', name: 'NLZIET', ids: [472] },
];
export const DEFAULT_SERVICES = ['netflix', 'prime', 'disney', 'hbo', 'npo'];
const BY_KEY = new Map(SERVICES.map((s) => [s.key, s]));

export const validServices = (keys) => Array.isArray(keys) && keys.every((k) => BY_KEY.has(k));
export const serviceName = (key) => BY_KEY.get(key)?.name || key;
export const providerIds = (keys) => keys.flatMap((k) => BY_KEY.get(k)?.ids || []);
/** Welke van de gekozen diensten hebben deze titel in het abonnement (of gratis)? `full` = TMDb-details met watch/providers. */
export function servicesFor(full, keys) {
  const nl = full?.['watch/providers']?.results?.NL || {};
  const have = new Set([...(nl.flatrate || []), ...(nl.free || []), ...(nl.ads || [])].map((p) => p.provider_id));
  return keys.filter((k) => BY_KEY.get(k)?.ids.some((id) => have.has(id)));
}
