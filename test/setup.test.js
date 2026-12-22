'use strict';
// setup.sh mit einem nachgebauten "docker": Es wird nichts gebaut oder gestartet.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const opts = { skip: process.platform === 'win32' ? 'braucht bash' : false };

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passonce-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(ROOT, 'setup.sh'), path.join(dir, 'setup.sh'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'docker'),
    '#!/bin/sh\necho "$*" >> "$CALLS"\ncase "$*" in *" exec "*) exit "$READY";; esac\nexit 0\n', { mode: 0o755 });
  const calls = path.join(dir, 'calls');
  return {
    env: () => fs.readFileSync(path.join(dir, '.env'), 'utf8'),
    hasEnv: () => fs.existsSync(path.join(dir, '.env')),
    writeEnv: (s) => fs.writeFileSync(path.join(dir, '.env'), s),
    calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : ''),
    run: (args, ready = '0') => spawnSync('bash', ['setup.sh', ...args], {
      cwd: dir, encoding: 'utf8',
      env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls, READY: ready, SETUP_WAIT: '1' },
    }),
  };
}

test('Domain: BASE_URL wird abgeleitet, Dienst wird gestartet und geprueft', opts, (t) => {
  const s = sandbox(t);
  const r = s.run(['--domain', 'secret.example.com', '--server-encrypt', '-y']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(s.env(), /^BASE_URL=https:\/\/secret\.example\.com$/m);
  assert.match(s.calls(), /compose pull caddy\n[^]*compose build --pull\n[^]*compose up -d\n[^]*compose exec /);
  assert.match(r.stdout, /PassOnce läuft/);
});

test(':80 mit Server-API ohne Adresse: klare Meldung, keine .env, kein Start', opts, (t) => {
  const s = sandbox(t);
  const r = s.run(['--domain', ':80', '--server-encrypt', '-y']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--base-url/);
  assert.equal(s.hasEnv(), false);
  assert.doesNotMatch(s.calls(), / up /);
});

test(':80 mit Server-API und --base-url', opts, (t) => {
  const s = sandbox(t);
  const r = s.run(['--domain', ':80', '--server-encrypt', '--base-url', 'http://192.0.2.10:8080', '-y']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(s.env(), /^BASE_URL=http:\/\/192\.0\.2\.10:8080$/m);
});

test('ungueltige --base-url wird abgelehnt', opts, (t) => {
  for (const url of ['192.0.2.10', 'http://x;id', 'http://$(id)', 'http://a b']) {
    const s = sandbox(t);
    assert.equal(s.run(['--domain', ':80', '--server-encrypt', '--base-url', url, '-y']).status, 1, url);
    assert.equal(s.hasEnv(), false, url);
  }
});

test(':80 ohne Server-API braucht keine Adresse', opts, (t) => {
  assert.equal(sandbox(t).run(['--domain', ':80', '-y']).status, 0);
});

test('bestehende .env ohne BASE_URL wird erkannt', opts, (t) => {
  const s = sandbox(t);
  s.writeEnv('SITE_ADDRESS=:80\nALLOW_SERVER_ENCRYPT=true\nAPI_TOKEN=x\nBASE_URL=\n');
  const r = s.run(['-y']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /BASE_URL/);
});

test('Dienst antwortet nicht: kein "läuft", Exit-Code 1', opts, (t) => {
  const s = sandbox(t);
  const r = s.run(['--domain', ':80', '-y'], '1');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /PassOnce läuft/);
  assert.match(r.stderr, /antwortet nicht/);
});
