'use strict';

/**
 * verifyMatsyaSetup.cjs — the Backup panel, its channels, and the run that depends on them (Section 215)
 *
 * The claims that matter most are negative, so they are checked by LOOKING, not by reading code:
 * the phrase is in exactly one reply, the secret is destroyed before begin returns, nothing written
 * to disk contains the phrase or the secret, and a phrase replaced in the panel is impossible.
 *
 * The last section is the one that answers "does this make backups happen": what the panel writes
 * is handed to matsyaRun, which must accept it and refuse a key that is not the phrase on record.
 */

const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const setup = require(path.join(ROOT, 'electron/lib/matsyaSetup.cjs'));
const ipc = require(path.join(ROOT, 'electron/ipc/matsya.cjs'));
const mk = require(path.join(ROOT, 'electron/lib/matsyaKey.cjs'));
const rec = require(path.join(ROOT, 'electron/lib/matsyaPhraseRecord.cjs'));
const keyStore = require(path.join(ROOT, 'electron/lib/matsyaKeyStore.cjs'));
const matsyaRun = require(path.join(ROOT, 'electron/lib/matsyaRun.cjs'));

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.warn(`  PASS  ${name}`); return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
const section = (s) => console.warn(`\n  -- ${s} --`);

// A REAL cipher standing in for the vault: AES-256-GCM with a fixed vault key.
const VAULT = crypto.randomBytes(32);
const encrypt = (buf) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', VAULT, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};
const decrypt = (buf) => {
  const dc = crypto.createDecipheriv('aes-256-gcm', VAULT, buf.subarray(0, 12));
  dc.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([dc.update(buf.subarray(28)), dc.final()]);
};
const absent = { present: false, fingerprint: null, error: null };

console.warn('\n  MATSYA BACKUP PANEL (Section 215)\n');

// ─── 1. begin ────────────────────────────────────────────────────────────────────────────────────
section('generating: shown once, secret destroyed');
{
  check('a locked vault refuses', setup.begin({ record: absent, unlocked: false }).ok === false);
  let captured = null;
  const gen = () => { captured = mk.generatePhrase(); return captured; };
  const r = setup.begin({ record: absent, unlocked: true, generate: gen, now: () => 1000 });
  check('an unlocked vault with no record generates', r.ok === true && typeof r.phrase === 'string', JSON.stringify(r).slice(0, 120));
  check('the pending fingerprint is the phrase\'s own', r.pending.fingerprint === mk.fingerprint(mk.parsePhrase(r.phrase).secret));
  check('THE SECRET IS DESTROYED before begin returns', captured.secret.every((b) => b === 0));
  check('the pending state holds no phrase and no secret',
    !JSON.stringify(r.pending).includes(r.phrase) && Object.keys(r.pending).sort().join() === 'attempts,expiresAt,fingerprint',
    JSON.stringify(r.pending));
  check('it expires in fifteen minutes', r.pending.expiresAt === 1000 + setup.PENDING_TTL_MS);
}
{
  const present = { present: true, fingerprint: 'AAAA-BBBB-CCCC-DDDD', error: null };
  const r = setup.begin({ record: present, unlocked: true });
  check('an EXISTING phrase is never replaced from the panel', r.ok === false && r.existing === true, JSON.stringify(r));
  check('and the refusal points at Enable instead', /Enable automatic backups/.test(r.error));
  const unreadable = { present: true, fingerprint: null, error: 'unreadable: EACCES' };
  const u = setup.begin({ record: unreadable, unlocked: true });
  check('an UNREADABLE record is refused too, never read as absent', u.ok === false && /cannot be read/.test(u.error), u.error);
}

// ─── 2. finish ───────────────────────────────────────────────────────────────────────────────────
section('typing it back');
const shown = setup.begin({ record: absent, unlocked: true, now: () => 1000 });
const P = shown.phrase;
const finishWith = (typed, over = {}) => setup.finish({ typed, pending: shown.pending, record: absent, unlocked: true, encrypt, now: () => 2000, ...over });
{
  const r = finishWith(P);
  check('the exact phrase is accepted', r.ok === true, JSON.stringify(r).slice(0, 160));
  check('the pending state is spent', r.pending === null);
  check('the record names the fingerprint', JSON.parse(r.recordText).fingerprint === shown.fingerprint);
  check('the key record carries the same fingerprint', r.keyRecord.fingerprint === shown.fingerprint);
  check('NEITHER FILE contains the phrase', !r.recordText.includes(P) && !JSON.stringify(r.keyRecord).includes(P));
  check('nor the phrase without its dashes', !r.recordText.includes(P.replace(/-/g, '')) && !JSON.stringify(r.keyRecord).includes(P.replace(/-/g, '')));
  const secret = mk.parsePhrase(P).secret;
  check('nor the secret in hex or base64',
    ![secret.toString('hex'), secret.toString('base64')].some((s) => r.recordText.includes(s) || JSON.stringify(r.keyRecord).includes(s)));
  const back = keyStore.unwrap({ record: r.keyRecord, decrypt, fingerprintOf: mk.fingerprint });
  check('the wrapped key opens with the vault and is the phrase\'s secret', back.ok === true && back.secret.equals(secret));
}
check('lower case with spaces for dashes is accepted, as on paper', finishWith(P.toLowerCase().replace(/-/g, ' ')).ok === true);
{
  const other = mk.generatePhrase().phrase;
  const r = finishWith(other);
  check('a VALID but different phrase is refused', r.ok === false && /not the one shown/.test(r.error), r.error);
  check('without naming which phrase it was', !r.error.includes(other) && !/[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/.test(r.error));
  check('and the attempt is counted, not reset', r.pending && r.pending.attempts === 1);
}
{
  const typo = `${P.slice(0, -1)}${P.endsWith('0') ? '1' : '0'}`;
  check('a copying mistake is caught by the check characters', finishWith(typo).ok === false);
}
{
  let pend = shown.pending;
  for (let i = 0; i < setup.MAX_ATTEMPTS; i += 1) pend = setup.finish({ typed: 'nope', pending: pend, record: absent, unlocked: true, encrypt, now: () => 2000 }).pending;
  check(`after ${setup.MAX_ATTEMPTS} wrong attempts the pending phrase is gone`, pend === null);
}
check('an expired phrase is refused', finishWith(P, { now: () => 1000 + setup.PENDING_TTL_MS + 1 }).ok === false);
check('and the refusal says to destroy the old paper', /destroy the paper/.test(finishWith(P, { now: () => 1000 + setup.PENDING_TTL_MS + 1 }).error));
check('with nothing pending, finish refuses', setup.finish({ typed: P, pending: null, record: absent, unlocked: true, encrypt }).ok === false);
check('a record that appeared meanwhile is NOT overwritten',
  finishWith(P, { record: { present: true, fingerprint: 'X', error: null } }).ok === false);
check('a vault locked meanwhile refuses', finishWith(P, { unlocked: false }).ok === false);
check('finish has no default cipher', (() => { try { setup.finish({ typed: P, pending: shown.pending, record: absent, unlocked: true }); return false; } catch { return true; } })());
{
  // The recovered secret must be destroyed once wrapped. The cipher receives the very Buffer, so a
  // capturing cipher can look at it afterwards — the only way to see inside without an accessor.
  let seenF = null; let seenE = null;
  finishWith(P, { encrypt: (b) => { seenF = b; return encrypt(b); } });
  check('finish destroys the recovered secret after wrapping it', !!seenF && seenF.every((x) => x === 0));
  const ex = mk.generatePhrase();
  setup.enable({ typed: ex.phrase, record: { present: true, fingerprint: ex.fingerprint, error: null }, unlocked: true,
    encrypt: (b) => { seenE = b; return encrypt(b); } });
  check('enable destroys it too', !!seenE && seenE.every((x) => x === 0));
}
check('a no-op cipher is refused rather than writing a readable key',
  (() => { try { finishWith(P, { encrypt: (b) => Buffer.from(b) }); return false; } catch { return true; } })());

// ─── 3. enable ───────────────────────────────────────────────────────────────────────────────────
section('enabling an existing phrase');
{
  const existing = mk.generatePhrase();
  const record = { present: true, fingerprint: existing.fingerprint, error: null };
  const ok = setup.enable({ typed: existing.phrase, record, unlocked: true, encrypt });
  check('the phrase on record enables backups', ok.ok === true && ok.keyRecord.fingerprint === existing.fingerprint);
  check('a different valid phrase is refused', setup.enable({ typed: mk.generatePhrase().phrase, record, unlocked: true, encrypt }).ok === false);
  check('no record: refused', setup.enable({ typed: existing.phrase, record: absent, unlocked: true, encrypt }).ok === false);
  // The refusal must say WHY. compare() alone would also refuse (it reads an errored record as
  // no-record), so a mutation deleting the explicit guard survived — but its message would tell master
  // "there is no record", which sends him to generate a phrase that orphans the one he has.
  const unreadable = setup.enable({ typed: existing.phrase, record: { present: true, fingerprint: null, error: 'bad' }, unlocked: true, encrypt });
  check('an unreadable record: refused', unreadable.ok === false);
  check('and the refusal says it cannot be read, not that there is no record', /cannot be read/.test(unreadable.error || ''), unreadable.error);
  check('locked: refused', setup.enable({ typed: existing.phrase, record, unlocked: false, encrypt }).ok === false);
}

// ─── 4. view ─────────────────────────────────────────────────────────────────────────────────────
section('the step the panel shows');
{
  const v = (f) => setup.view({ unlocked: true, destination: { ok: true, path: 'D:/B' }, now: () => 0, ...f }).step;
  check('nothing yet: generate', v({}) === 'generate');
  check('a phrase waiting: confirm', v({ pending: { fingerprint: 'A', expiresAt: 10 } }) === 'confirm');
  check('an expired wait falls back to generate', v({ pending: { fingerprint: 'A', expiresAt: -1 } }) === 'generate');
  check('phrase, no key: enable', v({ phraseRecorded: true, phraseFingerprint: 'A' }) === 'enable');
  check('phrase, wrong key: mismatch', v({ phraseRecorded: true, phraseFingerprint: 'A', keyStored: true, keyFingerprint: 'B' }) === 'mismatch');
  check('phrase and matching key: ready', v({ phraseRecorded: true, phraseFingerprint: 'A', keyStored: true, keyFingerprint: 'A' }) === 'ready');
  const shownView = setup.view({ pending: { fingerprint: 'A', expiresAt: 10, attempts: 3 }, now: () => 0 });
  check('the view exposes only the pending fingerprint and expiry', Object.keys(shownView.pending).sort().join() === 'expiresAt,fingerprint');
}

(async () => {
// ─── 5. the channels ─────────────────────────────────────────────────────────────────────────────
section('the channels');
function world({ unlocked = true, allow = () => true } = {}) {
  const files = new Map();
  const writes = [];
  const handlers = new Map();
  const runs = [];
  const state = require(path.join(ROOT, 'electron/lib/matsyaState.cjs'));
  ipc.register({ handle: (ch, fn) => handlers.set(ch, fn) }, {
    paths: () => ({ dataDir: 'C:/ud/data', phraseRecordPath: 'C:/ud/system/matsya-phrase.json', storedKeyPath: 'C:/ud/system/matsya-key.json' }),
    unlocked: () => unlocked,
    encrypt,
    // denyEvent's OWN injection points: the real decision runs, with a fake principal and matrix.
    gateOptions: { principal: () => ({ tier: 0 }), can: (_u, cap) => allow(null, cap) },
    runNow: async (name) => { runs.push(name); return { ok: true, note: 'skipped — test' }; },
    gather: (opts) => state.gather({ ...opts, platform: 'linux', statfs: () => { throw new Error('none'); }, destinationOverride: 'D:/Rama-Backups' }),
    exists: (p) => files.has(p),
    readText: (p) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p); },
    readDir: () => [],
    statfs: () => { throw new Error('none'); },
    mkdirp: () => {},
    writeAtomic: (p, t) => { writes.push(p); files.set(p, t); },
    now: () => 5000,
  });
  const call = (ch, body = {}, e = { sender: { id: 1 } }) => handlers.get(`matsya:${ch}`)(e, body);
  return { files, writes, handlers, runs, call };
}
{
  const w = world();
  check('six channels', w.handlers.size === 6, [...w.handlers.keys()].join());
  const replies = [];
  const keep = (r) => { replies.push(r); return r; };
  const s0 = keep(await w.call('status'));
  check('status starts at generate', s0.ok && s0.data.step === 'generate', JSON.stringify(s0).slice(0, 160));
  const b = keep(await w.call('begin'));
  check('begin returns the phrase', b.ok && typeof b.phrase === 'string');
  const s1 = keep(await w.call('status'));
  check('status now reports the confirm step', s1.data.step === 'confirm');
  check('status NEVER carries the phrase', !JSON.stringify(s1).includes(b.phrase));
  const bad = keep(await w.call('finish', { typed: mk.generatePhrase().phrase }));
  check('a wrong phrase writes nothing', bad.ok === false && w.writes.length === 0);
  const f = keep(await w.call('finish', { typed: b.phrase }));
  check('the right phrase saves', f.ok === true && f.data.step === 'ready', JSON.stringify(f).slice(0, 200));
  check('RECORD FIRST, THEN KEY', w.writes.join() === 'C:/ud/system/matsya-phrase.json,C:/ud/system/matsya-key.json', w.writes.join());
  check('no file on disk contains the phrase', ![...w.files.values()].some((t) => t.includes(b.phrase) || t.includes(b.phrase.replace(/-/g, ''))));
  check('apart from begin, no reply carries the phrase', !JSON.stringify(replies.filter((r) => r !== b)).includes(b.phrase));
  const again = await w.call('begin');
  check('a second begin is refused now a phrase exists', again.ok === false && /already exists/.test(again.error));
  const now = await w.call('backup-now');
  check('backup-now runs the SAME scheduled task', now.ok && w.runs.join() === 'matsya-snapshot', w.runs.join());
  check('and returns its result, a skip shown as a skip', now.result && now.result.note === 'skipped — test');
}
{
  const w = world();
  const b = await w.call('begin');
  await w.call('cancel');
  const f = await w.call('finish', { typed: b.phrase });
  check('cancel forgets the shown phrase: it can no longer be saved', f.ok === false && w.writes.length === 0);
}
{
  const w = world({ unlocked: false });
  const b = await w.call('begin');
  check('a locked vault refuses begin', b.ok === false && /locked/.test(b.error));
  check('and writes nothing', w.writes.length === 0);
  check('but status still answers', (await w.call('status')).ok === true);
  const bn = await w.call('backup-now');
  check('a locked vault refuses backup-now before the task is even asked', bn.ok === false && w.runs.length === 0);
}
{
  const asked = [];
  const w = world({ allow: (e, cap) => { asked.push(cap); return false; } });
  for (const ch of ['status', 'begin', 'finish', 'enable', 'cancel', 'backup-now']) {
    const r = await w.call(ch, { typed: 'x' });
    check(`a refused caller gets nothing from ${ch}`, r.ok === false && !('phrase' in r) && !('data' in r));
  }
  check('status asks for vault.read', asked[0] === 'vault.read');
  check('every other channel asks for vault.write', asked.slice(1).every((c) => c === 'vault.write'), asked.join());
  check('nothing was written for a refused caller', w.writes.length === 0 && w.runs.length === 0);
}
{
  // The CLI path: a record exists, no key. Enable repairs it.
  const w = world();
  const existing = mk.generatePhrase();
  w.files.set('C:/ud/system/matsya-phrase.json', rec.recordText(existing.fingerprint));
  check('a recorded phrase without a key shows the enable step', (await w.call('status')).data.step === 'enable');
  const e = await w.call('enable', { typed: existing.phrase });
  check('typing it enables automatic backups', e.ok === true && e.data.step === 'ready', JSON.stringify(e).slice(0, 160));
  check('and only the key was written — the record is untouched', w.writes.join() === 'C:/ud/system/matsya-key.json');
}

// ─── 6. what the panel writes, the run accepts — and nothing else ───────────────────────────────
section('the panel\'s output is what makes backups happen');
{
  const w = world();
  const b = await w.call('begin');
  await w.call('finish', { typed: b.phrase });
  const phraseRec = rec.readRecord({ readText: () => w.files.get('C:/ud/system/matsya-phrase.json') });
  const keyRec = JSON.parse(w.files.get('C:/ud/system/matsya-key.json'));
  const disk = new Map([['C:/ud/data/users.enc', Buffer.from('ciphertext-at-rest')]]);
  const norm = (p) => String(p).replace(/\\/g, '/');
  const deps = (over = {}) => ({
    unlocked: () => true,
    phraseRecord: () => ({ fingerprint: phraseRec.fingerprint }),
    storedKey: () => keyRec,
    unwrap: (record) => keyStore.unwrap({ record, decrypt, fingerprintOf: mk.fingerprint }),
    keysFrom: (secret) => { const salt = crypto.randomBytes(32); return { ...mk.deriveKeys(secret, salt), salt }; },
    destination: () => ({ ok: true, path: 'D:/Rama-Backups' }),
    dataDir: 'C:/ud/data',
    readDir: () => ['users.enc'],
    lstat: (p) => ({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => disk.has(norm(p)) }),
    read: (rel) => disk.get(norm(`C:/ud/${rel}`)),
    write: () => {},
    encrypt: (buf) => buf,
    digest: (buf) => crypto.createHash('sha256').update(buf).digest('hex'),
    ...over,
  });
  const r = matsyaRun.run(deps());
  check('THE SCHEDULED RUN ACCEPTS WHAT THE PANEL WROTE — a backup is taken', r.ok === true && r.written === 1, JSON.stringify(r));
  const old = mk.generatePhrase();
  const stale = keyStore.wrap({ secret: old.secret, fingerprint: old.fingerprint, encrypt });
  const r2 = matsyaRun.run(deps({ storedKey: () => stale }));
  check('and refuses a self-consistent key from ANOTHER phrase (the 205.4 disaster)', r2.ok === false && /not the phrase on record/.test(r2.error || ''), JSON.stringify(r2));
  check('which unwrap alone would have waved through', keyStore.unwrap({ record: stale, decrypt, fingerprintOf: mk.fingerprint }).ok === true);
}

// ─── 7. structure ────────────────────────────────────────────────────────────────────────────────
section('structure');
{
  const fs = require('fs');
  const code = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const s = code('electron/lib/matsyaSetup.cjs');
  const i = code('electron/ipc/matsya.cjs');
  const jsx = code('src/pages/System/BackupPanel.jsx');
  check('the decision module touches no disk', !/require\('fs'\)/.test(s));
  check('and acquires no cipher of its own', !/require\(.*cryptoCore/.test(s));
  check('the IPC module never logs', !/console\./.test(i));
  /*
   * "THIS PROCESS HOLDS ONLY A FINGERPRINT" cannot be observed through any channel, because view()
   * filters the pending state before it leaves. A mutation storing the phrase inside `pending`
   * therefore survived every behavioural row while breaking the promise outright. The only honest
   * check is structural: `pending` may be assigned setup's own pending object or null, nothing else.
   */
  const assigns = [...i.matchAll(/\bpending\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  check('the IPC module only ever stores setup\'s pending object or null',
    assigns.length >= 3 && assigns.every((a) => a === 'null' || a === 'r.pending'), assigns.join(' | '));
  check('the panel has no copy-to-clipboard', !/clipboard/i.test(jsx));
  check('the panel never stores the phrase anywhere persistent', !/localStorage|sessionStorage|indexedDB/.test(jsx));
  check('the panel cancels a shown phrase when it unmounts', /useEffect\(\(\) => \(\) => \{[\s\S]{0,200}matsya\.cancel\(\)/.test(jsx));
  check('main.cjs registers the module', /\['Matsya backup',\s+\(\) => matsyaIPC\.register\(ipcRec\)\]/.test(code('electron/main.cjs')));
  check('the diagnosis now passes the key path', /storedKeyPath:\s+path\.join\(app\.getPath\('userData'\), 'system', 'matsya-key\.json'\)/.test(code('electron/main.cjs')));
  const sys = code('src/pages/System/System.jsx');
  check('System has a backup tab', /items=\{\[[^\]]*'backup'[^\]]*\]\}/.test(sys) && /tab === 'backup' && <BackupPanel/.test(sys));
  const cli = fs.readFileSync(path.join(ROOT, 'scripts/matsyaPhrase.cjs'), 'utf8');
  check('the CLI defaults to the app\'s own userData, not the repository', /path\.join\(appUserData\(\), 'system'\)/.test(cli) && !/path\.join\(ROOT, 'data', 'system'\)/.test(cli));
}

console.warn(`\n${'='.repeat(62)}`);
if (failures.length === 0) console.warn(`  ${passed} passed, 0 failed`);
else { console.error(`  ${passed} passed, ${failures.length} failed`); failures.forEach((f) => console.error(`    - ${f}`)); }
console.warn(`${'='.repeat(62)}\n`);
console.warn('  NOT VERIFIED: no phrase has been generated in this workspace, the panel has not been');
console.warn('  clicked through inside Electron, and nothing can prove master wrote the phrase down.\n');
process.exit(failures.length === 0 ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
