import { parse } from 'parse5';
import { politeFetch, normTitle, todayISO } from './common.mjs';

const BASE = 'https://www.spot.org.tw';
const walk = n => [n, ...(n.childNodes || []).flatMap(walk)];
const text = n => n.nodeName === '#text' ? n.value : n.tagName === 'br' ? ' ' : (n.childNodes || []).map(text).join('');
const clean = n => text(n).replace(/\s+/g, ' ').trim();
const attr = (n, k) => n.attrs?.find(a => a.name === k)?.value;
const hasClass = (n, k) => (attr(n, 'class') || '').split(/\s+/).includes(k);
const requireValue = (value, reason) => { if (!value) throw new Error('光點台北：' + reason); };
const moviePath = /^\/movies\/(\d{4})(0[1-9]|1[0-2])\/m(\d{1,3})\/movies\1\2_m\3\.html$/;
const dateCell = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*(?:[（(][^()（）]{1,10}[）)])?$/;
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d + 'T00:00:00Z'))
  && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

function movieUrl(raw) {
  const u = new URL(raw, BASE);
  requireValue(['http:', 'https:'].includes(u.protocol) && ['spot.org.tw', 'www.spot.org.tw'].includes(u.hostname)
    && !u.username && !u.password && !u.port && !u.search && !u.hash && moviePath.test(u.pathname), '電影網址不符');
  return BASE + u.pathname;
}

export function discoverSpotMovies(html) {
  requireValue(/<\/html\s*>/i.test(html), '首頁不完整');
  const urls = new Set();
  for (const a of walk(parse(html)).filter(n => n.tagName === 'a')) {
    try { urls.add(movieUrl(attr(a, 'href'))); } catch { /* Non-movie navigation. */ }
  }
  requireValue(urls.size > 0 && urls.size <= 60, '首頁未取得可核對的電影連結');
  return [...urls];
}

// Dates can span rows; continuing movies remain at their original month's URL.
// Parse only actual cells after the screening heading, never script/image text.
export function parseSpotMovie(html, { url }) {
  url = movieUrl(url);
  requireValue(/<\/html\s*>/i.test(html), '電影頁不完整');
  const nodes = walk(parse(html, { sourceCodeLocationInfo: true }));
  const titles = nodes.filter(n => n.tagName === 'td' && hasClass(n, 'movie_title')).map(clean).filter(Boolean);
  requireValue(titles.length === 1, '電影標題缺漏或重複');
  let movie = normTitle(titles[0]);
  const tags = [];
  const tagWords = /數位修復|修復版|經典重映|週年|周年|影展|單元|座談|對談|講座|映後|首映|特映|特別場|限定場|加映|導演版|完整版|4K/;
  let suffix;
  while ((suffix = movie.match(/[（(]([^（）()]{1,20})[）)]\s*$/)) && tagWords.test(suffix[1])) {
    tags.unshift(suffix[1].trim()); movie = movie.slice(0, suffix.index).trim();
  }
  const movieEn = nodes.filter(n => hasClass(n, 'movie_title_eng') && !walk(n).slice(1).some(x => hasClass(x, 'movie_title_eng')))
    .map(clean).find(Boolean) || null;
  const ratingCodes = { 護: '保護級', 普: '普遍級', 輔: '輔導級', 輔12: '輔12級', 輔15: '輔15級', 限: '限制級' };
  const meta = nodes.filter(n => n.tagName === 'p' && /\d+\s*min\b/i.test(clean(n))).map(clean);
  const ratingCode = meta.map(t => t.split('|').at(-1).trim()).find(t => Object.hasOwn(ratingCodes, t));
  const rating = ratingCodes[ratingCode] || null;
  const heading = nodes.find(n => hasClass(n, 'movie_body_w3') && clean(n).includes('本片放映時刻'));
  requireValue(heading?.sourceCodeLocation, '缺少放映時刻區塊');
  const start = heading.sourceCodeLocation.endOffset;
  const tables = nodes.filter(n => n.tagName === 'table' && n.sourceCodeLocation?.startOffset >= start
    && !walk(n).slice(1).some(x => x.tagName === 'table'));
  const [, yearText, monthText] = new URL(url).pathname.match(moviePath);
  const pageYear = Number(yearText), pageMonth = Number(monthText);
  const records = [], seen = new Set();
  for (const table of tables) {
    const rows = walk(table).filter(n => n.tagName === 'tr');
    const cellsOf = row => (row.childNodes || []).filter(n => n.tagName === 'td' || n.tagName === 'th');
    const cells = rows.flatMap(cellsOf);
    if (!cells.some(c => dateCell.test(clean(c)))) {
      requireValue(!cells.some(c => /\d{1,2}[:：]\d{2}/.test(clean(c))), '時間缺少可核對日期');
      continue;
    }
    let date = null, remaining = 0;
    for (const row of rows) {
      const cells = cellsOf(row).filter(c => clean(c));
      if (!cells.length) continue;
      const m = clean(cells[0]).match(dateCell);
      if (m) {
        requireValue(remaining === 0, '日期跨列尚未完整');
        const month = Number(m[1]), day = Number(m[2]);
        const year = pageYear + (pageMonth >= 10 && month <= 3 ? 1 : pageMonth <= 3 && month >= 10 ? -1 : 0);
        date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        requireValue(validDate(date), '不合法日期');
        const span = attr(cells[0], 'rowspan') || '1';
        requireValue(/^[1-9]\d?$/.test(span) && Number(span) <= 20, '不合法日期跨列');
        remaining = Number(span);
        cells.shift();
      }
      requireValue(date && remaining > 0 && cells.length === 1, '場次列缺漏或格式改變');
      const value = clean(cells[0]).replaceAll('：', ':');
      requireValue(/^\d{1,2}:\d{2}(?:\s+\d{1,2}:\d{2})*$/.test(value), '不合法時間');
      for (const raw of value.split(/\s+/)) {
        const [hour, minute] = raw.split(':').map(Number);
        requireValue(hour < 24 && minute < 60, '不合法時間');
        const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
        const key = `${date}|${time}`;
        requireValue(!seen.has(key), '重複場次');
        seen.add(key);
        records.push({ source: 'arthouse2', cinema: '光點台北電影院', area: '台北市', movie, movieEn,
          rating, date, time, hall: null, tags, url });
      }
      remaining--;
    }
    requireValue(remaining === 0, '日期跨列不完整');
  }
  return records;
}

export async function fetchSpotTaipei({ fetchPage = politeFetch, today = todayISO() } = {}) {
  const urls = discoverSpotMovies(await fetchPage(BASE + '/'));
  const seen = new Set(), result = [];
  async function add(url, html) {
    if (seen.has(url)) return;
    const rows = parseSpotMovie(html ?? await fetchPage(url), { url });
    seen.add(url);
    result.push(...rows);
  }
  // All homepage-linked films are required, even when their URLs are from last month.
  for (const url of urls) await add(url);
  const month = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  for (let offset = 0; offset < 2; offset++) {
    const d = new Date(month); d.setUTCMonth(d.getUTCMonth() + offset);
    const ym = d.toISOString().slice(0, 7).replace('-', '');
    // Preserve the existing bounded preview-page discovery for upcoming films.
    // Only 404 ends a month; transport errors must not look like a complete refresh.
    for (let n = 1; n <= 20; n++) {
      const url = `${BASE}/movies/${ym}/m${n}/movies${ym}_m${n}.html`;
      if (seen.has(url)) continue;
      let html;
      try { html = await fetchPage(url); }
      catch (error) { if (/HTTP 404\b/.test(error.message)) break; throw error; }
      await add(url, html);
    }
  }
  const unique = new Map();
  for (const r of result.filter(r => r.date >= today)) {
    const key = `${r.date}|${r.time}`;
    const before = unique.get(key);
    requireValue(!before || before.movie === r.movie, '同一時間對到不同電影');
    if (!before) unique.set(key, r);
  }
  requireValue(unique.size > 0, '未取得目前場次');
  return [...unique.values()];
}
