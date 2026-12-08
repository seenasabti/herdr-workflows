// Reports how much context each step of a workflow run used in Claude Code:
// the context at its first turn, its peak, how often it compacted, and what
// filled it before the first compaction.
//
//   npm run context-report -- [run id or workflow name] [--json]
//
// With no argument it reports the latest run. Token counts for the start and
// peak come from Claude Code's usage records; the sources are estimated from
// tool output at about four characters per token.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDirectory } from '../mods/herdr-workflows/paths.js';

const RUNS = 'herdr-workflows.runs.v1';
const CHARS_PER_TOKEN = 4;
const DOC = /\.(md|mdx|markdown|txt|rst)\b/i;

// Which kind of reading a tool result was, from the call that produced it.
export function category(tool, input = {}) {
  const path = String(input.file_path ?? input.path ?? ''), command = String(input.command ?? '');
  const target = `${path} ${command}`;
  if (target.includes('/data/herdr-workflows/')) return 'workflow results';
  // Claude Code saves a tool result too large for the context under its project
  // folder; reading it back costs context again.
  if (target.includes('/.claude/projects/')) return target.includes('/tool-results/') ? 'oversized output' : target.includes('/memory/') ? 'memory' : 'own transcript';
  if (tool === 'Agent' || tool === 'Task') return 'subagent replies';
  if (tool === 'Read') return DOC.test(path) ? 'docs' : 'source';
  if (tool === 'Grep' || tool === 'Glob') return 'source';
  if (tool !== 'Bash') return 'other tools';
  if (/\b(vitest|jest|pytest|cypress|playwright|tsc|eslint|nx|npm|npx|yarn|pnpm|make|cargo|go test)\b/.test(command)) return 'builds and tests';
  if (/(^|[;&|(]\s*)git\b/.test(command)) return 'git';
  if (DOC.test(command) && /\b(sed|cat|head|tail|grep|rg|awk|less)\b/.test(command)) return 'docs';
  if (/\b(sed|cat|head|tail|grep|rg|awk|ls|find|wc|tree|diff)\b/.test(command)) return 'source';
  return 'other commands';
}

// The one file a call read, when it names exactly one.
function fileRead(tool, input = {}) {
  if (tool === 'Read') return input.file_path ?? null;
  if (tool !== 'Bash') return null;
  const command = String(input.command ?? '');
  if (!/\b(sed|cat|head|tail|awk)\b/.test(command)) return null;
  const files = [...new Set(command.match(/[\w./~-]+\.[a-z]{1,5}\b/gi) ?? [])].filter(file => !/^\d/.test(file));
  return files.length === 1 ? files[0] : null;
}

const records = text => text.split('\n').filter(line => line.trim()).flatMap(line => {
  try { return [JSON.parse(line)]; } catch { return []; }
});
const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : '';
const resultSize = content => typeof content === 'string' ? content.length
  : Array.isArray(content) ? content.reduce((sum, part) => sum + (part?.type === 'text' ? part.text.length : part?.type === 'image' ? 6000 : 0), 0) : 0;

// The step a session ran, from the workflow prompt it started with.
export function sessionStep(lines) {
  const first = lines.find(line => line.type === 'user' && !line.isSidechain && textOf(line.message?.content).includes('## Workflow execution context'));
  if (!first) return null;
  const prompt = textOf(first.message.content);
  const step = /^Your step: ("(?:[^"\\]|\\.)*") \(.*\); attempt (\d+)\.$/m.exec(prompt);
  if (!step) return null;
  return { prompt, step: JSON.parse(step[1]), attempt: Number(step[2]) };
}

export function sessionStats(lines) {
  const usage = new Map(), tools = new Map(), sources = {}, files = {};
  let compactions = 0;
  for (const line of lines) {
    if (line.isSidechain) continue;
    if (line.type === 'system' && line.subtype === 'compact_boundary') { compactions++; continue; }
    const content = line.message?.content;
    if (line.type === 'assistant') {
      const u = line.message?.usage;
      if (u && line.message.id) usage.set(line.message.id, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0));
      for (const part of Array.isArray(content) ? content : []) if (part?.type === 'tool_use') tools.set(part.id, part);
    }
    // Sources count until the first compaction, when they last filled the window.
    if (line.type === 'user' && !compactions && Array.isArray(content)) {
      for (const part of content) {
        if (part?.type !== 'tool_result') continue;
        const call = tools.get(part.tool_use_id), size = resultSize(part.content);
        const kind = category(call?.name, call?.input);
        sources[kind] = (sources[kind] ?? 0) + size;
        const file = fileRead(call?.name, call?.input);
        if (file) files[file] = { chars: (files[file]?.chars ?? 0) + size, reads: (files[file]?.reads ?? 0) + 1 };
      }
    }
  }
  const totals = [...usage.values()];
  return { start: totals[0] ?? null, peak: totals.length ? Math.max(...totals) : null, compactions, turns: totals.length, sources, files };
}

// Claude Code keeps a folder of transcripts per working directory, named by
// replacing every character that is not a letter or digit with "-".
export const transcriptFolder = (folder, claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')) =>
  join(claudeHome, 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'));

// Every session of this run, keyed by step id and attempt number.
export function runSessions(run, folder) {
  const sessions = new Map();
  if (!existsSync(folder)) return sessions;
  const marker = runDirectory(run.id) + '/';
  for (const name of readdirSync(folder).filter(name => name.endsWith('.jsonl'))) {
    const text = readFileSync(join(folder, name), 'utf8');
    if (!text.includes(marker)) continue;
    const lines = records(text), started = sessionStep(lines);
    if (!started || !started.prompt.includes(marker)) continue;
    sessions.set(`${started.step}#${started.attempt}`, { file: name, ...sessionStats(lines) });
  }
  return sessions;
}

export function runReport(run, sessions) {
  const rows = [];
  for (const step of run.steps) {
    const tries = (step.attempt ?? 0) + 1;
    for (let attempt = 1; attempt <= tries; attempt++) {
      const session = sessions.get(`${step.id}#${attempt}`);
      const program = basename(String(step.argv?.[0] ?? '')).replace(/\.exe$/, '');
      // The same file can be read by absolute path or relative to the worktree.
      const relative = file => file.startsWith(run.folder + '/') ? file.slice(run.folder.length + 1) : file;
      const files = session && Object.entries(session.files).reduce((all, [file, read]) => {
        const key = relative(file);
        all[key] = { chars: (all[key]?.chars ?? 0) + read.chars, reads: (all[key]?.reads ?? 0) + read.reads };
        return all;
      }, {});
      if (session) rows.push({ step: step.id, name: step.name, attempt, ...session, files });
      else if (step.status !== 'queued' || attempt < tries) rows.push({ step: step.id, name: step.name, attempt, missing: program && program !== 'claude' ? `${program} sessions are not measured` : 'no Claude Code transcript found' });
    }
  }
  return rows;
}

const k = tokens => tokens == null ? '–' : `${Math.round(tokens / 1000)}K`;
const pad = (value, width, right = false) => { const text = String(value); return right ? text.padStart(width) : text.padEnd(width); };
export function formatReport(run, rows) {
  const out = [`${run.name} · run ${run.id} · ${run.steps.length} steps · ${run.folder}`, ''];
  out.push(`${pad('Step', 36)} ${pad('Try', 3, true)} ${pad('Start', 6, true)} ${pad('Peak', 6, true)} ${pad('Compacted', 9, true)} ${pad('Turns', 5, true)}  Largest sources before the first compaction`);
  for (const row of rows) {
    const label = pad(row.name.length > 36 ? row.name.slice(0, 35) + '…' : row.name, 36);
    if (row.missing) { out.push(`${label} ${pad(row.attempt, 3, true)}  ${row.missing}`); continue; }
    const sources = Object.entries(row.sources).sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([kind, chars]) => `${kind} ${k(chars / CHARS_PER_TOKEN)}`).join(' · ');
    out.push(`${label} ${pad(row.attempt, 3, true)} ${pad(k(row.start), 6, true)} ${pad(k(row.peak), 6, true)} ${pad(row.compactions, 9, true)} ${pad(row.turns, 5, true)}  ${sources}`);
  }
  const measured = rows.filter(row => !row.missing);
  if (measured.length) {
    const starts = measured.map(row => row.start).filter(Number.isFinite).sort((a, b) => a - b);
    const compactions = measured.reduce((sum, row) => sum + row.compactions, 0);
    out.push('', `${measured.length} sessions · median start ${k(starts[Math.floor(starts.length / 2)])} · ${measured.filter(row => row.compactions).length} compacted · ${(compactions / measured.length).toFixed(1)} compactions per session`);
    const files = {};
    for (const row of measured) for (const [file, read] of Object.entries(row.files)) {
      files[file] ??= { chars: 0, sessions: 0 }; files[file].chars += read.chars; files[file].sessions++;
    }
    const most = Object.entries(files).sort((a, b) => b[1].chars - a[1].chars).slice(0, 5);
    if (most.length) out.push('Most-read files before the first compaction:', ...most.map(([file, read]) => `  ${k(read.chars / CHARS_PER_TOKEN)} in ${read.sessions} ${read.sessions === 1 ? 'session' : 'sessions'}  ${file}`));
  }
  return out.join('\n');
}

export function chooseRun(runs, query) {
  if (!query) return runs.find(run => run.steps.some(step => step.status !== 'queued')) ?? runs[0];
  const lower = query.toLowerCase();
  return runs.find(run => run.id === query) ?? runs.find(run => run.name.toLowerCase().includes(lower));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), json = args.includes('--json'), query = args.find(arg => !arg.startsWith('--'));
  const home = process.env.HERDR_APP_HOME || join(homedir(), '.config', 'herdr-app');
  const runs = (JSON.parse(readFileSync(join(home, 'shared.json'), 'utf8'))[RUNS] ?? []).sort((a, b) => b.created - a.created);
  const run = chooseRun(runs, query);
  if (!run) { console.error(query ? `No run matches "${query}".` : 'No workflow runs found.'); process.exit(1); }
  const rows = runReport(run, runSessions(run, transcriptFolder(run.folder)));
  console.log(json ? JSON.stringify({ run: { id: run.id, name: run.name, folder: run.folder }, steps: rows }, null, 2) : formatReport(run, rows));
}
