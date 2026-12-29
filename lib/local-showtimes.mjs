import { gzipSync, gunzipSync } from 'node:zlib';
import { SHOWTIMES_BACKUP } from '../fetch/atmovies.mjs';
import { validDate } from './schedule-parsers.mjs';
import { taipeiDay, MAX_SNAPSHOT_BYTES } from './local-skcinemas.mjs';

export const BRANCH = 'local-showtimes-official';
export const FILE = 'showtimes.json';
const roster = new Map(Object.values(SHOWTIMES_BACKUP).map(c => [c.name, c]));
const fields = ['cinema', 'movie', 'sourceMovieId', 'sourceRuntimeMin', 'movieEn', 'rating', 'date', 'time', 'hall', 'tags'];
const text = (s, limit = 200) => typeof s === 'string' && s.trim() && s.length <= limit && !/[\x00-\x1f<>]/.test(s);

// Only public showtime fields cross the data branch. Venue links and areas come from the trusted roster.
export function encodeSchedule(records, fetchedAt) {
  const rows = JSON.stringify(records.map(r => fields.map(k => r[k])));
  const body = JSON.stringify({ version: 1, fetchedAt, gzip: gzipSync(rows).toString('base64') });
  decodeSchedule(body);
  return body;
}

export function decodeSchedule(body, now = Date.now()) {
  if (Buffer.byteLength(body) > MAX_SNAPSHOT_BYTES) throw new Error('秀泰快照過大');
  const { version, fetchedAt, gzip } = JSON.parse(body);
  if (typeof gzip !== 'string') throw new Error('秀泰壓縮格式錯誤');
  const rows = JSON.parse(gunzipSync(Buffer.from(gzip, 'base64'), { maxOutputLength: 4_000_000 }));
  const stamp = Date.parse(fetchedAt);
  if (version !== 1 || !Number.isFinite(stamp) || new Date(stamp).toISOString() !== fetchedAt
      || stamp > now + 300000 || now - stamp > 26 * 3600000 || !Array.isArray(rows) || rows.length > 15000)
    throw new Error('秀泰快照過期或格式錯誤');
  const seen = new Set();
  const records = rows.map(values => {
    if (!Array.isArray(values) || values.length !== fields.length) throw new Error('秀泰欄位錯誤');
    const r = Object.fromEntries(fields.map((k, i) => [k, values[i]]));
    const c = roster.get(r.cinema);
    if (!c || !text(r.movie) || typeof r.sourceMovieId !== 'string' || !/^\d{1,12}$/.test(r.sourceMovieId)
        || !(r.sourceRuntimeMin === null || (Number.isInteger(r.sourceRuntimeMin) && r.sourceRuntimeMin >= 0 && r.sourceRuntimeMin <= 720))
        || ![r.movieEn, r.rating, r.hall].every(s => s === null || text(s))
        || !Array.isArray(r.tags) || r.tags.length > 1 || !r.tags.every(t => text(t, 120))
        || typeof r.date !== 'string' || !validDate(r.date) || Math.abs(Date.parse(r.date) - stamp) > 180 * 86400000
        || typeof r.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.time))
      throw new Error('秀泰場次驗證失敗');
    seen.add(c.name);
    return { ...r, area: c.area, url: c.official, source: 'showtimes', fetchedAt };
  });
  if (seen.size !== roster.size) throw new Error('秀泰快照缺館');
  return { fetchedAt, records };
}

export function replacement(body, current, now = Date.now()) {
  const { fetchedAt, records } = decodeSchedule(body, now);
  if (Date.parse(current?.fetchedAt) >= Date.parse(fetchedAt)) return null;
  const today = taipeiDay(now);
  const upcoming = records.filter(r => r.date >= today);
  if (new Set(upcoming.map(r => r.cinema)).size !== roster.size) return null;
  const cinemas = {};
  for (const c of roster.values()) {
    const dates = upcoming.filter(r => r.cinema === c.name).map(r => r.date);
    cinemas[c.name] = { lastSuccessAt: fetchedAt, attemptedAt: fetchedAt, fetchMethod: 'local-snapshot',
      area: c.area, url: c.official, state: 'ok', dates: [...new Set(dates)].sort(), count: dates.length };
  }
  return { records: upcoming, source: { cinemas, fetchedAt, count: upcoming.length, parserVersion: 1 } };
}
