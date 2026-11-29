'use strict';

/**
 * verifyMatsyaKeyStore.cjs — the operating copy of the backup key (spec Section 205).
 *
 * WHY THIS EXISTS AT ALL. 192.5 put the backup key on paper and 204 moved every other decision to
 * Rāma. The schedule collides with both: a key that exists only on paper has to be typed before each
 * backup, which is a bigger chore than the one master objected to. So there are two copies with two
 * jobs — the paper RECOVERS, a vault-wrapped copy OPERATES — and the rows below hold the line between
 * them.
 *
 * THE ROW THAT MATTERS MOST catches a disaster that otherwise looks like success: a stored key that
 * decrypts perfectly and is the WRONG key. Snapshots would then be encrypted with a secret master
 * never wrote down — readable by this machine, unrecoverable without it, and indistinguishable from
 * working until the machine is gone.
 *
 * Run: node scripts/verifyMatsyaKeyStore.cjs   (or npm run verify:matsya-keystore)
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const cc = require(path.join(ROOT, 'electron/cryptoCore.cjs'));
const mk = require(path.join(ROOT, 'electron/lib/matsyaKey.cjs'));
const ks = require(path.join(ROOT, 'electron/lib/matsyaKeyStore.cjs'));

let pass = 0;
let fail = 0;
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${label}`); return; }
  fail += 1;
  console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`);
}
function eq(label, actual, expected) {
  check(label, actual === expected, `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
}
const section = (t) => console.log(`\n  ${t}`);

console.log('\nRama Matsya — the operating copy of the backup key');

// A stand-in vault: real envelope, a key this suite made, nothing read from disk.
const vault = () => ({
  encKey: crypto.randomBytes(32),
  hmacKey: crypto.randomBytes(64),
  salt: crypto.randomBytes(32),
});
const cipherFor = (keys) => ({
  encrypt: (b) => cc.encryptBuffer(b, '', keys),
  decrypt: (b) => cc.decryptBuffer(b, '', keys),
});

const vaultKeys = vault();
const { encrypt, decrypt } = cipherFor(vaultKeys);
const phrase = mk.generatePhrase();

// ═══ (1) The round trip the schedule depends on ═══════════════════════════
section('wrapped with the vault, unwrapped after unlock');

const record = ks.wrap({ secret: phrase.secret, fingerprint: phrase.fingerprint, encrypt });
eq('the record names its format', record.format, ks.FORMAT);
eq('and carries the fingerprint in the clear', record.fingerprint, phrase.fingerprint);
check('four fields, no more', Object.keys(record).sort().join(',') === 'at,fingerprint,format,wrapped');

// REDBY: store the secret unencrypted "because the file is already in the vault directory". The
// wrapped blob is the only thing standing between a stolen data folder and every backup ever made.
check('THE SECRET IS NOT IN THE RECORD, in any encoding',
  !record.wrapped.includes(phrase.secret.toString('base64'))
  && !record.wrapped.includes(phrase.secret.toString('hex'))
  && !JSON.stringify(record).includes(phrase.secret.toString('base64')));

const back = ks.unwrap({ record, decrypt, fingerprintOf: mk.fingerprint });
check('it comes back', back.ok === true, back.error);
check('byte-identical to the phrase master wrote down', back.ok && back.secret.equals(phrase.secret));

// ═══ (2) The quiet disaster ══════════════════════════════════════════════
section('a stored key that opens perfectly and is the WRONG key');

/*
 * This is what a restore, a bad merge or a half-finished re-generation leaves behind. It decrypts, it
 * is the right size, and it is not the phrase on master's paper. Without the fingerprint check every
 * snapshot after it would be encrypted with a key that exists nowhere but this machine.
 */
const other = mk.generatePhrase();
const mismatched = ks.wrap({ secret: other.secret, fingerprint: phrase.fingerprint, encrypt });
const caught = ks.unwrap({ record: mismatched, decrypt, fingerprintOf: mk.fingerprint });
eq('it is refused', caught.ok, false);
check('and the message says backups would not match the paper',
  /not on your paper|does not match/i.test(caught.error || ''), caught.error);
check('naming both fingerprints, so the difference is visible',
  caught.error.includes(phrase.fingerprint) && caught.error.includes(other.fingerprint));

// REDBY: make the fingerprint check optional in practice by letting a caller omit the verifier and
// get a silent pass. It is omitted here deliberately to show what that costs.
const unchecked = ks.unwrap({ record: mismatched, decrypt });
check('with no verifier supplied the wrong key IS returned — which is why callers must supply one',
  unchecked.ok === true && !unchecked.secret.equals(phrase.secret));

// ═══ (3) It cannot be opened by anything but this vault ══════════════════
section('another vault, a tampered blob, a truncated one');

const elsewhere = ks.unwrap({ record, ...cipherFor(vault()), fingerprintOf: mk.fingerprint });
eq('a different vault cannot open it', elsewhere.ok, false);

const tampered = { ...record };
const raw = Buffer.from(record.wrapped, 'base64');
raw[raw.length - 40] ^= 0x01;
tampered.wrapped = raw.toString('base64');
eq('a tampered blob is refused', ks.unwrap({ record: tampered, decrypt, fingerprintOf: mk.fingerprint }).ok, false);

eq('a truncated blob is refused',
  ks.unwrap({ record: { ...record, wrapped: record.wrapped.slice(0, 20) }, decrypt }).ok, false);
eq('an empty blob is refused', ks.unwrap({ record: { ...record, wrapped: '' }, decrypt }).ok, false);
eq('a record with no format is refused', ks.unwrap({ record: { wrapped: 'x' }, decrypt }).ok, false);
eq('an unknown format is refused',
  ks.unwrap({ record: { ...record, format: 'something.else' }, decrypt }).ok, false);
eq('no record at all is refused', ks.unwrap({ record: null, decrypt }).ok, false);
check('and that message says there is no stored key rather than blaming the cipher',
  /no stored key/i.test(ks.unwrap({ record: null, decrypt }).error || ''));

// ═══ (4) It will not acquire a cipher or a key of its own ════════════════
section('the cipher is injected, with no default, the same rule the actor follows');

check('wrap refuses without an encrypt function', (() => {
  try { ks.wrap({ secret: phrase.secret, fingerprint: phrase.fingerprint }); return false; }
  catch (e) { return /encrypt is required/.test(e.message); }
})());
check('unwrap refuses without a decrypt function', (() => {
  try { ks.unwrap({ record }); return false; } catch (e) { return /decrypt is required/.test(e.message); }
})());

/*
 * REDBY: accept a cipher that returns its input. A no-op would produce a file that LOOKS encrypted
 * and is not, and every check downstream would pass. This is the same class as 193's "ciphertext
 * re-encrypted" mutation and is caught the same way — by looking at the output, not trusting the
 * function.
 */
check('a no-op cipher is refused outright', (() => {
  try { ks.wrap({ secret: phrase.secret, fingerprint: phrase.fingerprint, encrypt: (b) => b }); return false; }
  catch (e) { return /did not encrypt/.test(e.message); }
})());
check('a cipher that returns nothing is refused', (() => {
  try { ks.wrap({ secret: phrase.secret, fingerprint: phrase.fingerprint, encrypt: () => Buffer.alloc(0) }); return false; }
  catch (e) { return /returned nothing/.test(e.message); }
})());

check('a secret of the wrong size is refused', (() => {
  try { ks.wrap({ secret: Buffer.alloc(8), fingerprint: 'X', encrypt }); return false; } catch { return true; }
})());
check('a missing fingerprint is refused', (() => {
  try { ks.wrap({ secret: phrase.secret, fingerprint: '', encrypt }); return false; } catch { return true; }
})());
eq('and an unwrapped secret of the wrong size is refused',
  ks.unwrap({ record: ks.wrap({ secret: phrase.secret, fingerprint: phrase.fingerprint, encrypt }),
    decrypt: () => Buffer.alloc(8) }).ok, false);

// ═══ (5) Contained ══════════════════════════════════════════════════════
section('contained: it stores nothing, reads nothing, remembers nothing');

const src = fs.readFileSync(path.join(ROOT, 'electron/lib/matsyaKeyStore.cjs'), 'utf8');
const stripped = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
check('it requires nothing at all', !/require\(/.test(stripped));
check('no filesystem', !/readFile|writeFile|existsSync|mkdir/.test(stripped));
check('no network', !/http|fetch\(/.test(stripped));
// REDBY: cache the unwrapped secret "so the schedule need not unwrap each time". A module-level key
// outlives the call and can be read by anything in the process.
check('it keeps no module-level state', !/^(let|var)\s/m.test(stripped));
check('no console.log', !/console\.log/.test(src));
check('and it never logs the secret or the phrase',
  !/console\.(warn|error)/.test(stripped));

console.log('\n  held by hand, listed rather than implied:');
console.log('    - ANYONE WHO CAN UNLOCK THE VAULT ON THIS MACHINE CAN DECRYPT ITS BACKUPS. That is');
console.log('      the cost of unattended snapshots, and it adds no exposure beyond what the vault');
console.log('      already holds — the broker credentials and git tokens are in there too');
console.log('    - the paper remains the only RECOVERY key. This copy dies with the machine, which');
console.log('      is exactly what 192.5 said a machine key must not be relied on for');
console.log('    - nothing here takes a backup or runs a schedule. This is the key being available');
console.log('      after unlock; the schedule that uses it is still to come');

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
