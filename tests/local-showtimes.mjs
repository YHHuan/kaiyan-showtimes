import test from 'node:test';
import assert from 'node:assert/strict';
import { parseShowtimes } from '../lib/showtimes.mjs';
import { encodeSchedule, decodeSchedule, replacement } from '../lib/local-showtimes.mjs';
import { SHOWTIMES_BACKUP } from '../fetch/atmovies.mjs';
import { selectScheduleRows } from '../lib/cinema-coverage.mjs';

const now = Date.now(), fetchedAt = new Date(now).toISOString();
const date = new Date(now + 86400000).toISOString().slice(0, 10);
const official = Object.values(SHOWTIMES_BACKUP);
const rows = official.map(c => ({
  cinema: c.name, movie: '測試', sourceMovieId: '33', sourceRuntimeMin: 122, movieEn: null,
  rating: null, date, time: '23:40', hall: '4廳', tags: ['2D'], url: 'https://invalid.test/', private: 'ignored',
}));
const body = encodeSchedule(rows, fetchedAt);

test('秀泰使用實際 room 欄位，凌晨場保留官網營業日與台北時間', () => {
  const record = { status: 'active', venueId: 3, programId: 5, startedAt: '2026-12-31T16:30:00Z', listedAt: '2026-12-31' };
  const result = parseShowtimes({ corporations: [{ id: 7, name: '台中站前秀泰影城' }],
    programs: [{ id: 5, name: '片名', duration: 7200 }],
    eventsForCorporations: { 7: { venues: [{ id: 3, room: '1館4廳' }],
      events: [record, { ...record, status: 'inactive' }] } } });
  assert.equal(result.length, 1);
  assert.equal(result[0].hall, '1館4廳');
  assert.equal(result[0].date, '2026-12-31');
  assert.equal(result[0].time, '00:30');
});

test('完整官方快照保留原時間並逐日補缺，不匯入外部網址或多餘欄位', () => {
  const result = replacement(body, { lastAttemptState: 'failed' }, now + 60000);
  assert.equal(result.records.length, 15);
  assert.equal(result.source.fetchedAt, fetchedAt);
  assert.equal(result.records[0].url, official[0].official);
  assert.ok(!('private' in result.records[0]));
  const backup = { ...result.records[0], source: 'atmovies', fetchedAt: new Date(now + 50000).toISOString() };
  const selected = selectScheduleRows([...result.records, backup, { ...backup, date: '2099-12-31' }],
    { showtimes: result.source }, now + 60000);
  assert.equal(selected.length, 16);
  assert.equal(selected.filter(r => r.source === 'atmovies')[0].date, '2099-12-31');
});

test('不倒蓋較新官網，拒絕過期、缺館、無效時間與損壞快照', () => {
  assert.equal(replacement(body, { fetchedAt: new Date(now + 1).toISOString() }, now + 1000), null);
  assert.throws(() => decodeSchedule(body, now + 27 * 3600000));
  assert.throws(() => decodeSchedule(body, now - 3600000));
  assert.throws(() => encodeSchedule(rows.slice(1), fetchedAt));
  assert.throws(() => encodeSchedule([...rows, { ...rows[0], time: '24:61' }], fetchedAt));
  assert.throws(() => decodeSchedule('{"version":1,"gzip":"bad"}'));
});
