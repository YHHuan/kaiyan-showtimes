// 喜樂時代影城：官方乾淨 JSON API（分店→片單→日期→場次）
//
// 註：www.centuryasia.com.tw 的 GetMovieNow API 只有南港店（Nangang）回得出資料，
// 永和（Beyond）、今日（Ximen）、高雄（Kaohsiung）都回 {status:false, msg:"查無資料"}——
// 逆向確認這三店其實正常有場次，只是掛在另一個子網域的舊售票系統
// ticket.centuryasia.com.tw/<分店代碼小寫>/，走「片單頁 → 逐片逐日 POST 場次 AJAX」的流程：
//   1. GET  /<siteFolder>/index.aspx                                   拿片單（ProgramID + 片名）
//   2. POST /<siteFolder>/ImportOldMovieWeb/ajax/Program_ShowMovieTime.ashx
//      body: ProgramID / Date / Location（留空＝全部廳）/ CodeControl（留空＝不篩版本）
//      → 回傳當天各廳場次；此站前端日期選單固定顯示「今天起 14 天」，故直接迴圈 14 天。
// 全程唯讀 GET/POST 查詢頁與查詢用 AJAX，不觸碰 buyticket_process 等下單流程。
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { politeFetch, saveRecords, normTitle, todayISO } from '../lib/common.mjs';
import { refreshCinemas } from '../lib/source-refresh.mjs';
import { identifyMovie } from '../lib/movie-identity.mjs';
import { parseCenturyMovieEvidence } from '../lib/schedule-parsers.mjs';

const BASE = 'https://www.centuryasia.com.tw/Movie';
const TICKET_BASE = 'https://ticket.centuryasia.com.tw';
const AREA = { Nangang: '台北市', Ximen: '台北市', Beyond: '新北市', Kaohsiung: '高雄市' };
// www API 有資料的店，走原本乾淨 JSON 流程；其餘走 ticket 子網域舊系統（值＝網址資料夾，小寫）
const TICKET_SITE_FOLDER = { Beyond: 'beyond', Ximen: 'ximen', Kaohsiung: 'kaohsiung' };
const TICKET_DAYS = 14; // 售票頁日期選單實測固定顯示今天起 14 天

export async function fetchCenturyAsia({ previous = [], status = {}, fetchPage = politeFetch,
  today = todayISO(), timestamp, log = console.log } = {}) {
  const response = await fetchPage(BASE + '/GetTheaterList', { asJson: true });
  if (!Array.isArray(response?.Data) || response.status === false) throw new Error('喜樂時代分館清單無效');
  const theaters = response.Data.filter(t => t.item_value);
  if (!theaters.length || theaters.some(t => !Object.hasOwn(AREA, t.item_value) || !t.item_name)
    || new Set(theaters.map(t => t.item_value)).size !== theaters.length) throw new Error('喜樂時代分館清單未通過核對');
  return refreshCinemas({ source: 'centuryasia', previous, status, today, timestamp, log,
    loaders: theaters.map(th => {
      const cinema = '喜樂時代影城 ' + th.item_name;
      return { cinema, area: AREA[th.item_value], url: 'https://www.centuryasia.com.tw/', load: () =>
        TICKET_SITE_FOLDER[th.item_value]
          ? fetchViaTicketSite(th.item_value, cinema, fetchPage, today)
          : fetchViaMovieNowApi(th.item_value, cinema, fetchPage) };
    }),
  });
}

async function main() {
  const path = fileURLToPath(new URL('../data/centuryasia.json', import.meta.url));
  let previous = [], status = {};
  try { previous = JSON.parse(await readFile(path, 'utf8')); } catch {}
  try { status = JSON.parse(await readFile(new URL('../data/_status.json', import.meta.url), 'utf8')); } catch {}
  const { records, cinemas } = await fetchCenturyAsia({ previous, status });
  await saveRecords(path, records, { cinemas, parserVersion: 2 });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

// www.centuryasia.com.tw 乾淨 JSON API：分店→片單→日期→場次
async function fetchViaMovieNowApi(siteCode, cinema, fetchPage) {
  const records = [];
  const getData = async url => {
    const response = await fetchPage(url, { asJson: true });
    if (!Array.isArray(response?.Data) || response.status === false) throw new Error('喜樂時代場次 API 回應不完整');
    return response.Data;
  };
  const rawMovies = await getData(`${BASE}/GetMovieNow/${siteCode}`);
  for (const mv of (rawMovies || []).filter((m) => m.item_value)) {
    const rawDates = await getData(`${BASE}/GetMovieDate/${siteCode}/${mv.item_value}`);
    for (const dt of (rawDates || []).filter((d) => d.item_value)) {
      const times = await getData(`${BASE}/GetMovieTime/${siteCode}/${mv.item_value}/${dt.item_value}`);
      for (const s of times || []) {
        const tag = (s.showname?.match(/\(([^)]+)\)/) || [])[1] || null;
        // API 偶爾回缺 ShowDate/ShowTime 的雜訊列：時間從 showname 補、日期用查詢參數補
        const time = s.ShowTime || (s.showname?.match(/^(\d{1,2}:\d{2})/) || [])[1];
        if (!time && /請選擇/.test(s.showname || '')) continue;
        if (!/^\d{1,2}:\d{2}$/.test(time || '') || (s.ShowDate && s.ShowDate !== dt.item_value)) {
          throw new Error('喜樂時代場次日期或時間無法核對');
        }
        records.push({
          source: 'centuryasia',
          cinema,
          area: AREA[siteCode] || '',
          movie: normTitle(mv.item_name),
          sourceMovieId: String(mv.item_value),
          date: s.ShowDate || dt.item_value,
          time: time.padStart(5, '0'),
          hall: s.hall || null,
          tags: tag ? [tag] : [],
          url: 'https://www.centuryasia.com.tw/',
        });
      }
    }
  }
  return records;
}

// ticket.centuryasia.com.tw 舊售票系統：片單頁 + 逐片逐日 AJAX 場次查詢
async function fetchViaTicketSite(siteCode, cinema, fetchPage, today) {
  const records = [];
  const folder = TICKET_SITE_FOLDER[siteCode];
  const indexUrl = `${TICKET_BASE}/${folder}/index.aspx`;
  const indexHtml = await fetchPage(indexUrl);
  const movieRe = /movie_timetable\.aspx\?ProgramID=(\d+)&amp;TimeDetail=False"><img src="Uploads\/\d+\.jpg"\s*\/><\/a><div class="trn_text">\s*<div class="trn_mn">\s*<span>([^<]+)<\/span>/g;
  const movies = [];
  const seenId = new Set();
  for (const m of indexHtml.matchAll(movieRe)) {
    if (seenId.has(m[1])) continue;
    seenId.add(m[1]);
    movies.push({ id: m[1], title: m[2] });
  }

  const ashxUrl = `${TICKET_BASE}/${folder}/ImportOldMovieWeb/ajax/Program_ShowMovieTime.ashx`;
  for (const mv of movies) {
    let sourceRuntimeMin = null;
    if (identifyMovie({ movie: mv.title }).uncertain) {
      try {
        const html = await fetchPage(`${TICKET_BASE}/${folder}/movie_timetable.aspx?ProgramID=${mv.id}&TimeDetail=True`);
        sourceRuntimeMin = parseCenturyMovieEvidence(html, { id: mv.id, movie: mv.title });
      } catch (e) { console.log(`  ${cinema} ${mv.title}：版本仍待確認，${e.message}`); }
    }
    for (let d = 0; d < TICKET_DAYS; d++) {
      const date = new Date(Date.parse(today + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
      const rooms = await fetchPage(ashxUrl, {
        asJson: true,
        method: 'POST',
        form: { ProgramID: mv.id, Date: date, Location: '', CodeControl: '' },
        headers: { Referer: `${TICKET_BASE}/${folder}/movie_timetable.aspx?ProgramID=${mv.id}` },
      });
      if (!Array.isArray(rooms)) throw new Error('喜樂時代舊售票場次回應不完整');
      for (const room of rooms || []) {
        for (const s of room.mytime || []) {
          if (!s.ShowTime) continue;
          const tags = [room.progsubid, s.Language].filter(Boolean);
          records.push({
            source: 'centuryasia',
            cinema,
            area: AREA[siteCode] || '',
            movie: normTitle(mv.title),
            sourceMovieId: `${folder}:${mv.id}`,
            sourceRuntimeMin,
            date,
            time: s.ShowTime,
            hall: room.RoomName || null,
            tags,
            url: indexUrl,
          });
        }
      }
    }
  }
  return records;
}
