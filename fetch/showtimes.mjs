import { politeFetch, saveRecords } from '../lib/common.mjs';
import { parseShowtimes, SHOWTIMES_API } from '../lib/showtimes.mjs';

const { payload } = await politeFetch(SHOWTIMES_API, { asJson: true });
const records = parseShowtimes(payload);
if (!records.length) throw new Error('秀泰無有效場次');
await saveRecords(new URL('../data/showtimes.json', import.meta.url).pathname, records);
