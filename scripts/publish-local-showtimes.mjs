import { github } from './github-json.mjs';
import { politeFetch } from '../lib/common.mjs';
import { parseShowtimes, SHOWTIMES_API } from '../lib/showtimes.mjs';
import { BRANCH, FILE, encodeSchedule } from '../lib/local-showtimes.mjs';
import { localUploadDue } from '../lib/local-skcinemas.mjs';

const flags = new Set(process.argv.slice(2));
if (process.env.GITHUB_ACTIONS || [...flags].some(f => !['--publish', '--bootstrap', '--if-due'].includes(f)))
  throw new Error('限本機使用 --publish、--bootstrap、--if-due');
let fileSha;
if (flags.has('--publish')) {
  let ref;
  try { ref = await github('GET', 'git/ref/heads/' + BRANCH); }
  catch (e) { if (e.status !== 404 || !flags.has('--bootstrap')) throw e; }
  if (ref) {
    const previous = await github('GET', 'git/commits/' + ref.object.sha);
    const tree = await github('GET', 'git/trees/' + previous.tree.sha);
    const file = tree.tree[0];
    if (tree.truncated || tree.tree.length !== 1 || file.path !== FILE || file.type !== 'blob' || file.mode !== '100644')
      throw new Error('秀泰資料分支含預期外內容');
    fileSha = file.sha;
    if (flags.has('--if-due') && !localUploadDue(previous.committer.date)) {
      console.log('本時段秀泰已上傳');
      process.exit(0);
    }
  }
}
const { payload } = await politeFetch(SHOWTIMES_API, { asJson: true });
const fetchedAt = new Date().toISOString();
const records = parseShowtimes(payload);
const content = encodeSchedule(records, fetchedAt);
console.log('本機秀泰', records.length, '筆', Buffer.byteLength(content), 'bytes');
if (!flags.has('--publish')) process.exit(0);
const committer = { name: 'Kaiyan local collector', email: 'kaiyan-local@users.noreply.github.com' };
const message = '更新本機秀泰場次 ' + fetchedAt + ' [skip ci]';
if (!fileSha) {
  const tree = await github('POST', 'git/trees', { tree: [{ path: FILE, mode: '100644', type: 'blob', content }] });
  const commit = await github('POST', 'git/commits', { message, tree: tree.sha, parents: [], author: committer, committer });
  await github('POST', 'git/refs', { ref: 'refs/heads/' + BRANCH, sha: commit.sha });
  console.log('已建立秀泰快照', commit.sha);
} else {
  const result = await github('PUT', 'contents/' + FILE, { message, branch: BRANCH, sha: fileSha,
    content: Buffer.from(content).toString('base64'), committer });
  console.log('已更新秀泰快照', result.commit.sha);
}
