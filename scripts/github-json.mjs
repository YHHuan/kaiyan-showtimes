import { spawn } from 'node:child_process';
import { LOCAL_REPOSITORY } from '../lib/local-skcinemas.mjs';

// token 由現有 gh 登入管理；不讀取、不輸出，也不放在指令列或公開 JSON。
export function github(method, endpoint, body) {
  return new Promise((resolve, reject) => {
    const args = ['api', '--hostname', 'github.com', '--method', method,
      `repos/${LOCAL_REPOSITORY}/${endpoint}`, '-H', 'Accept: application/vnd.github+json'];
    if (body !== undefined) args.push('--input', '-');
    const child = spawn('gh', args, { env: { ...process.env, GH_DEBUG: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const output = [], errors = [];
    let size = 0;
    const timeout = setTimeout(() => child.kill('SIGTERM'), 30000);
    child.on('error', e => { clearTimeout(timeout); reject(e); });
    child.stdout.on('data', b => { size += b.length; if (size > 4_000_000) child.kill('SIGTERM'); else output.push(b); });
    child.stderr.on('data', b => { if (errors.length < 20) errors.push(b); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0) {
        const status = Number(Buffer.concat(errors).toString('utf8').match(/HTTP (\d{3})/)?.[1]) || 0;
        reject(Object.assign(new Error(`GitHub ${method} ${endpoint.split('?')[0]} 失敗（${status || '連線或登入'}）`), { status }));
      } else {
        try { resolve(JSON.parse(Buffer.concat(output).toString('utf8'))); } catch { reject(new Error('GitHub 未回傳 JSON')); }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
