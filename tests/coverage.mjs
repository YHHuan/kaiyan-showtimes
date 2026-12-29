import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cinemaCoverage, selectScheduleRows, freshCinema } from '../lib/cinema-coverage.mjs';
import { saveRecords, markSourceFailed } from '../lib/common.mjs';

const now = Date.parse('2026-09-13T08:00:00+08:00'), stamp = new Date(now).toISOString();
const day = '2026-09-13';
const row = (source, cinema = '台北天母新光影城', date = day, fetchedAt = stamp) => ({ source, cinema, date, time: '10:55', movie: '測試片', fetchedAt });
const status = { skcinemas: { fetchedAt: stamp, count: 800, cinemas: {
  台北天母新光影城: { state: 'ok', lastSuccessAt: stamp },
  台中新光影城: { state: 'failed', lastSuccessAt: '2026-09-10T00:00:00Z' },
} }, atmovies: { fetchedAt: stamp, cinemas: {} } };

test('逐館逐日備援：全來源數量足夠也不能漏掉失敗分館或缺的日期', () => {
  const rows = [row('skcinemas'), row('atmovies'), row('atmovies', '台北天母新光影城', '2026-09-14'), row('atmovies', '台中新光影城')];
  const selected = selectScheduleRows(rows, status, now);
  assert.equal(selected.length, 3);
  assert.equal(selected[0].source, 'skcinemas');
  assert.equal(selected[1].date, '2026-09-14');
  assert.equal(selected[2].cinema, '台中新光影城');
  assert.equal(freshCinema(status, 'skcinemas', '台中新光影城', now), false);
});

test('新備援取代失敗官方的舊快取，不能同一天重複上架', () => {
  const rows = [row('skcinemas', '台中新光影城', day, '2026-09-12T00:00:00Z'), row('atmovies', '台中新光影城')];
  assert.deepEqual(selectScheduleRows(rows, status, now).map(r => r.source), ['atmovies']);
  const old = row('skcinemas', '台北天母新光影城', day, '2026-09-01T00:00:00Z');
  assert.equal(selectScheduleRows([old], status, now).length, 0, '來源時間戳很新也不能讓過期列復活');
});

test('覆蓋查詢連結跟隨實際採用的場次，不被過期官方狀態鎖住；官方恢復時可切回', () => {
  const name = '台中新光影城';
  const backup = { ...row('atmovies', name), url: 'https://example.com/current-booking' };
  const oldStatus = { ...status, skcinemas: { ...status.skcinemas, cinemas: {
    [name]: { ...status.skcinemas.cinemas[name], url: 'https://example.com/retired-booking' },
  } } };
  for (const entries of [Object.entries(oldStatus), Object.entries(oldStatus).reverse()]) {
    assert.equal(cinemaCoverage([backup], Object.fromEntries(entries), day, now)[0].url, backup.url);
  }
  const official = { ...row('skcinemas', name), url: 'https://example.com/recovered-booking' };
  const recovered = { ...oldStatus, skcinemas: { fetchedAt: stamp, cinemas: {
    [name]: { state: 'ok', lastSuccessAt: stamp, url: oldStatus.skcinemas.cinemas[name].url },
  } } };
  assert.equal(cinemaCoverage([backup, official], recovered, day, now)[0].url, official.url);
});

test('最新成功場次提供查詢連結；已過日期、失敗日期及空網址不覆蓋，缺場次保留名冊連結', () => {
  const name = '台中新光影城';
  const oldStamp = new Date(now - 3600000).toISOString();
  const s = { atmovies: { fetchedAt: stamp, cinemas: {
    [name]: { state: 'partial', failedDates: ['2026-09-14'], url: 'https://example.com/roster' },
  } } };
  const older = { ...row('atmovies', name, day, oldStamp), url: 'https://example.com/older' };
  const current = { ...row('atmovies', name), url: 'https://example.com/current' };
  const past = { ...row('atmovies', name, '2026-09-12'), url: 'https://example.com/past' };
  const failed = { ...row('atmovies', name, '2026-09-14'), url: 'https://example.com/failed' };
  for (const rows of [[past, failed, older, current], [current, older, failed, past]]) {
    assert.equal(cinemaCoverage(rows, s, day, now)[0].url, current.url);
  }
  assert.equal(cinemaCoverage([row('atmovies', name)], s, day, now)[0].url, s.atmovies.cinemas[name].url);
  assert.equal(cinemaCoverage([], s, day, now)[0].url, s.atmovies.cinemas[name].url);
});

test('午夜之後的有效日期缺口可見，缺館仍列在覆蓋名冊', () => {
  const s = { atmovies: { fetchedAt: stamp, cinemas: {
    天母: { state: 'ok', area: '台北市', lastSuccessAt: stamp },
    缺資料影城: { state: 'failed', area: '台中市', lastSuccessAt: stamp },
  } } };
  const before = cinemaCoverage([row('atmovies', '天母')], s, day, now);
  assert.equal(before.find(c => c.name === '天母').state, 'today-only');
  const after = cinemaCoverage([row('atmovies', '天母')], s, '2026-09-14', now + 86400000);
  assert.equal(after.find(c => c.name === '天母').state, 'missing');
  assert.equal(after.find(c => c.name === '缺資料影城').state, 'missing');
});

test('歷史覆蓋名冊與新場次使用相同縣市，不重複產生花蓮市／花蓮縣影城', () => {
  const s = { showtimes: { fetchedAt: stamp, cinemas: { 花蓮影城: { area: '花蓮市', state: 'ok', lastSuccessAt: stamp } } } };
  const rows = [{ ...row('showtimes', '花蓮影城'), area: '花蓮市' }];
  assert.equal(selectScheduleRows(rows, s, now)[0].area, '花蓮縣');
  const coverage = cinemaCoverage(rows, s, day, now);
  assert.equal(coverage.length, 1);
  assert.equal(coverage[0].area, '花蓮縣');
});

test('日期抓取失敗即使保留快取也要警告；新鮮備援可解除缺口', () => {
  const s = { skcinemas: { fetchedAt: stamp, cinemas: {
    台北天母新光影城: { state: 'partial', lastSuccessAt: stamp, failedDates: [day] },
  } }, atmovies: { fetchedAt: stamp, cinemas: {} } };
  assert.equal(cinemaCoverage([row('skcinemas')], s, day, now)[0].state, 'partial');
  assert.equal(cinemaCoverage([row('skcinemas'), row('atmovies')], s, day, now)[0].state, 'today-only');
});

test('寫入來源狀態時保留掉館紀錄與各館日期，零筆不算成功', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kaiyan-coverage-'));
  try {
    const path = join(dir, 'test.json');
    await saveRecords(path, [row('test', '天母'), row('test', '另一館')]);
    await saveRecords(path, [row('test', '天母')]);
    const s = JSON.parse(await readFile(join(dir, '_status.json'), 'utf8')).test;
    assert.equal(s.cinemas.另一館.state, 'missing');
    assert.equal(s.cinemas.另一館.count, 0);
    assert.deepEqual(s.cinemas.天母.dates, [day]);
    assert.ok(s.cinemas.另一館.lastSuccessAt);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('整支抓取器失敗會撤銷上一輪成功狀態，保留時間戳並讓新備援接手', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kaiyan-source-failure-'));
  try {
    const path = join(dir, 'miranew.json');
    const oldStamp = new Date(Date.now() - 12 * 3600000).toISOString();
    const official = row('miranew', '台北天母新光影城', day, oldStamp);
    await saveRecords(path, [official]);
    const before = JSON.parse(await readFile(join(dir, '_status.json'), 'utf8'));
    const backup = row('atmovies', official.cinema, day, new Date().toISOString());
    assert.deepEqual(selectScheduleRows([official, backup], before).map(r => r.source), ['miranew']);
    await markSourceFailed(path);
    const after = JSON.parse(await readFile(join(dir, '_status.json'), 'utf8'));
    assert.equal(after.miranew.fetchedAt, before.miranew.fetchedAt);
    assert.equal(after.miranew.cinemas[official.cinema].state, 'failed');
    assert.equal(after.miranew.lastAttemptState, 'failed');
    assert.equal(JSON.parse(await readFile(path, 'utf8'))[0].fetchedAt, oldStamp);
    assert.deepEqual(selectScheduleRows([official, backup], after).map(r => r.source), ['atmovies']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('位置來源失敗不連累其他影城，缺館保留原座標與精度', async () => {
  const { collectLocations, mergeLocations } = await import('../lib/cinema-locations.mjs');
  const old = { lat: 25, lng: 121, geoPrecision: 'road', address: '舊址' };
  const current = {}, warnings = [];
  await collectLocations([
    async function first() { throw new Error('HTTP 403'); },
    async function second() { current.親親 = { lat: 24.16, lng: 120.69 }; },
  ], message => warnings.push(message));
  assert.match(warnings[0], /first.*403/);
  const merged = mergeLocations({ 秀泰: old, 國賓: old, 搬遷: old }, {
    ...current, 國賓: { address: '舊址', lat: 0, lng: 0 }, 搬遷: { address: '新址' },
  });
  assert.deepEqual(merged.秀泰, old);
  assert.deepEqual(merged.親親, current.親親);
  assert.equal(merged.國賓.lat, 25);
  assert.equal(merged.國賓.geoPrecision, 'road');
  assert.equal(merged.搬遷.lat, null);
});
