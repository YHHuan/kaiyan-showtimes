// 與場次來源分開，某家連線失敗仍要更新其他影城的位置。
export async function collectLocations(sources, warn = console.warn) {
  for (const fetchSource of sources) {
    try {
      await fetchSource();
    } catch (error) {
      warn(`影城位置 ${fetchSource.name} 更新失敗，保留快取：${error.message.split('\n')[0]}`);
    }
  }
}

export const hasLocation = row => Number.isFinite(row?.lat) && Number.isFinite(row?.lng)
  && row.lat >= 21.5 && row.lat <= 25.5 && row.lng >= 119.3 && row.lng <= 122.2;

export function mergeLocations(previous, current) {
  const result = { ...previous };
  for (const [name, row] of Object.entries(current)) {
    const old = previous[name];
    if (hasLocation(row)) result[name] = row;
    else if (hasLocation(old) && (!row.address || !old.address || old.address === row.address)) {
      result[name] = { ...old, phone: row.phone || old.phone, keptFromPrevious: true };
      if (row.addressCheckedAt) result[name].addressCheckedAt = row.addressCheckedAt;
    } else result[name] = { ...row, lat: null, lng: null };
  }
  return result;
}
