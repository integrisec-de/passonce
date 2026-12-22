'use strict';
// Start:  npm test   (keine Abhaengigkeiten, eigene Datenbank im Temp-Ordner)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');

async function start(t, env = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passonce-'))) {
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DB_PATH: path.join(dir, 'secrets.db'), RATE_LIMIT_PER_MIN: '1000', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null) { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', reject); });
  const base = `http://127.0.0.1:${port}`;
  const post = (p, body, headers = {}) =>
    fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { base, port, dir, post };
}

const onDisk = (dir, needle) => fs.readdirSync(dir).filter((f) => fs.readFileSync(path.join(dir, f)).includes(needle));

for (const size of [90, 60000]) {
  test(`Abruf entfernt den Ciphertext von der Platte (${size} Byte)`, async (t) => {
    const s = await start(t);
    const other = crypto.randomBytes(90).toString('base64');
    await s.post('/api/secrets', { ciphertext: other, iv: 'AAAA' });
    const ciphertext = crypto.randomBytes(size).toString('base64');
    const needle = ciphertext.slice(0, 60);
    const { id } = await (await s.post('/api/secrets', { ciphertext, iv: 'AAAA' })).json();
    assert.notDeepEqual(onDisk(s.dir, needle), []);
    const r = await s.post(`/api/secrets/${id}/reveal`, {});
    assert.equal((await r.json()).ciphertext, ciphertext);
    assert.deepEqual(onDisk(s.dir, needle), []);
    assert.deepEqual(onDisk(s.dir, ciphertext.slice(-60)), []);
    assert.equal((await s.post(`/api/secrets/${id}/reveal`, {})).status, 404);
    assert.notDeepEqual(onDisk(s.dir, other), [], 'andere Geheimnisse bleiben erhalten');
  });
}

test('Start entfernt Reste aelterer Versionen und Abgelaufenes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passonce-'));
  const db = new DatabaseSync(path.join(dir, 'secrets.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = OFF;');
  db.exec(fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8'));
  const now = Math.floor(Date.now() / 1000);
  const ins = db.prepare('INSERT INTO secrets (id_hash, ciphertext, iv, expires_at, created_at) VALUES (?, ?, ?, ?, ?)');
  const rnd = () => crypto.randomBytes(90).toString('base64');
  const [burned, expired, valid] = [rnd(), rnd(), rnd()];
  ins.run('a', burned, 'AAAA', now + 999, now);
  ins.run('b', expired, 'AAAA', now - 1, now);
  ins.run('c', valid, 'AAAA', now + 999, now);
  db.exec("DELETE FROM secrets WHERE id_hash = 'a'");
  db.close();
  assert.notDeepEqual(onDisk(dir, burned), [], 'Voraussetzung: Rest ist vorhanden');
  await start(t, {}, dir);
  assert.deepEqual(onDisk(dir, burned), []);
  assert.deepEqual(onDisk(dir, expired), []);
  assert.notDeepEqual(onDisk(dir, valid), []);
});

test('Parallele Abrufe: genau einer bekommt das Geheimnis', async (t) => {
  const s = await start(t);
  const { id } = await (await s.post('/api/secrets', { ciphertext: 'QUJD', iv: 'AAAA' })).json();
  const codes = await Promise.all(Array.from({ length: 12 }, () => s.post(`/api/secrets/${id}/reveal`, {}).then((r) => r.status)));
  assert.equal(codes.filter((c) => c === 200).length, 1);
});

test('Falsches Passwort verbrennt das Geheimnis nicht', async (t) => {
  const s = await start(t);
  const verifier = 'a'.repeat(64);
  const { id } = await (await s.post('/api/secrets', { ciphertext: 'QUJD', iv: 'AAAA', salt: 'AAAA', verifier, needs_passphrase: true })).json();
  assert.equal((await s.post(`/api/secrets/${id}/reveal`, { verifier: 'b'.repeat(64) })).status, 403);
  assert.equal((await s.post(`/api/secrets/${id}/reveal`, { verifier })).status, 200);
});

async function allowed(s, xff) {
  let ok = 0;
  for (let i = 1; i <= 10; i++) {
    const r = await fetch(`${s.base}/api/secrets/zzzzzzzzzzzz/meta`, { headers: { 'x-forwarded-for': xff(i) } });
    if (r.status === 200) ok++;
  }
  return ok;
}
// Der Zaehler gilt je Kalenderminute: nicht ueber einen Minutenwechsel messen.
async function awayFromMinuteEdge() {
  const left = 60000 - (Date.now() % 60000);
  if (left < 5000) await new Promise((r) => setTimeout(r, left + 50));
}

test('Anfragen-Limit: vorangestellte Adressen in X-Forwarded-For zaehlen nicht', async (t) => {
  const s = await start(t, { RATE_LIMIT_PER_MIN: '5' });
  await awayFromMinuteEdge();
  assert.equal(await allowed(s, (i) => `10.0.0.${i}, 192.0.2.1`), 5);
  assert.equal(await allowed(s, (i) => `192.0.2.${100 + i}`), 10, 'verschiedene Besucher teilen sich kein Limit');
});

test('Anfragen-Limit: TRUSTED_PROXY_HOPS 0 und 2', async (t) => {
  const none = await start(t, { RATE_LIMIT_PER_MIN: '5', TRUSTED_PROXY_HOPS: '0' });
  const two = await start(t, { RATE_LIMIT_PER_MIN: '5', TRUSTED_PROXY_HOPS: '2' });
  await awayFromMinuteEdge();
  assert.equal(await allowed(none, (i) => `192.0.2.${i}`), 5);
  assert.equal(await allowed(two, (i) => `10.0.0.${i}, 192.0.2.1, 198.51.100.1`), 5);
});

test('Server-Encrypt: Umlaut an der Paketgrenze bleibt erhalten', async (t) => {
  const s = await start(t, { ALLOW_SERVER_ENCRYPT: 'true', API_TOKEN: 'test', BASE_URL: 'https://secret.example.com' });
  const body = Buffer.from('{"secret":"Zugang für Müller"}');
  const cut = body.indexOf(Buffer.from('ü')) + 1;
  const raw = await new Promise((resolve, reject) => {
    let out = '';
    const c = net.connect(s.port, '127.0.0.1', () => {
      c.write(`POST /api/secrets/plain HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer test\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
      c.write(body.subarray(0, cut));
      setTimeout(() => c.write(body.subarray(cut)), 200);
    });
    c.on('data', (d) => { out += d; }).on('end', () => resolve(out)).on('error', reject);
  });
  const [id, key] = raw.match(/#([\w-]+\.[\w-]+)/)[1].split('.');
  const { ciphertext, iv } = await (await s.post(`/api/secrets/${id}/reveal`, {})).json();
  const buf = Buffer.from(ciphertext, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), Buffer.from(iv, 'base64'));
  d.setAuthTag(buf.subarray(-16));
  assert.equal(d.update(buf.subarray(0, -16), null, 'utf8') + d.final('utf8'), 'Zugang für Müller');
});

test('Seiten: strenge CSP, keine Inline-Skripte, nichts ausserhalb von public/', async (t) => {
  const s = await start(t);
  for (const p of ['/', '/s/']) {
    const r = await fetch(s.base + p);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self';/);
    assert.doesNotMatch(await r.text(), /<script(?![^>]*\bsrc=)[^>]*>|\son\w+=/i);
  }
  for (const p of ['/create.js', '/reveal.js', '/secret-tool.js']) assert.equal((await fetch(s.base + p)).status, 200);
  for (const p of ['/.env', '/server.js', '/..%2fserver.js', '/data/secrets.db']) assert.equal((await fetch(s.base + p)).status, 404);
});
