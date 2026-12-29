import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { CINEMAS, SHOWTIMES_BACKUP, CENTURY_LUX_BACKUP, fetchAtmovies } from '../fetch/atmovies.mjs';
import { cinemaCoverage, selectScheduleRows } from '../lib/cinema-coverage.mjs';
import { markSourceFailed, saveRecords, todayISO } from '../lib/common.mjs';

const day = '2026-09-30', tomorrow = '2026-10-01';
const now = Date.parse(day + 'T12:00:00+08:00'), stamp = new Date(now).toISOString();
const expired = new Date(now - 73 * 3600000).toISOString();
const config = SHOWTIMES_BACKUP.t02g04;
const quiet = () => {};
const page = (date = day, links = '') => `<h3>${date.replaceAll('-', '/')} (三)</h3>${links}
  <ul id="theaterShowtimeTable"><li class="filmTitle"><a href="/movie/ftest/">測試片</a></li>
  <li><ul><li>片長：100分</li></ul><ul><li>IMAX版</li><li>12：30</li></ul></li></ul>`;
const row = (source, name, date = day, fetchedAt = stamp) => ({
  source, cinema: name, area: '基隆市', movie: '測試片', date, time: '12:30', fetchedAt,
});

test('秀泰 15 館加入正式抓取清單，已核實代碼／地區沿用官方館名', () => {
  const expected = {
    t02g04: ['基隆秀泰影城', '基隆市', 'a01'],
    t02d03: ['台北欣欣秀泰影城', '台北市', 'a02'],
    t02a13: ['大巨蛋秀泰影城', '台北市', 'a02'],
    t02e13: ['樹林秀泰影城', '新北市', 'a02'],
    t02e15: ['土城秀泰影城', '新北市', 'a02'],
    t04410: ['台中站前秀泰影城', '台中市', 'a04'],
    t04411: ['台中文心秀泰影城', '台中市', 'a04'],
    t04413: ['台中麗寶秀泰影城', '台中市', 'a04'],
    t04504: ['北港秀泰影城', '雲林縣', 'a45'],
    t05504: ['嘉義秀泰影城', '嘉義市', 'a05'],
    t06628: ['台南仁德秀泰影城', '台南市', 'a06'],
    t07729: ['高雄岡山秀泰影城', '高雄市', 'a07'],
    t07707: ['高雄夢時代秀泰影城', '高雄市', 'a07'],
    t03801: ['花蓮秀泰影城', '花蓮縣', 'a38'],
    t08902: ['台東秀泰影城', '台東縣', 'a89'],
  };
  assert.deepEqual(Object.fromEntries(Object.entries(SHOWTIMES_BACKUP)
    .map(([code, c]) => [code, [c.name, c.area, c.region]])), expected);
  for (const [code, c] of Object.entries(SHOWTIMES_BACKUP)) {
    assert.equal(CINEMAS[code], c);
    assert.equal(c.official, 'https://www.showtimes.com.tw/ticketing');
  }
  assert.equal(Object.keys(CINEMAS).length, 57, '保留原本 51 館、喜樂時代與樂聲 5 館，再加光點台北備援');
  assert.equal(new Set(Object.values(CINEMAS).map(c => c.name)).size, 57);
});

test('喜樂時代與樂聲使用已核對的開眼代碼，沿用官方館名避免收藏分裂', () => {
  const expected = {
    t02a09: ['喜樂時代影城 南港店', '台北市', 'a02'],
    t02e17: ['喜樂時代影城 永和店', '新北市', 'a02'],
    t02b06: ['喜樂時代影城 今日店', '台北市', 'a02'],
    t07730: ['喜樂時代影城 高雄店', '高雄市', 'a07'],
    t02b03: ['樂聲影城(西門町)', '台北市', 'a02'],
  };
  assert.deepEqual(Object.fromEntries(Object.entries(CENTURY_LUX_BACKUP)
    .map(([code, c]) => [code, [c.name, c.area, c.region]])), expected);
  for (const [code, c] of Object.entries(CENTURY_LUX_BACKUP)) assert.equal(CINEMAS[code], c);
});

test('一館售票站失敗造成官方整批過期時，五館備援接手；官方恢復仍逐館去重', async () => {
  const requests = [];
  const result = await fetchAtmovies({ targets: CENTURY_LUX_BACKUP, today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      requests.push(url); return page();
    } });
  assert.equal(requests.length, 5);
  assert.equal(result.records.length, 5);
  const source = c => c.name.startsWith('喜樂時代') ? 'centuryasia' : 'lux';
  const official = Object.values(CENTURY_LUX_BACKUP).map(c => row(source(c), c.name, day, expired));
  const status = { centuryasia: { fetchedAt: expired, cinemas: {} },
    lux: { fetchedAt: expired, cinemas: {} }, atmovies: { fetchedAt: stamp, cinemas: result.cinemas } };
  const coverage = cinemaCoverage([...official, ...result.records], status, day, now);
  assert.equal(coverage.length, 5);
  assert.ok(coverage.every(c => c.count === 1 && c.state === 'today-only'));
  assert.ok(selectScheduleRows([...official, ...result.records], status, now).every(r => r.source === 'atmovies'));
  const recovered = { ...official[0], fetchedAt: stamp, hall: '官方影廳' };
  status.centuryasia.cinemas[recovered.cinema] = { state: 'ok', lastSuccessAt: stamp };
  const selected = selectScheduleRows([recovered, ...official.slice(1), ...result.records], status, now);
  assert.equal(selected.length, 5);
  assert.deepEqual(selected.filter(r => r.cinema === recovered.cinema), [recovered]);
});

test('官方整支 403 且快取超過 72 小時，15 館備援皆能接手且不更新官方成功時間', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kaiyan-showtimes-failure-'));
  try {
    const current = todayISO(), oldStamp = new Date(Date.now() - 73 * 3600000).toISOString();
    const official = Object.values(SHOWTIMES_BACKUP).map(c => row('showtimes', c.name, current, oldStamp));
    const oldStatus = { showtimes: { fetchedAt: oldStamp, count: official.length, cinemas:
      Object.fromEntries(Object.values(SHOWTIMES_BACKUP).map(c => [c.name, {
        state: 'ok', area: c.area, dates: [current], lastSuccessAt: oldStamp,
      }])) } };
    await writeFile(join(dir, 'showtimes.json'), JSON.stringify(official));
    await writeFile(join(dir, '_status.json'), JSON.stringify(oldStatus));
    await markSourceFailed(join(dir, 'showtimes.json')); // run-all.sh 的官方 HTTP 403 失敗路徑
    const requests = [];
    const result = await fetchAtmovies({ targets: SHOWTIMES_BACKUP, today: current, log: quiet,
      fetchPage: async url => { requests.push(url); return page(current); } });
    assert.deepEqual(requests, Object.entries(SHOWTIMES_BACKUP)
      .map(([code, c]) => `https://www.atmovies.com.tw/showtime/${code}/${c.region}/`));
    await saveRecords(join(dir, 'atmovies.json'), result.records, { cinemas: result.cinemas });
    const status = JSON.parse(await readFile(join(dir, '_status.json'), 'utf8'));
    assert.equal(status.showtimes.fetchedAt, oldStamp);
    assert.equal(status.showtimes.lastAttemptState, 'failed');
    const selected = selectScheduleRows([...official, ...result.records], status);
    assert.equal(selected.length, 15);
    assert.ok(selected.every(r => r.source === 'atmovies'));
    assert.ok(selected.every(r => r.sourceUrl.endsWith('/' + current.replaceAll('-', '') + '/')));
    assert.ok(selected.every(r => r.url === 'https://www.showtimes.com.tw/ticketing'));
    const coverage = cinemaCoverage([...official, ...result.records], status, current);
    assert.equal(coverage.length, 15, '不能因簡稱或縣市不同而重複列館');
    assert.ok(coverage.every(c => c.count === 1 && c.state === 'today-only'));
    assert.ok(coverage.every(c => !c.failedDates.includes(current)));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('秀泰恢復後優先採官方同館同日，仍由備援補官方缺日，不重複格式', () => {
  const official = { ...row('showtimes', config.name), tags: ['IMAX'], hall: '巨幕廳' };
  const backup = { ...row('atmovies', config.name), tags: ['IMAX版'], hall: null };
  const nextDay = row('atmovies', config.name, tomorrow);
  const status = { showtimes: { fetchedAt: stamp, cinemas: {
    [config.name]: { state: 'ok', lastSuccessAt: stamp },
  } }, atmovies: { fetchedAt: stamp } };
  assert.deepEqual(selectScheduleRows([official, backup, nextDay], status, now), [official, nextDay]);
});

test('備援一館也回 403 時不影響其他館，保留的過期列不能被新來源時間戳復活', async () => {
  const other = SHOWTIMES_BACKUP.t02a13;
  const old = row('atmovies', config.name, day, expired);
  const previousWithoutStamp = { ...old };
  delete previousWithoutStamp.fetchedAt;
  const result = await fetchAtmovies({ targets: { t02g04: config, t02a13: other },
    previous: [previousWithoutStamp], status: { atmovies: { fetchedAt: expired } }, today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      if (url.includes('/t02g04/')) throw new Error('HTTP 403');
      return page();
    } });
  assert.equal(result.cinemas[config.name].state, 'failed');
  assert.equal(result.cinemas[config.name].lastSuccessAt, undefined);
  assert.equal(result.cinemas[other.name].state, 'ok');
  assert.equal(result.records.find(r => r.cinema === config.name).fetchedAt, expired);
  const status = { atmovies: { fetchedAt: stamp, cinemas: result.cinemas } };
  assert.deepEqual(selectScheduleRows(result.records, status, now).map(r => r.cinema), [other.name]);
  assert.equal(cinemaCoverage(result.records, status, day, now).find(c => c.name === config.name).state, 'missing');
});

test('部分日期失敗保留原時間並標示缺口，只抓已公布日期、不猜後續日期', async () => {
  const requests = [];
  const old = row('atmovies', config.name, tomorrow, expired);
  const result = await fetchAtmovies({ targets: { t02g04: config }, previous: [old], today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      requests.push(url);
      if (url.endsWith('/20261001/')) throw new Error('HTTP 503');
      return page(day, '<a href="/showtime/t02g04/a01/20261001/">明天</a>');
    } });
  assert.deepEqual(requests, ['https://www.atmovies.com.tw/showtime/t02g04/a01/',
    'https://www.atmovies.com.tw/showtime/t02g04/a01/20261001/']);
  assert.equal(result.cinemas[config.name].state, 'partial');
  assert.deepEqual(result.cinemas[config.name].failedDates, [tomorrow]);
  assert.equal(result.records.find(r => r.date === tomorrow).fetchedAt, expired);
  const status = { atmovies: { fetchedAt: stamp, cinemas: result.cinemas } };
  assert.deepEqual(selectScheduleRows(result.records, status, now).map(r => r.date), [day]);
  assert.equal(cinemaCoverage(result.records, status, day, now)[0].state, 'partial');
});

test('午夜根頁仍是昨天時核對明確日期頁，不能直接把昨天改成今天', async () => {
  const requests = [];
  const result = await fetchAtmovies({ targets: { t02g04: config }, today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      requests.push(url);
      return page(url.endsWith('/20260930/') ? day : '2026-09-29');
    } });
  assert.deepEqual(requests, ['https://www.atmovies.com.tw/showtime/t02g04/a01/',
    'https://www.atmovies.com.tw/showtime/t02g04/a01/20260930/']);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].date, day);
});

test('根頁只有日期卻缺表時核對同日明確頁，不把空白當成無放映', async () => {
  const requests = [];
  const result = await fetchAtmovies({ targets: { t02g04: config }, today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      requests.push(url);
      return url.endsWith('/20260930/') ? page() : '<h3>2026/09/30 (三)</h3>';
    } });
  assert.equal(requests.length, 2);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].fetchedAt, stamp);
});

test('日期頁也不完整時僅再讀根頁一次；重試成功需通過完整解析', async () => {
  const requests = [];
  const result = await fetchAtmovies({ targets: { t02g04: config }, today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async url => {
      requests.push(url);
      return requests.length === 3 ? page() : '<h3>2026/09/30 (三)</h3>';
    } });
  assert.deepEqual(requests, ['https://www.atmovies.com.tw/showtime/t02g04/a01/',
    'https://www.atmovies.com.tw/showtime/t02g04/a01/20260930/',
    'https://www.atmovies.com.tw/showtime/t02g04/a01/']);
  assert.equal(result.records.length, 1);
  assert.equal(result.cinemas[config.name].state, 'ok');
});

test('三次頁面都不完整就失敗，不能無限重試、改日期或刷新舊列時間', async () => {
  let calls = 0;
  const old = row('atmovies', config.name, day, expired);
  const result = await fetchAtmovies({ targets: { t02g04: config }, previous: [old], today: day,
    timestamp: () => stamp, log: quiet, fetchPage: async () => {
      calls++;
      return calls === 3 ? page('2026-09-29') : '<h3>2026/09/30 (三)</h3>';
    } });
  assert.equal(calls, 3);
  assert.equal(result.cinemas[config.name].state, 'failed');
  assert.equal(result.cinemas[config.name].lastSuccessAt, undefined);
  assert.equal(result.records[0].fetchedAt, expired);
  assert.deepEqual(selectScheduleRows(result.records, { atmovies: { fetchedAt: stamp } }, now), []);
});

test('手動只刷新開眼不改排程，不和快取重建混用，也不跳過健康／瀏覽器檢查', async () => {
  const workflow = await readFile(new URL('../.github/workflows/update.yml', import.meta.url), 'utf8');
  const step = name => workflow.split('- name: ' + name + '\n')[1]?.split(/\n      - /)[0];
  const condition = (name, event, rebuild, refresh) => {
    const expression = step(name)?.match(/if: \$\{\{ (.*?) \}\}/)?.[1];
    assert.ok(expression, name);
    return runInNewContext(expression, { github: { event_name: event },
      inputs: { rebuild_only: rebuild, refresh_atmovies_only: refresh } });
  };
  for (const event of ['schedule', 'workflow_dispatch']) {
    for (const rebuild of [false, true]) for (const refresh of [false, true]) {
      const manual = event === 'workflow_dispatch';
      assert.equal(condition('拒絕互斥更新模式', event, rebuild, refresh), manual && rebuild && refresh);
      assert.equal(condition('抓取所有來源', event, rebuild, refresh), !manual || (!rebuild && !refresh));
      assert.equal(condition('只重抓開眼備援', event, rebuild, refresh), manual && refresh);
      assert.equal(condition('快取重建也納入本機新光與秀泰補充', event, rebuild, refresh), manual && (rebuild || refresh));
    }
  }
  assert.match(workflow, /cron: '17 21 \* \* \*'/);
  assert.match(workflow, /cron: '17 9 \* \* \*'/);
  assert.match(step('健康檢查'), /run: node check_health\.mjs/);
  assert.match(step('瀏覽器冒煙測試'), /run: npm run smoke/);
  assert.doesNotMatch(step('健康檢查') + step('瀏覽器冒煙測試'), /if:|continue-on-error/);
});

test('實際建站把秀泰、喜樂時代與樂聲備援標示為開眼來源，無備援仍列缺資料', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'kaiyan-showtimes-build-'));
  try {
    await mkdir(join(scratch, 'data'));
    await mkdir(join(scratch, 'lib'));
    for (const file of ['build_site.mjs', 'site_template.html', 'lib/common.mjs', 'lib/movie-identity.mjs',
      'lib/cinema-coverage.mjs', 'lib/schedule-parsers.mjs', 'lib/discovery.mjs']) {
      await copyFile(new URL('../' + file, import.meta.url), join(scratch, file));
    }
    const current = todayISO(), currentStamp = new Date().toISOString();
    const oldStamp = new Date(Date.now() - 73 * 3600000).toISOString();
    const official = Object.values(SHOWTIMES_BACKUP).map(c => row('showtimes', c.name, current, oldStamp));
    const backup = Object.values({ ...SHOWTIMES_BACKUP, ...CENTURY_LUX_BACKUP })
      .map(c => ({ ...row('atmovies', c.name, current, currentStamp), area: c.area }));
    await writeFile(join(scratch, 'data', 'showtimes.json'), JSON.stringify(official));
    await writeFile(join(scratch, 'data', '_status.json'), JSON.stringify({
      showtimes: { fetchedAt: oldStamp }, atmovies: { fetchedAt: currentStamp },
    }));
    const build = async records => {
      await writeFile(join(scratch, 'data', 'atmovies.json'), JSON.stringify(records));
      execFileSync(process.execPath, [join(scratch, 'build_site.mjs')], { cwd: scratch, stdio: 'pipe' });
      return JSON.parse(await readFile(join(scratch, 'out', 'site-status.json'), 'utf8'));
    };
    const restored = await build(backup);
    assert.equal(restored.counts.sessions, 20);
    assert.equal(restored.coverage.cinemas.length, 20);
    assert.ok(restored.coverage.cinemas.every(c => c.count === 1 && c.sources[0] === 'atmovies'));
    for (const chain of ['秀泰', '喜樂時代', '樂聲']) {
      assert.ok(restored.warnings.viaBackup.includes(chain));
      assert.ok(!restored.warnings.absent.includes(chain));
    }
    assert.ok(restored.warnings.staleSources.some(s => s.startsWith('showtimes(')));
    const missing = await build([row('atmovies', '其他影城', current, currentStamp)]);
    for (const chain of ['秀泰', '喜樂時代', '樂聲']) {
      assert.ok(missing.warnings.absent.includes(chain));
      assert.ok(!missing.warnings.viaBackup.includes(chain));
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
