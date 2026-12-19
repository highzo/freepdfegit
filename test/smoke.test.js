'use strict';
/* freepdfegit 离线冒烟测试：零依赖，用 Node 内置 node:test 跑。
 * 守住「本地服务能起、页面能返回、批量水印验收钩子在」这几条真底线。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');

function getRaw(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('request timeout: ' + pathname)));
  });
}

test('package metadata and batch-watermark entry remain wired', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'freepdfegit');
  assert.equal(pkg.main, 'main.js');
  assert.ok(pkg.scripts && pkg.scripts.start, 'missing start script');

  const tools = fs.readFileSync(path.join(ROOT, 'src', 'tools.js'), 'utf8');
  assert.match(tools, /async function batchWatermark/, 'batch watermark implementation must exist');
  assert.match(tools, /batchwm:\s*batchWatermarkDialog/, 'batch watermark must be reachable from the UI');
  const e2e = fs.readFileSync(path.join(ROOT, 'src', 'e2e.js'), 'utf8');
  assert.match(e2e, /e2e=1/, 'generic e2e self-verification hook must exist');
});

test('local server serves the app shell and answers /api/ping', async () => {
  const { start } = require(path.join(ROOT, 'server.js'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freepdfegit-ci-'));
  const { server, port } = await start({ port: 0, outDir });
  try {
    const page = await getRaw(port, '/');
    assert.equal(page.status, 200);
    assert.match(page.body, /<!DOCTYPE|<html/i, 'root must serve the app shell');

    const ping = await getRaw(port, '/api/ping');
    assert.equal(ping.status, 200);
    const body = JSON.parse(ping.body);
    assert.equal(body.ok, true);
    assert.equal(body.app, 'freepdfegit');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
