// `he scout sweep` and `he scout ingest`: gather listings and apply the person's hard rules IN CODE, so the scout agent
// (a language model, paid per token) only reads and scores the listings that survive.
// Settings live in <workspace>/files/sweep.json (created from the profile on first run; the critic and scout may edit it).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Posting } from './sources.ts';
import { workspaceDir } from './paths.ts';

export type SweepConfig = {
  queries: { term: string; location: string }[];
  jobspy_sites: string[];
  fetch_days: number; // how far back the sources are asked to look; NOT a skip rule (age never skips a listing)
  remote_boards: boolean;
  watchlist: boolean;
  allowed_location: string; // regex: places that are fine on-site/hybrid
  title_include: string; // regex: a title must match this to be kept
  title_exclude: string; // regex: titles dropped outright
  floors: { job: number; internship: number; part_time: number }; // Rs a month
  dream_list: string[];
  never_list: string[];
  yc_companies: string[]; // remote roles here are kept below the floor (never unpaid)
  usd_inr: number;
  gemini_scopes: string[] | null; // sources the Gemini scout lane covers; null = the engine's generic defaults
};

export type Verdict = { keep: boolean; reason?: string; flags: string[]; kind: 'job' | 'internship' | 'part_time'; pay: PayRange };
export type PayRange = { min: number | null; max: number | null; unpaid: boolean; text: string | null };

const RX = (s: string) => new RegExp(s, 'i');

export function defaultConfig(profile: Record<string, any> | null): SweepConfig {
  const pf = profile?.pay_floor ?? {};
  const never = profile?.never_list?.companies ?? [];
  return {
    queries: [
      ...['equity research analyst', 'investment banking analyst', 'financial analyst', 'investment analyst', 'research associate finance', 'quant analyst',
        'AI analyst finance', 'fintech analyst', 'product analyst fintech', "founder's office", 'wealth management analyst', 'finance intern', 'investment banking intern', 'equity research intern', 'AI intern'].map((term) => ({ term, location: 'Mumbai' })),
      ...['finance AI analyst', 'fintech analyst', 'investment research analyst', 'AI product analyst'].map((term) => ({ term, location: 'Remote' })),
    ],
    jobspy_sites: ['linkedin', 'indeed', 'naukri', 'google'],
    fetch_days: 14,
    remote_boards: true,
    watchlist: true,
    allowed_location: 'mumbai|navi mumbai|bombay|thane|maharashtra|remote|work from home|wfh|anywhere',
    title_include: "analyst|research|invest|equity|quant|finance|financial|fintech|wealth|portfolio|banking|capital|markets|treasury|risk|credit|valuation|\\bai\\b|machine learning|\\bml\\b|data|product|program|strategy|founder|chief of staff|operations|associate|intern|trainee|graduate|consult",
    title_exclude: "senior|sr\\.?\\s|\\blead\\b|principal|head of|director|\\bvp\\b|vice president|general manager|senior manager|software engineer|developer|\\bsde\\b|devops|full[- ]?stack|front[- ]?end|back[- ]?end|telecaller|tele[- ]?sales|field sales|sales executive|accountant|tally|cashier|teacher|nurse|driver|recovery agent|collection",
    floors: { job: Number(pf.job_per_month ?? 50000), internship: Number(pf.internship_per_month ?? 30000), part_time: Number(pf.part_time ?? pf.internship_per_month ?? 30000) },
    dream_list: profile?.dream_list ?? [],
    never_list: never,
    yc_companies: [],
    usd_inr: 84,
    gemini_scopes: null,
  };
}

export function loadConfig(slug: string, profile: Record<string, any> | null): { config: SweepConfig; file: string; created: boolean } {
  const file = join(workspaceDir(slug), 'files', 'sweep.json');
  if (existsSync(file)) return { config: { ...defaultConfig(profile), ...JSON.parse(readFileSync(file, 'utf8')) }, file, created: false };
  const config = defaultConfig(profile);
  mkdirSync(join(workspaceDir(slug), 'files'), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2));
  return { config, file, created: true };
}

const num = (s: string) => Number(s.replace(/,/g, ''));

// Monthly pay in Rs from free text. Handles "Rs 30,000 - 50,000 a month", "₹12,000-18,000 /month", "6-8 LPA",
// "₹ 4,50,000 - 6,00,000 a year", "$2,000/month", "$60k - $80k a year", "Unpaid".
export function parsePay(text: string | null | undefined, usdInr = 84): PayRange {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return { min: null, max: null, unpaid: false, text: null };
  if (/\bunpaid\b|\bno stipend\b|\bwithout stipend\b/i.test(t)) return { min: 0, max: 0, unpaid: true, text: t };
  const usd = /\$|usd/i.test(t);
  const lpa = /\blpa\b|lakhs? (?:per annum|a year|p\.?a)/i.test(t);
  const yearly = lpa || /year|annum|annual|p\.?a\.?\b|\/yr|ctc/i.test(t);
  const nums = [...t.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|l|lakh|lakhs|lac|cr)?/gi)]
    .map((m) => { let v = num(m[1]); const u = (m[2] ?? '').toLowerCase(); if (u === 'k') v *= 1000; if (['l', 'lakh', 'lakhs', 'lac'].includes(u)) v *= 100000; if (u === 'cr') v *= 10000000; return v; })
    .filter((v) => v > 0);
  if (!nums.length) return { min: null, max: null, unpaid: false, text: t };
  let vals = nums.slice(0, 2);
  if (lpa) vals = vals.map((v) => (v < 1000 ? v * 100000 : v));
  if (usd) vals = vals.map((v) => v * usdInr);
  if (yearly) vals = vals.map((v) => v / 12);
  const lo = Math.round(Math.min(...vals)), hi = Math.round(Math.max(...vals));
  return { min: lo, max: hi, unpaid: false, text: t };
}

function kindOf(p: Posting & { kind?: string }): Verdict['kind'] {
  const s = `${p.kind ?? ''} ${p.title}`;
  if (/part[- ]?time/i.test(s)) return 'part_time';
  if (/intern|trainee|summer analyst|apprentice/i.test(s)) return 'internship';
  return 'job';
}

// Years of experience the listing REQUIRES (preferred/plus is not required). Returns the minimum asked, or null.
export function yearsRequired(desc: string | null | undefined): number | null {
  const d = String(desc ?? '');
  let best: number | null = null;
  for (const m of d.matchAll(/(?:minimum|min\.?|at least|atleast)?\s*(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|to)?\s*(\d{1,2})?\s*\+?\s*(?:years?|yrs?)(?:'|’)?\s*(?:of)?\s*(?:relevant |work |professional |hands-on |industry )?(?:experience|exp\b)/gi)) {
    const around = d.slice(Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0) + m[0].length + 60);
    if (/prefer|preferred|nice to have|plus\b|bonus|desirable|ideally/i.test(around)) continue;
    const v = Number(m[1]);
    if (v > 25) continue;
    best = best === null ? v : Math.min(best, v);
  }
  return best;
}

const has = (list: string[], text: string) => list.some((n) => n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));

export function judge(p: Posting & { kind?: string; yc?: boolean }, c: SweepConfig): Verdict {
  const flags: string[] = [];
  const kind = kindOf(p);
  const pay = parsePay(p.pay ?? null, c.usd_inr);
  const text = `${p.title}\n${p.description ?? ''}`;
  const dream = has(c.dream_list, p.company);
  const yc = Boolean(p.yc) || has(c.yc_companies, p.company);
  const remote = Boolean(p.remote) || /remote|work from home|wfh/i.test(`${p.location ?? ''} ${p.title}`);
  const drop = (reason: string): Verdict => ({ keep: false, reason, flags, kind, pay });

  if (has(c.never_list, p.company) || has(c.never_list, p.title)) return drop('never-list');
  if (!RX(c.title_include).test(p.title)) return drop('title not in his areas');
  if (RX(c.title_exclude).test(p.title)) return drop('title: senior or off-area');
  if (p.location && !remote && !RX(c.allowed_location).test(p.location)) return drop(`location: ${p.location}`);
  if (!p.location && !remote) flags.push('location unknown');
  if (/apply with pro|internshala pro\b/i.test(text)) return drop('needs a paid portal plan');
  if (pay.unpaid || /\bunpaid\b/i.test(p.description ?? '')) return drop('unpaid');
  const floor = c.floors[kind];
  if (pay.max !== null && pay.max < floor) {
    // Top of the range counts: a range that reaches the floor meets it.
    if (dream) flags.push('below floor (dream company)');
    else if (yc && remote) flags.push('below floor (remote YC: allowed)');
    else return drop(`pay Rs ${pay.max}/month below the Rs ${floor} ${kind.replace('_', '-')} floor`);
  }
  if (pay.max === null) flags.push('pay not stated');
  const yrs = yearsRequired(p.description);
  if (yrs !== null && yrs >= 2) return drop(`asks ${yrs}+ years`);
  if (yrs === 1) flags.push('asks 1 year');
  if (/\b(?:CA|MBA|chartered accountant)\b[^.\n]{0,40}\b(?:mandatory|must|required|only)\b|\b(?:only|must be (?:a|an))\s+(?:CA|MBA|chartered accountant)\b/i.test(p.description ?? '')) flags.push('CA/MBA may be required: check');
  if (dream) flags.push('dream company');
  if (yc) flags.push('YC');
  if (remote) flags.push('remote');
  if (/\bai\b|machine learning|\bml\b|genai|llm|data science/i.test(text) && /financ|invest|wealth|bank|fintech|portfolio|market|trading|credit|risk/i.test(text)) flags.push('AI+finance');
  return { keep: true, flags, kind, pay };
}
