// Small reads for agents. Every token an agent reads stays in its context and is paid for again on each later step,
// so `he status --brief` and `he brief <agent>` give only what the reader needs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Row } from './db.ts';
import { activePlaybook } from './playbooks.ts';
import { workspaceDir, REPO_ROOT } from './paths.ts';

const clip = (s: unknown, n: number) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}...` : t; };

export function statusBrief(db: DatabaseSync, slug: string, extra: { dry_run: boolean; never_list: string[]; rules_ok: boolean }): Row {
  const all = <T = Row>(sql: string, ...a: (string | number)[]) => db.prepare(sql).all(...a) as T[];
  const n = (sql: string) => Number((db.prepare(sql).get() as Row).n);
  const notes = all(`SELECT to_agent, count(*) AS n FROM agent_notes WHERE status = 'open' GROUP BY to_agent`);
  return {
    workspace: slug,
    dry_run: extra.dry_run,
    rules_ok: extra.rules_ok,
    never_list: extra.never_list,
    stale_runs: all(`SELECT id, agent, started_at FROM runs WHERE status = 'running' AND datetime(started_at) < datetime('now', '-6 hours') ORDER BY id`),
    pending_approvals: all(`SELECT id, ref_table, ref_id, summary FROM approvals WHERE status = 'pending' ORDER BY requested_at`).map((r) => ({ ...r, summary: clip(r.summary, 90) })),
    approved_not_actioned: all(`SELECT a.id, a.ref_table, a.ref_id FROM approvals a
      LEFT JOIN applications ap ON a.ref_table = 'applications' AND ap.id = a.ref_id
      LEFT JOIN messages m ON a.ref_table = 'messages' AND m.id = a.ref_id
      WHERE a.status = 'approved' AND (ap.status = 'pending_review' OR m.status = 'pending_review')`),
    open_tasks: all(`SELECT id, kind, title FROM tasks WHERE status = 'open' ORDER BY id LIMIT 20`).map((r) => ({ ...r, title: clip(r.title, 90) })),
    open_notes_by_agent: Object.fromEntries(notes.map((r) => [String(r.to_agent), Number(r.n)])),
    unclassified_replies: n(`SELECT count(*) AS n FROM messages WHERE direction = 'in' AND reply_class IS NULL`),
    funnel: Object.fromEntries(all(`SELECT stage, count(*) AS n FROM opportunities GROUP BY stage`).map((r) => [String(r.stage), Number(r.n)])),
    last_runs: all(`SELECT id, agent, status, summary FROM runs WHERE parent_id IS NULL ORDER BY id DESC LIMIT 3`).map((r) => ({ ...r, summary: clip(r.summary, 120) })),
  };
}

// Which sections of the person's details file each agent needs ("## Heading" names, matched by prefix, case-insensitive).
// An agent not listed gets the whole file.
const DETAIL_SECTIONS: Record<string, string[] | null> = {
  scout: ['What he wants', 'What she wants', 'What they want', 'Hard limits', 'Portal accounts'],
  inbox: ['Hard limits', 'Portal accounts'],
  'follow-up': ['Hard limits', 'Current work', 'Education'],
  'referral-outreach': ['Hard limits', 'What he wants', 'What she wants', 'What they want', 'Education', 'Current work'],
  critic: ['Hard limits', 'What he wants', 'What she wants', 'What they want'],
  tailor: ['Education', 'Current work', 'What he wants', 'What she wants', 'What they want', 'Skills', 'Aim line', 'Internships', 'Hard limits'],
  'qa-gate': ['Education', 'Current work', 'What he wants', 'What she wants', 'What they want', 'Skills', 'Aim line', 'Internships', 'Hard limits'],
  applier: null, intake: null, 'interview-prep': ['Education', 'Current work', 'Skills', 'Aim line', 'Hard limits'],
};
// Agents that write about the person get the claims list; the rest never need it.
const NEEDS_CLAIMS = new Set(['tailor', 'qa-gate', 'referral-outreach', 'follow-up', 'interview-prep', 'outreach', 'sample-maker']);
// Profile keys each agent needs; others get the targeting keys only.
const TARGET_KEYS = ['role_types', 'target_roles', 'fields_and_industries', 'seniority', 'locations', 'pay_floor', 'dream_list', 'never_list', 'deal_breakers', 'daily_volume'];
const WRITER_KEYS = ['target_roles', 'seniority', 'graduation', 'approved_headings', 'aim_lines', 'resume_tailoring', 'skills_confirmed_beyond_resume', 'strengths', 'gaps', 'dream_list', 'never_list', 'languages', 'fields_and_industries'];
const PROFILE_KEYS: Record<string, string[] | null> = {
  scout: TARGET_KEYS, critic: TARGET_KEYS, inbox: ['never_list', 'dream_list'],
  tailor: WRITER_KEYS, 'qa-gate': WRITER_KEYS, 'interview-prep': WRITER_KEYS,
  applier: ['graduation', 'approved_headings', 'pay_floor', 'availability', 'work_auth', 'never_list', 'dream_list', 'locations', 'portals'],
  intake: null,
};

export function detailsFile(slug: string): string | null {
  const dir = join(workspaceDir(slug), 'files');
  const pointer = join(dir, 'details.md');
  if (!existsSync(pointer)) return null;
  const text = readFileSync(pointer, 'utf8');
  // details.md may only point to the real file (e.g. <name>details.md).
  const m = /\(?([\w.-]+details\.md)\)?/i.exec(text);
  if (text.length < 600 && m && m[1] !== 'details.md' && existsSync(join(dir, m[1]))) return join(dir, m[1]);
  return pointer;
}

export function sectionsOf(md: string, wanted: string[] | null): string {
  if (!wanted) return md;
  const parts = md.split(/\n(?=## )/);
  const keep = parts.filter((p) => { const h = /^## (.+)/.exec(p)?.[1]?.toLowerCase() ?? ''; return wanted.some((w) => h.startsWith(w.toLowerCase())); });
  return keep.join('\n\n');
}

export function agentBrief(db: DatabaseSync, slug: string, agentName: string, track: string, extra: { dry_run: boolean; never_list: string[] }): Row {
  const pb = activePlaybook(db, track, agentName);
  const global = activePlaybook(db, 'global', 'lessons');
  // Unread notes for this agent (marked read, like `he note inbox`), and only the newest notes sent to everyone.
  const own = db.prepare(`SELECT id, from_agent, topic, body FROM agent_notes WHERE status = 'open' AND to_agent = ? ORDER BY created_at`).all(agentName) as Row[];
  for (const r of own) db.prepare(`UPDATE agent_notes SET status = 'read' WHERE id = ?`).run(Number(r.id));
  const toAll = db.prepare(`SELECT id, from_agent, topic, body FROM agent_notes WHERE status = 'open' AND to_agent = 'all' ORDER BY created_at DESC LIMIT 10`).all() as Row[];
  const prof = db.prepare(`SELECT version, data FROM profiles WHERE track = ? ORDER BY version DESC LIMIT 1`).get(track) as Row | undefined;
  let profile: Row | null = null;
  if (prof) {
    const data = JSON.parse(String(prof.data)) as Row;
    const keys = agentName in PROFILE_KEYS ? PROFILE_KEYS[agentName] : TARGET_KEYS;
    profile = { version: prof.version, ...(keys ? Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])) : Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith('_')))) };
  }
  const file = detailsFile(slug);
  const wanted = agentName in DETAIL_SECTIONS ? DETAIL_SECTIONS[agentName] : null;
  const details = file ? sectionsOf(readFileSync(file, 'utf8'), wanted) : null;
  const rulesFile = join(REPO_ROOT, 'rules', 'hard-rules.md');
  const claims = NEEDS_CLAIMS.has(agentName) ? (db.prepare(`SELECT id, text FROM claims WHERE status = 'active' ORDER BY id`).all() as Row[]) : null;
  return {
    agent: agentName, track, workspace: slug, dry_run: extra.dry_run, never_list: extra.never_list,
    hard_rules: existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8') : null,
    playbook: pb ? { version: pb.version, content: pb.content } : null,
    global_lessons: global?.content ?? null,
    notes_for_you: own.map((r) => ({ ...r, body: clip(r.body, 700) })),
    notes_for_all_newest: toAll.map((r) => ({ ...r, body: clip(r.body, 500) })),
    profile,
    details: details ? { file, sections: wanted ?? 'all', text: details } : { missing: 'no details file; list missing fields in your report' },
    claims,
    reminders: 'Read nothing else at start unless something here is missing. Small outputs: named columns + LIMIT. Checkpoint every ~10 items: he note send --to conductor --topic "checkpoint run <id>".',
  };
}
