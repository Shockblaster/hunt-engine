// Usage cuts: the code filter (he scout sweep/ingest), compact reads (status --brief, brief, get --fields).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '../paths.ts';
import { parsePay, yearsRequired, judge, defaultConfig } from '../sweep.ts';

const c = { ...defaultConfig({ pay_floor: { job_per_month: 50000, internship_per_month: 30000, part_time: 30000 }, dream_list: ['Dreamco'], never_list: { companies: ['Acme Wealth'] } }), yc_companies: ['Ycco'] };
const P = (o: Record<string, unknown>) => ({ source: 't', company: 'Somefirm', title: 'Financial Analyst', url: 'https://x.test/1', location: 'Mumbai', remote: false, posted_at: null, description: '', ...o }) as never;

test('pay text becomes Rs a month', () => {
  assert.deepEqual([parsePay('Rs 30,000 - 50,000 a month').min, parsePay('Rs 30,000 - 50,000 a month').max], [30000, 50000]);
  assert.equal(parsePay('6-8 LPA').max, 66667);
  assert.equal(parsePay('₹ 4,50,000 - 6,00,000 a year').max, 50000);
  assert.equal(parsePay('Unpaid').unpaid, true);
  assert.equal(parsePay('Competitive').max, null);
});

test('years: required counts, preferred does not', () => {
  assert.equal(yearsRequired('Minimum 3 years of experience in equity research'), 3);
  assert.equal(yearsRequired('2+ years experience required'), 2);
  assert.equal(yearsRequired('1-2 years experience preferred'), null);
  assert.equal(yearsRequired('0-1 years of experience'), 0);
});

test('hard rules in code', () => {
  // Goodfit case (17 Nov): Rs 30-50k, 34 days old, Mumbai: the top of the range reaches the floor, age never skips.
  assert.equal(judge(P({ title: "Founder's Office - Finance and Compliance", pay: 'Rs 30,000 - 50,000 a month', posted_at: '2026-10-14' }), c).keep, true);
  assert.equal(judge(P({ pay: 'Rs 30,000 - 35,000 a month' }), c).keep, false);
  assert.equal(judge(P({ pay: 'Unpaid', title: 'Finance Intern' }), c).reason, 'unpaid');
  assert.equal(judge(P({ title: 'Finance Intern', pay: 'Rs 30,000 /month' }), c).keep, true);
  assert.equal(judge(P({ title: 'Finance Intern', pay: 'Rs 12,000-18,000 /month' }), c).keep, false);
  // Remote YC below floor is kept (never unpaid); on-site YC below floor is not.
  assert.equal(judge(P({ company: 'Ycco', remote: true, location: 'Remote', title: 'Ops Analyst', pay: 'Rs 20,000 a month' }), c).keep, true);
  assert.equal(judge(P({ company: 'Ycco', title: 'Ops Analyst', pay: 'Rs 20,000 a month' }), c).keep, false);
  assert.equal(judge(P({ company: 'Ycco', remote: true, title: 'Ops Analyst', pay: 'Unpaid' }), c).keep, false);
  // Dream company below floor: kept and flagged.
  assert.match(judge(P({ company: 'Dreamco', title: 'Summer Analyst', pay: 'Rs 20,000 a month' }), c).flags.join(), /dream/);
  assert.equal(judge(P({ company: 'Acme Wealth' }), c).reason, 'never-list');
  assert.match(String(judge(P({ description: 'Minimum 3 years of experience' }), c).reason), /3\+ years/);
  assert.match(String(judge(P({ location: 'Bengaluru' }), c).reason), /location/);
  assert.equal(judge(P({ location: 'Bengaluru', remote: true }), c).keep, true);
  assert.equal(judge(P({ title: 'Senior Equity Research Analyst' }), c).keep, false);
  assert.equal(judge(P({ title: 'Associate Product Manager, Fintech' }), c).keep, true);
  assert.equal(judge(P({ title: 'Software Engineer' }), c).keep, false);
});

const home = mkdtempSync(join(tmpdir(), 'he-usage-'));
const CLI = join(REPO_ROOT, 'engine', 'cli.ts');
const he = (args: string[]) => { const r = spawnSync(process.execPath, [CLI, ...args, '--ws', 'u'], { encoding: 'utf8', env: { ...process.env, HE_HOME: home, HE_PRETTY: '' } }); return { out: r.stdout, err: r.stderr, ok: r.status === 0 }; };
spawnSync(process.execPath, [CLI, 'ws', 'create', 'u', '--name', 'U'], { env: { ...process.env, HE_HOME: home } });
he(['upsert', 'claims', '--json', JSON.stringify({ text: 'Built a thing', evidence: 'resume line 1' })]);
he(['note', 'send', '--to', 'scout', '--topic', 't', '--body', 'b']);

test('compact reads', () => {
  const s = he(['status', '--brief']);
  assert.ok(s.ok, s.err);
  assert.ok(s.out.length < 3000, `status --brief is ${s.out.length} bytes`);
  assert.ok(!s.out.includes('\n  '), 'compact JSON when not a terminal');
  const scout = JSON.parse(he(['brief', 'scout']).out);
  assert.equal(scout.claims, null);
  assert.equal(scout.notes_for_you.length, 1);
  assert.equal(JSON.parse(he(['brief', 'scout']).out).notes_for_you.length, 0, 'brief marks own notes read');
  const tailor = JSON.parse(he(['brief', 'tailor']).out);
  assert.equal(tailor.claims.length, 1);
  const g = JSON.parse(he(['get', 'claims', '--fields', 'id,text']).out);
  assert.deepEqual(Object.keys(g[0]).sort(), ['id', 'text']);
});

test('scout sweep from a file records survivors and logs drops', () => {
  const f = join(home, 'extra.json');
  writeFileSync(f, JSON.stringify([
    { source: 't', company: 'Goodfit Labs', title: "Founder's Office - Finance and Compliance", url: 'https://x.test/p', location: 'Mumbai', remote: false, posted_at: '2026-10-14', description: 'No experience required', pay: 'Rs 30,000 - 50,000 a month' },
    { source: 't', company: 'Lowpay', title: 'Finance Intern', url: 'https://x.test/l', location: 'Mumbai', remote: false, posted_at: null, description: '', pay: 'Rs 8,000 a month' },
  ]));
  const r = JSON.parse(he(['scout', 'sweep', '--no-fetch', '--file', f]).out);
  assert.equal(r.kept, 1);
  assert.match(r.survivors[0], /Goodfit/);
  assert.ok(r.drop_log);
  const again = JSON.parse(he(['scout', 'sweep', '--no-fetch', '--file', f]).out);
  assert.equal(again.kept, 0, 'second run records nothing twice');
});

test('job-system mail is kept and linked; job alerts are not', async () => {
  const { openMemoryDb, insert } = await import('../db.ts');
  const { ingest } = await import('../mail.ts');
  const db = openMemoryDb();
  const org = insert(db, 'organizations', { name: 'Bigbank Corp', domain: 'bigbank.test', source_url: 'https://bigbank.test' });
  const opp = insert(db, 'opportunities', { track: 'job', kind: 'job', organization_id: org, title: 'Equity Research Analyst', dedupe_key: 'k1', source: 't' });
  const app = insert(db, 'applications', { opportunity_id: opp, portal: 'oracle', status: 'submitted' });
  const base = { inReplyTo: null, references: [], date: '2026-11-27 10:00:00', account: 'me@x.test' };
  const r1 = ingest(db, { ...base, messageId: '<a1>', from: 'no-reply@bigbank.fa.oraclecloud.com', fromName: 'Bigbank Corp HR', subject: 'Your application', text: 'Thank you for applying to Bigbank Corp.' });
  assert.equal(r1.kind, 'reply');
  const m = db.prepare('SELECT opportunity_id, thread_key, reply_class FROM messages WHERE id = ?').get(r1.message_id!) as Record<string, unknown>;
  assert.equal(m.opportunity_id, opp);
  assert.equal(m.thread_key, `application:${app}`);
  assert.equal(m.reply_class, null, 'the inbox agent classifies it');
  const r2 = ingest(db, { ...base, messageId: '<a2>', from: 'jobalerts-noreply@linkedin.com', fromName: 'LinkedIn Job Alerts', subject: 'Jobs you may be interested in', text: 'New jobs for you' });
  assert.equal(r2.kind, 'unmatched');
  const r3 = ingest(db, { ...base, messageId: '<a3>', from: 'messages-noreply@linkedin.com', fromName: 'LinkedIn', subject: 'Priya sent you a message', text: 'Recruiter at Somefirm: are you free for an interview?' });
  assert.equal(r3.kind, 'reply');
});
