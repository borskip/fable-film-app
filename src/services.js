// Streamingdiensten in Nederland met hun TMDb-provider-id's (watch_region=NL).
export const SERVICES = [
  { key: 'netflix', name: 'Netflix', ids: [8, 175], jw: ['nfx', 'nfk'] },
  { key: 'prime', name: 'Prime Video', ids: [119], jw: ['prv'] },
  { key: 'disney', name: 'Disney+', ids: [337], jw: ['dnp'] },
  { key: 'hbo', name: 'HBO Max', ids: [1899, 1825], jw: ['mxx'] },
  { key: 'npo', name: 'NPO', ids: [1986, 360], jw: ['npo', 'npp'] }, // NPO Plus + NPO Start
  { key: 'videoland', name: 'Videoland', ids: [72], jw: ['vil'] },
  { key: 'skyshowtime', name: 'SkyShowtime', ids: [1773, 2801], jw: ['sst'] },
  { key: 'appletv', name: 'Apple TV+', ids: [350, 2243], jw: ['atp'] },
  { key: 'viaplay', name: 'Viaplay', ids: [76], jw: ['vip'] },
  { key: 'canal', name: 'Canal+', ids: [381], jw: ['cpd'] },
  { key: 'nlziet', name: 'NLZIET', ids: [472], jw: ['nlz'] },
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
