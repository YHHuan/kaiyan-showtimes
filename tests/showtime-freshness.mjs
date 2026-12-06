import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverSpotMovies, parseSpotMovie, fetchSpotTaipei } from '../lib/spot-taipei.mjs';
import { fetchArthouse2 } from '../fetch/arthouse2.mjs';
import { fetchCenturyAsia } from '../fetch/centuryasia.mjs';
import { CINEMAS, fetchAtmovies } from '../fetch/atmovies.mjs';
import { selectScheduleRows } from '../lib/cinema-coverage.mjs';
import { saveRecords } from '../lib/common.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = 'https://www.spot.org.tw';
const movieUrl = (ym, n) => `${base}/movies/${ym}/m${n}/movies${ym}_m${n}.html`;
const priorUrl = movieUrl('202611', 4), currentUrl = movieUrl('202612', 1);
const homepage = links => '<html><body>' + links.map(u => `<a href="${u}">電影</a>`).join('') + '</body></html>';
const page = (title, rows) => `<html><body><table><tr><td class="movie_title"><span>${title}</span></td></tr>
  <tr><td class="movie_title_eng"><table><tr><td class="movie_title_eng">La bola negra</td></tr></table></td></tr>
  <tr><td class="movie_dir"><p>2026 | Spanish | 160min | 輔15<br></p></td></tr></table>
  <p class="movie_title">獲獎介紹，不是片名</p>
  <span class="movie_body_w3">【本片放映時刻】<br>schedule</span>
  ${rows === null ? '' : `<table>${rows}</table>`}</body></html>`;
const row = (date, time, span = '') => `<tr><td ${span}>${date}</td><td>${time}</td></tr>`;
const today = '2026-12-06', oldStamp = '2026-12-05T02:00:00.000Z', freshStamp = '2026-12-06T08:00:00.000Z';
const record = (cinema, source, extra = {}) => ({ source, cinema, area: '台北市', movie: '黑球', date: today,
  time: '18:00', hall: null, tags: [], url: 'https://www.spot.org.tw/', ...extra });
const quiet = () => {};

test('光點台北從實際首頁保留上月仍上映的電影，不抓外站或 script 假連結', () => {
  const html = homepage([priorUrl, currentUrl, priorUrl.replace('https:', 'http:'), 'https://evil.example/movies/202612/m1/movies202612_m1.html',
    base + '/movies/202612/m1/movies202612_m2.html', currentUrl + '?redirect=1'])
    .replace('</body>', `<script>const link='<a href="${movieUrl('202611', 9)}">';</script></body>`);
  assert.deepEqual(discoverSpotMovies(html), [priorUrl, currentUrl]);
  assert.throws(() => discoverSpotMovies('<html>temporarily unavailable</html>'), /電影連結/);
  assert.throws(() => discoverSpotMovies(html.replace('</html>', '')), /不完整/);
});

test('光點 rowspan 日期、巢狀標籤與分級：同一天兩場都保留', () => {
  const html = page('黑球', row('<span>12/6(日)</span>', '<b>15:50</b>', 'rowspan="2"') + '<tr><td>21：00</td></tr>' + row('12/7(一)', '13:40'));
  const rows = parseSpotMovie(html, { url: priorUrl });
  assert.deepEqual(rows.map(r => [r.movie, r.date, r.time]), [['黑球', today, '15:50'], ['黑球', today, '21:00'], ['黑球', '2026-12-07', '13:40']]);
  assert.equal(rows[0].movieEn, 'La bola negra'); assert.equal(rows[0].rating, '輔15級');
  assert.equal(rows[0].url, priorUrl); assert.equal(rows[0].hall, null);
});

test('光點保留單列舊格式與活動註記，不把 footer 時間當場次', () => {
  const html = page('黑球（映後座談）', row('12/6(日)', '18:00')).replace('</body>', '<footer>電話服務 09:00</footer></body>');
  const [r] = parseSpotMovie(html, { url: priorUrl });
  assert.equal(r.movie, '黑球'); assert.deepEqual(r.tags, ['映後座談']);
  assert.equal(parseSpotMovie(page('即將上映', null), { url: currentUrl }).length, 0);
});

test('光點跨年依電影頁月份核對，不把上一年歷史場次改成年份相同的今天', () => {
  assert.equal(parseSpotMovie(page('甲', row('1/2(六)', '18:00')), { url: movieUrl('202612', 1) })[0].date, '2027-01-02');
  assert.equal(parseSpotMovie(page('甲', row('12/31(四)', '18:00')), { url: movieUrl('202701', 1) })[0].date, '2026-12-31');
  assert.equal(parseSpotMovie(page('甲', row('12/6(六)', '18:00')), { url: movieUrl('202511', 1) })[0].date, '2025-12-06');
});

test('光點缺列、無日期、錯日、錯時或重複場次都拒收', () => {
  for (const rows of [row('12/6(日)', '18:00', 'rowspan="2"'), '<tr><td>18:00</td></tr>', row('2/30(一)', '18:00'),
    row('12/6(日)', '18:99'), row('12/6(日)', '24:00'), row('12/6(日)', '18:00') + '<tr><td>21:00</td></tr>',
    row('12/6(日)', '18:00') + row('12/6(日)', '18:00')]) {
    assert.throws(() => parseSpotMovie(page('甲', rows), { url: currentUrl }), /光點台北/);
  }
  assert.throws(() => parseSpotMovie(page('甲', row('12/6(日)', '18:00')).replace('</html>', ''), { url: currentUrl }), /不完整/);
});

test('首頁舊月 + 本月 rowspan + 未來電影合併；只以404結束預覽，不吞掉503', async () => {
  const fixtures = new Map([[base + '/', homepage([priorUrl, currentUrl])],
    [priorUrl, page('黑球', row('12/6(日)', '18:00'))],
    [currentUrl, page('當風吹來奈義町', row('12/6(日)', '15:50', 'rowspan="2"') + '<tr><td>21:00</td></tr>')],
    [movieUrl('202612', 2), page('海上花', row('12/13(日)', '17:15'))]]);
  const calls = [];
  const fetchPage = async url => { calls.push(url); if (!fixtures.has(url)) throw new Error('HTTP 404'); return fixtures.get(url); };
  const rows = await fetchSpotTaipei({ today, fetchPage });
  assert.equal(rows.length, 4); assert.equal(calls.filter(x => x === currentUrl).length, 1);
  assert.ok(calls.includes(movieUrl('202701', 1)));
  await assert.rejects(fetchSpotTaipei({ today, fetchPage: async u => {
    if (u === movieUrl('202612', 2)) throw new Error('HTTP 503'); return fetchPage(u);
  } }), /503/);
  await assert.rejects(fetchSpotTaipei({ today, fetchPage: async u => {
    if (u === priorUrl) throw new Error('HTTP 404'); return fetchPage(u);
  } }), /404/, '首頁明列的電影404不能當成功');
});

test('光點失敗保留原時間；真善美與國影仍可更新，較新的備援勝出', async () => {
  const previous = [record('光點台北電影院', 'arthouse2', { fetchedAt: oldStamp })];
  const status = { arthouse2: { fetchedAt: oldStamp, cinemas: { 光點台北電影院: { lastSuccessAt: oldStamp, state: 'ok' } } } };
  const result = await fetchArthouse2({ previous, status, today, timestamp: () => freshStamp, log: quiet,
    spot: async () => { throw new Error('HTTP 503'); },
    wonderful: async () => [record('真善美戲院', 'arthouse2')], tfai: async () => [record('國家電影及視聽文化中心', 'arthouse2')] });
  assert.equal(result.records.length, 3); assert.deepEqual(previous[0], result.records.find(r => r.cinema === '光點台北電影院'));
  assert.equal(result.cinemas['光點台北電影院'].state, 'failed');
  assert.equal(result.cinemas['真善美戲院'].lastSuccessAt, freshStamp);
  const backup = record('光點台北電影院', 'atmovies', { fetchedAt: freshStamp, time: '19:00' });
  const selected = selectScheduleRows([...result.records, backup], { arthouse2: { fetchedAt: freshStamp, cinemas: result.cinemas } }, Date.parse(freshStamp));
  assert.deepEqual(selected.filter(r => r.cinema === '光點台北電影院'), [backup]);
});

test('光點開眼備援使用核對過的同館代碼，取得完整日且官方恢復後不重複', async () => {
  const config = CINEMAS.t02d20;
  assert.equal(config.name, '光點台北電影院'); assert.equal(config.region, 'a02');
  const html = '<h3>2026/12/06 (日)</h3><ul id="theaterShowtimeTable"><li class="filmTitle"><a href="/movie/fbes35511966/">黑球</a></li>'
    + '<li><ul><li>片長：160分</li></ul><ul><li>18：00</li></ul></li></ul>';
  const result = await fetchAtmovies({ targets: { t02d20: config }, today, timestamp: () => freshStamp,
    fetchPage: async () => html, log: quiet });
  assert.equal(result.records.length, 1); assert.equal(result.records[0].movie, '黑球');
  const official = record(config.name, 'arthouse2', { fetchedAt: freshStamp });
  assert.deepEqual(selectScheduleRows([official, ...result.records], {
    arthouse2: { fetchedAt: freshStamp, cinemas: { [config.name]: { state: 'ok', lastSuccessAt: freshStamp } } },
  }, Date.parse(freshStamp)), [official]);
});

const api = (data, msg = '') => ({ status: true, msg, Data: data });
function centuryFetch({ broken = 'Beyond', dateMismatch = false, partial = false } = {}) {
  return async url => {
    if (url.endsWith('/GetTheaterList')) return api([{ item_value: 'Nangang', item_name: '南港店' }, { item_value: 'Beyond', item_name: '永和店' }]);
    if (url.includes('/GetMovieNow/')) return api([{ item_value: '123', item_name: '黑球' }]);
    if (url.includes('/GetMovieDate/')) return api([{ item_value: today }, ...(partial ? [{ item_value: '2026-12-07' }] : [])]);
    if (url.endsWith('2026-12-07')) throw new Error('HTTP 503');
    if (url.includes('/GetMovieTime/')) return api([{ showname: '請選擇場次', ShowTime: '', ShowDate: null },
      { ShowTime: '18:00', ShowDate: dateMismatch ? '2026-12-07' : today, hall: '0001', showname: '18:00(2D/西班牙)' }]);
    if (broken === 'Beyond') throw new Error('HTTP 503');
    return '<html>維護中</html>';
  };
}

test('喜樂時代永和503不丟棄南港成功資料，失敗館使用開眼且不重複', async () => {
  const previous = [record('喜樂時代影城 永和店', 'centuryasia', { fetchedAt: oldStamp })];
  const result = await fetchCenturyAsia({ previous, today, fetchPage: centuryFetch(), timestamp: () => freshStamp, log: quiet });
  assert.equal(result.cinemas['喜樂時代影城 南港店'].state, 'ok');
  assert.equal(result.cinemas['喜樂時代影城 永和店'].state, 'failed');
  assert.equal(result.records.find(r => r.cinema.endsWith('永和店')).fetchedAt, oldStamp);
  const backup = ['南港店', '永和店'].map(s => record('喜樂時代影城 ' + s, 'atmovies', { fetchedAt: freshStamp, time: '19:00' }));
  const selected = selectScheduleRows([...result.records, ...backup], { centuryasia: { fetchedAt: freshStamp, cinemas: result.cinemas } }, Date.parse(freshStamp));
  assert.equal(selected.length, 2);
  assert.equal(selected.find(r => r.cinema.endsWith('南港店')).source, 'centuryasia');
  assert.equal(selected.find(r => r.cinema.endsWith('永和店')).source, 'atmovies');
});

test('喜樂時代任何一天不完整或日期不符，不能把該館部分結果洗成新資料', async () => {
  const previous = [record('喜樂時代影城 南港店', 'centuryasia', { fetchedAt: oldStamp })];
  for (const options of [{ dateMismatch: true }, { partial: true }]) {
    const result = await fetchCenturyAsia({ previous, today, fetchPage: centuryFetch(options), timestamp: () => freshStamp, log: quiet });
    assert.equal(result.cinemas['喜樂時代影城 南港店'].state, 'failed');
    assert.deepEqual(result.records, previous);
  }
});

test('儲存混合成敗後仍保留失敗館時間，不能讓父來源的新時間壓過備援', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kaiyan-freshness-'));
  try {
    const previous = [record('喜樂時代影城 永和店', 'centuryasia', { fetchedAt: oldStamp })];
    const result = await fetchCenturyAsia({ previous, today, fetchPage: centuryFetch(), timestamp: () => freshStamp, log: quiet });
    await saveRecords(join(dir, 'centuryasia.json'), result.records, { cinemas: result.cinemas, parserVersion: 2 });
    const rows = JSON.parse(await readFile(join(dir, 'centuryasia.json')));
    const status = JSON.parse(await readFile(join(dir, '_status.json')));
    assert.equal(rows.find(r => r.cinema.endsWith('永和店')).fetchedAt, oldStamp);
    assert.equal(status.centuryasia.cinemas['喜樂時代影城 永和店'].state, 'failed');
    assert.equal(status.centuryasia.cinemas['喜樂時代影城 南港店'].lastSuccessAt, freshStamp);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
