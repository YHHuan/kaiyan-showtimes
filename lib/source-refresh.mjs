// Commit each cinema atomically. A failed sibling must not discard a successful
// cinema or give retained rows a new timestamp that suppresses fresher backups.
export async function refreshCinemas({ source, loaders, previous = [], status = {}, today,
  timestamp = () => new Date().toISOString(), log = console.log }) {
  const validRow = r => {
    const dateTime = Date.parse(r.date + 'T00:00:00Z');
    const time = /^(\d{2}):(\d{2})$/.exec(r.time || '');
    return /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(dateTime)
      && new Date(dateTime).toISOString().slice(0, 10) === r.date
      && time && Number(time[1]) < 48 && Number(time[2]) < 60 && r.movie;
  };
  const records = [], cinemas = {};
  for (const { cinema, area, url, load } of loaders) {
    const old = status[source]?.cinemas?.[cinema];
    try {
      const fresh = await load();
      if (!Array.isArray(fresh) || !fresh.length || fresh.some(r => r.source !== source || r.cinema !== cinema || !validRow(r))) {
        throw new Error('未取得完整可核對的場次');
      }
      const stamp = timestamp();
      records.push(...fresh.map(r => ({ ...r, fetchedAt: stamp })));
      cinemas[cinema] = { area, url, state: 'ok', lastSuccessAt: stamp, failedDates: [] };
      log(`  ${cinema}: ${fresh.length} 筆`);
    } catch (error) {
      const stamp = old?.lastSuccessAt || status[source]?.fetchedAt || '1970-01-01T00:00:00Z';
      const retained = previous.filter(r => r.cinema === cinema && r.date >= today)
        .map(r => ({ ...r, fetchedAt: r.fetchedAt || stamp }));
      records.push(...retained);
      cinemas[cinema] = { area, url, state: 'failed', lastSuccessAt: stamp,
        failedDates: [...new Set([today, ...retained.map(r => r.date)])].sort(), error: error.message };
      log(`  ${cinema}: 抓取失敗，保留原時間的 ${retained.length} 筆；${error.message}`);
    }
  }
  return { records, cinemas };
}
