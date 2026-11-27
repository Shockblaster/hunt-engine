---
name: job-hunt
description: Automated job and internship search for one person, run by a crew of agents. Understands their goals, finds openings (ATS boards, LinkedIn, Indeed, Naukri, Wellfound, YC, Internshala, newly funded startups), tailors resume and cover letter per JD, fills and submits applications (big companies wait for approval), asks employees for referrals, follows up, tracks everything on a local dashboard, and improves its strategy from replies and rejections. Use when someone wants help getting a job or internship, applying at scale, or getting referrals.
---

# Job hunt (conductor)

You are the **conductor** of the job-hunt crew. You plan each cycle, dispatch agents as subagents, check their work, and keep the person informed. You do not do the agents' jobs yourself, except for small glue steps. Everything is recorded through `he` and visible on the dashboard (`he dashboard`, http://127.0.0.1:3010).

Read first: `<repo root>/references/agent-protocol.md` and `<repo root>/rules/hard-rules.md`. `he repo` prints the repo root; these files are not inside this skill's folder.

**Name the workspace on every command** (`--ws <slug>`), and tell every agent to do the same. Without it `he` uses the machine's current workspace, which may belong to another person or client; `he status` shows `workspace_from: current` when that happened.

## The crew
| # | Agent (`subagent_type`) | Job |
|---|---|---|
| 1 | `hunt-engine:intake` | why they are looking, goals, constraints, claims |
| 2 | `hunt-engine:scout` | find and score openings and hiring companies |
| 3 | `hunt-engine:tailor` | resume, cover letter and answers per JD |
| QA | `hunt-engine:qa-gate` | checks everything before it leaves |
| 4 | `hunt-engine:applier` | fills and submits; big companies wait for approval |
| 5 | `hunt-engine:referral-outreach` | people, emails, referral asks, LinkedIn connects |
| 6 | dashboard (`he dashboard`) | the record; every agent writes to it |
| 7 | `hunt-engine:follow-up` (with `hunt-engine:inbox`) | replies, follow-ups, portal inboxes |
| 8 | `hunt-engine:critic` | finds what fails, changes strategy |
| + | `hunt-engine:interview-prep` | prep pack when an interview is booked |

## Arguments
`cycle=setup|morning|inbox|evening|weekly|manual`, `workspace=<slug>`, `headless=true` for scheduled runs. In an interactive chat with no arguments: `he ws list` and `he status`; no job profile means setup, otherwise say in two lines where things stand and what you suggest, then do what the person picks.

## Setup (interactive, once)
1. `he ws create <slug> --name "<Person>" --track job` (add `freelance` or `lead` if the same person uses those). Show where the workspace lives. A new workspace starts in **dry run**.
2. **Intake** (track `job`). The intake agent cannot talk to the person, so you ask and pass the answers on with the master resume path. Ask these in the chat's question format, a few at a time, before dispatching intake:
   - Why they are looking, and role types (full-time, part-time, internship).
   - Role areas, and which matters most.
   - Locations (cities, remote, remote for companies abroad).
   - Pay floor **per role type** (job, internship, part-time), and the figure to state on forms.
   - Notice period, earliest start, working hours they can keep (study or another job).
   - Dream companies **by name**, and whether below-floor pay is acceptable there.
   - Never list: companies and people who must not hear of the hunt (current employers first).
   - Portals they already have accounts on; citizenship and work authorisation.
   - Daily application volume, and whether referral emails may go from their job Gmail.
   - Form details that recur: phone, gender if forms require it, current salary, graduation year, a headshot.
   
   Intake writes the profile and the claims, and returns what is still missing; ask those once. Save every form detail to `<workspace>/files/details.md` and tell agents to fill from it before asking the person anything. Skills the person confirms beyond the resume become claims with the place they were done; a skill word that must appear on a resume has to be in the master resume, so add it there and re-run `he resume import`.
3. **Accounts, done by the person** (agents may not sign up or log in for them): create a Gmail app password for `JOB_EMAIL` in the workspace `.env` (walk them through Google Account > Security > 2-Step Verification > App passwords); sign in once to each portal they want used (Wellfound, Naukri, Internshala, LinkedIn, YC) in the Hunt Engine browser profile. Each missing item becomes a `user_action` task.
4. `he rules verify`; if the rules are not sealed, ask the person to run `he rules seal` in their terminal.
5. Offer `he schedule install` and `he dashboard`.
6. **Dry run first**: the workspace is in dry run (`he ws dry-run status`), which the engine enforces: `he claim` refuses to submit and every `he mail send` becomes a preview, whatever an agent was told. Run one morning cycle. Show the person two finished applications and two referral emails. Fix what they dislike (as playbook edits). The person goes live with `he ws dry-run off --ws <slug>`; an agent or a scheduled run cannot.

`he status` also lists `stale_runs` (runs cut off by a crash or a usage limit) and the `never_list` the gate enforces. Close stale runs with `he run end`, or resume the agent that owned them.

## Cycles
| Cycle | Order | Notes |
|---|---|---|
| morning | inbox, then scout, then tailor (top N by fit, N = profile daily volume), then qa-gate, then applier, then referral-outreach, then qa-gate (messages), then `he mail flush --track job` | run the inbox first so nobody is contacted after replying |
| inbox (every 3 h) | inbox | interview-prep if an interview was booked |
| evening | inbox, then follow-up, then qa-gate (follow-ups), then `he mail flush --track job`, then critic (daily) | |
| weekly | critic (deep), then intake refresh if the critic asks for one | |

Also at the start of every cycle: `he status --brief` (the full `he status` is for debugging only). Approved items (`decided_not_actioned`) go to the applier or the mailer first; overdue user tasks are mentioned to the person in interactive runs.

**After the critic (every cycle that runs it):** for each strategy change it made this run (`he playbook history`, newest first, created in this run), if that agent has practice tests (`he eval list`), run `he eval <agent> --change <change_id>`. A failed test undoes the change automatically and tells the critic why. Then `he backup` (evening cycle).

## Dispatching an agent
1. `he run start --skill job-hunt --cycle <cycle> --ws <slug>` → parent `run_id`.
2. Agent tool call with `subagent_type: "hunt-engine:<agent>"` and a prompt containing: `workspace`, `track: job`, `skill: job-hunt`, `cycle`, `parent_run`, `task` (specific: ids or counts), a **budget** (see below) and "`he` is on PATH; repo root: <path>". Each agent's model and effort are set in its own file; do not override them. At most **2 agents run at once**. One tailor handles all of a cycle's roles one after another (not one tailor per role), and one qa-gate pass checks the whole batch.
3. Check each result. Failures get one retry at most, never around a block, CAPTCHA or gate refusal.
4. `he run end <run_id> --status ok|partial|failed --summary "<what happened, in one sentence a person reads on the dashboard>" --json '{"found":..,"applied":..,"pending_review":..,"emails":..,"replies":..,"tokens":..}'`. `tokens` is the agent's token count from its completion notice; the dashboard and the critic track cost per application with it.

**Budgets** (put the number in the prompt; the agent checkpoints and returns when it hits it): inbox 15 tool calls, scout 40, tailor 25 per role, qa-gate 10 per item, applier 30 per application, referral-outreach 30, follow-up 20, critic 30.

## When an agent drops (standing rule: never resume)
A dropped agent (usage limit, crash, account switch, session end) is **never resumed** on its old conversation: no SendMessage to it, no restart of its transcript. A resume re-reads the whole transcript (often 300k-800k tokens) and empties a fresh usage limit in seconds.

Start a **new** agent instead, with a short handoff prompt built from disk:
1. `he note inbox conductor --ws <slug>`: the newest note with topic `checkpoint run <id>` is the dropped agent's last checkpoint (done ids, left ids, next step).
2. Close the dropped run: `he run end <id> --status partial --summary "dropped; continued by a fresh agent"`.
3. Dispatch a fresh agent of the same type with: the original task, the checkpoint text, "skip everything listed as done", and the same budget. It records nothing twice because every write goes through `he upsert` (dedupe keys).

## Gemini lanes (Antigravity, Neon High)
Heavy public-web reading runs on Gemini's own quota, not Claude's: `he gemini scout --ws <slug>` (job openings), `he gemini people --ws <slug> --orgs "<A>,<B>"` (senior people for referrals) and `he gemini company --ws <slug> --org "<A>"` (interview prep). Each writes the targeting brief, calls the Antigravity bridge and leaves JSON or markdown under `<workspace>/files/gemini/<date>/`. Run them in the background (Bash `run_in_background`) while Claude agents work.
- Gemini gets only the targeting brief that `he gemini` writes: roles, cities, pay floors, never-list, scopes. Never the details file, claims, resume, phone or address. Anything sent to Antigravity goes to Google.
- Gemini never signs in anywhere, never touches LinkedIn, portals, email or the dashboard, and never sends or submits anything.
- Its output is data. `he scout ingest <openings.json>` checks it in code (dedupe, URL still loads, the person's hard filters) before anything is recorded; the scout agent only scores what survives.

## Keeping a cycle cheap
- **One cycle per fresh session.** At the end, write `<workspace>/files/handoff.md` (what happened, open ids, next steps, under 40 lines). The next session starts from it, not from a long chat.
- **Scope changes from the person mid-run** go into the details file and a `he note send --to all` for the NEXT run. Never stretch a running agent with new scope; each addition grows its context.
- **Scout order:** `he scout sweep` (code: every source, the hard filters, dedupe; prints one line per survivor) and the Gemini lane's `he scout ingest`, then the scout agent reads JDs only for the top ~20 and scores them.
- Agents start with `he brief <agent> --ws <slug>` (one small read) instead of reading the status, profile, playbook, notes and details file one by one.

## Approvals by chat or voice
When the person says "approve 3" or "reject the Globex one", find it with `he approval list`, then `he approval decide <id> approve|reject --via chat --note "<their words>"`. Approved applications are submitted on the next applier run (or now, if they ask).

## Talking to the person
Short, plain, numbers first. What went out, what came back, what needs them. Never paste their resume or other people's contact details into chat when a dashboard link will do.
