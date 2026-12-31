#!/usr/bin/env node
// The deterministic half of the verify skill. No dependencies; Playwright and e2e live in the project's .verify/ folder.
//   init --start "<command>" --url <url>   write the notes folder
//   e2e --agent claude|codex --start "<command>" --url <url>   add e2e (AI steps, replayed without AI) to it
//   recall [--base <ref>]                  print the notes that matter for the current change
//   check  [--base <ref>] [--all]          validate the notes, run the kept tests, point at what is not covered
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const NOTES = '.verify';
const LIMIT = 200; // characters in a description: all of them are read on every run
// e2e is before 1.0 and changes between minor versions, so every version is pinned.
const E2E = { e2e: '0.26.1', '@e2e-dev/web': '0.17.2' };
const AGENTS = {
  claude: { call: 'claudeCode', needs: { '@e2e-dev/acp': '0.1.5', '@agentclientprotocol/claude-agent-acp': '0.120.1' } },
  codex: { call: 'codex', needs: { '@e2e-dev/acp': '0.1.5', '@agentclientprotocol/codex-acp': '2.18.0' } },
};

export function parse(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const pair = line.match(/^([a-z]+):\s*(.*)$/);
    if (!pair) throw new Error(`読めない行です: ${line}`);
    const value = pair[2].trim();
    const plain = v => v.trim().replace(/^(["'])(.*)\1$/, '$2');
    meta[pair[1]] = value.startsWith('[') && value.endsWith(']')
      ? value.slice(1, -1).split(',').map(plain).filter(Boolean) : plain(value);
  }
  return { meta, body: match[2] };
}

export function glob(pattern) {
  const source = pattern.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, found =>
    ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[found] ?? `\\${found}`);
  return new RegExp(`^${source}$`);
}
const list = value => (Array.isArray(value) ? value : value ? [value] : []);
const hits = (patterns, file) => list(patterns).some(p => glob(p).test(file));

const git = (root, ...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
const attempt = work => { try { return work(); } catch { return null; } };

export function base(root, wanted) {
  if (wanted) return git(root, 'merge-base', 'HEAD', wanted).trim();
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const found = attempt(() => git(root, 'merge-base', 'HEAD', ref).trim());
    if (found) return found;
  }
  return attempt(() => git(root, 'rev-parse', 'HEAD').trim());
}

export function changed(root, from) {
  const names = [git(root, 'ls-files', '--others', '--exclude-standard', '-z')];
  names.push(from ? git(root, 'diff', '--name-only', '-z', from) : git(root, 'ls-files', '-z'));
  return [...new Set(names.join('').split('\0').filter(Boolean))].sort();
}

export function load(root) {
  const home = join(root, NOTES), problems = [];
  const read = (path, need) => {
    const name = relative(root, path).split(sep).join('/');
    try {
      const { meta, body } = parse(readFileSync(path, 'utf8'));
      for (const key of need) if (!list(meta[key]).length) problems.push(`${name}: ${key} がありません`);
      if ((meta.description ?? '').length > LIMIT) problems.push(`${name}: description が長すぎます（${LIMIT}字まで）`);
      return { file: name, ...meta, body };
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
      return null;
    }
  };
  const folder = (kind, need) => (existsSync(join(home, kind)) ? readdirSync(join(home, kind)) : [])
    .filter(f => f.endsWith('.md')).sort().map(f => read(join(home, kind, f), need)).filter(Boolean);
  const app = existsSync(join(home, 'app.md')) ? read(join(home, 'app.md'), []) : null;
  const flows = folder('flows', ['description', 'paths', 'test']);
  const rules = folder('rules', ['description', 'source']);
  for (const flow of flows) for (const test of list(flow.test)) {
    if (!existsSync(join(root, test))) problems.push(`${flow.file}: テスト ${test} がありません`);
  }
  return { app: app ?? {}, flows, rules, problems };
}

export function pick(notes, files) {
  const work = files.filter(f => !f.startsWith(`${NOTES}/`) && !hits(['.claude/**', '.agents/**', '.codex/**'], f)
    && !hits(notes.app.ignore, f));
  const flows = work.length ? notes.flows.filter(flow => work.some(f => hits(flow.paths, f))) : notes.flows;
  return { work, flows, uncovered: work.filter(f => !notes.flows.some(flow => hits(flow.paths, f))) };
}

// Existing expectations that this change edits or deletes. Only a person may lower the bar.
export function loosened(root, from) {
  if (!from) return [];
  const diff = attempt(() => git(root, 'diff', '-U0', '--no-renames', from, '--', `${NOTES}/tests`, `${NOTES}/rules`)) ?? '';
  const found = [];
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) file = line.slice(4).replace(/^a\//, '');
    else if (line.startsWith('-') && file !== '/dev/null' && (file.includes('/rules/') ? line.length > 1 : /\bexpect\b/.test(line)))
      found.push(`${file}: ${line.slice(1).trim()}`);
  }
  return found;
}

const isE2e = test => test.endsWith('.e2e.mjs');

export function tally(report) {
  const files = {};
  const visit = (suite, file) => {
    const at = suite.file ?? file;
    for (const spec of suite.specs ?? []) for (const test of spec.tests) {
      const row = (files[spec.file ?? at] ??= { passed: 0, failed: [], skipped: [], flaky: [] });
      if (test.status === 'expected') row.passed++;
      else if (test.status === 'flaky') row.flaky.push(spec.title);
      else if (test.status === 'skipped') row.skipped.push(spec.title);
      else row.failed.push(spec.title);
    }
    for (const child of suite.suites ?? []) visit(child, at);
  };
  for (const suite of report.suites ?? []) visit(suite, suite.file);
  return { files, errors: (report.errors ?? []).map(e => (e.message ?? '').split('\n')[0]), root: report.config?.rootDir };
}

// Why e2e could not replay a step, in words that lead to the right next move (SKILL.md, tools/e2e.md).
function why(reason) {
  if (reason === 'no-entry') return '記録がまだありません';
  if (reason === 'invalid-entry') return '記録が壊れているか、古い形です。記録し直してください';
  if (!reason || reason === 'gap' || reason === 'truncated') return '毎回AIを使うステップです。書き方を変えてください';
  return `画面が記録と合いません。不具合か、頼まれた変更かを確かめてください: ${reason}`;
}

// The same rows from e2e's report. `live` holds the tests with a step that could not be replayed without AI.
export function tallyE2e({ run }) {
  const files = {};
  for (const test of run.results) {
    if (test.selected === false) continue;
    const row = (files[test.file] ??= { passed: 0, failed: [], skipped: [], flaky: [], live: [] }), title = test.titlePath.join(' > ');
    const live = test.attempts.flatMap(a => a.steps).find(s => s.api.startsWith('agent.') && s.cache?.mode !== 'self-finalized');
    if (live) row.live.push(`「${title}」（${live.api}: ${why(live.cache?.reason)}）`);
    else if (test.status === 'passed') row.passed++;
    else if (test.status === 'flaky') row.flaky.push(title);
    else if (test.status === 'skipped') row.skipped.push(title);
    else row.failed.push(title);
  }
  return { files, errors: run.errors.map(e => `${e.code} ${e.message.split('\n')[0]}`) };
}

// Each runner returns { problems, rows }, with rows keyed by the absolute path of the test file.
function playwright(root, tests, notes) {
  const config = resolve(root, notes.app.config ?? `${NOTES}/playwright.config.mjs`);
  if (!existsSync(config)) return { problems: [`Playwrightの設定がありません: ${relative(root, config)}`] };
  const out = mkdtempSync(join(tmpdir(), 'verify-')), json = join(out, 'report.json');
  try {
    const run = spawnSync('npx', ['--no-install', 'playwright', 'test', '--config', config, '--reporter', 'list,json',
      ...tests.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))],
      { cwd: dirname(config), stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: json } });
    if (!existsSync(json)) return { problems: [`Playwrightを動かせませんでした（終了コード ${run.status}）。${relative(root, dirname(config)) || '.'} で npm install を確かめてください`] };
    const result = tally(JSON.parse(readFileSync(json, 'utf8')));
    return { problems: result.errors.map(e => `Playwright: ${e}`),
      rows: Object.fromEntries(Object.entries(result.files).map(([f, row]) => [resolve(result.root ?? dirname(config), f), row])) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function e2eReplay(root, tests) {
  const home = join(root, NOTES), config = join(home, 'e2e.config.mjs'), json = join(home, '.e2e/report.json');
  if (!existsSync(config)) return { problems: [`e2eの設定がありません: ${relative(root, config)}`] };
  const started = Date.now();
  // VERIFY_REPLAY makes the config use an executor that never calls AI; --strict-cache fails a recording that no longer fits.
  const run = spawnSync('npx', ['--no-install', 'e2e', 'run', '--config', config, '--output', '.e2e', '--reporter', 'list', '--strict-cache', ...tests],
    { cwd: home, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, VERIFY_REPLAY: '1', E2E_TELEMETRY_DISABLED: '1' } });
  // A run that stops before its tests leaves the previous report in place.
  const report = attempt(() => JSON.parse(readFileSync(json, 'utf8')));
  if (!report || Date.parse(report.run.startedAt) < started) return { problems: [`e2eを動かせませんでした（終了コード ${run.status}）。上の表示と、${NOTES} での npm install、Node.js の版（${NODE}）を確かめてください`] };
  const { files, errors } = tallyE2e(report), problems = errors.map(e => `e2e: ${e}`);
  const clean = Object.values(files).every(row => !row.failed.length && !row.live.length);
  if (run.status && clean && !problems.length) problems.push(`e2e: 終了コード ${run.status} で終わりました。上の表示を確かめてください`);
  return { problems, rows: Object.fromEntries(Object.entries(files).map(([f, row]) => [resolve(home, f), row])) };
}

function runTests(root, notes, flows) {
  const tests = [...new Set(flows.flatMap(f => list(f.test)))].map(t => resolve(root, t)), started = Date.now();
  const problems = [];
  let passed;
  for (const [runner, mine] of [[playwright, tests.filter(t => !isE2e(t))], [e2eReplay, tests.filter(isE2e)]]) {
    if (!mine.length) continue;
    const result = runner(root, mine, notes);
    problems.push(...result.problems);
    if (!result.rows) continue;
    for (const test of mine) {
      const row = result.rows[test], name = relative(root, test);
      if (!row) { problems.push(`${name}: テストが1件も動いていません`); continue; }
      for (const title of row.failed) problems.push(`${name}: 失敗「${title}」`);
      for (const text of row.live ?? []) problems.push(`${name}: AIなしで再生できません${text}`);
      for (const title of row.skipped) problems.push(`${name}: スキップ「${title}」（合格には数えません）`);
      for (const title of row.flaky) problems.push(`${name}: 不安定「${title}」（やり直して通りました）`);
    }
    passed = Object.values(result.rows).reduce((n, row) => n + row.passed, passed ?? 0);
  }
  return { problems, passed, seconds: ((Date.now() - started) / 1000).toFixed(1) };
}

const show = (title, rows) => rows.length && console.log(`\n${title}\n${rows.map(r => `- ${r}`).join('\n')}`);

function recall(root, options) {
  if (!existsSync(join(root, NOTES))) {
    console.log('ノートがまだありません。初回の手順（SKILL.md の「初回だけ」）から始めてください。');
    return 0;
  }
  const notes = load(root), files = changed(root, base(root, options.base)), { work, flows, uncovered } = pick(notes, files);
  console.log(`動かし方: ${notes.app.file ?? '（なし）'} ／ 使う道具: ${list(notes.app.tools).join('、') || 'なし'}`);
  show('今回の変更', work.slice(0, 40).concat(work.length > 40 ? [`ほか${work.length - 40}件`] : []));
  show(work.length ? '関係する操作' : '変更が無いので、すべての操作', flows.map(f => `${f.description}（${f.file} ／ ${list(f.test).join('、')}）`));
  show('ほかの操作', notes.flows.filter(f => !flows.includes(f)).map(f => `${f.description}（${f.file}）`));
  show('プロダクトの決まり（当てはまるものだけ開く）', notes.rules.map(r => `${r.description}（${r.file}）`));
  show('まだどの操作にも入っていない変更（AIが確かめる所）', uncovered);
  show('ノートの直す所', notes.problems);
  return 0;
}

function check(root, options) {
  if (!existsSync(join(root, NOTES))) { console.error('ノートがありません。先に init をしてください。'); return 2; }
  const notes = load(root), from = base(root, options.base), { flows, uncovered } = pick(notes, changed(root, from));
  const chosen = options.all ? notes.flows : flows, todo = [...notes.problems];
  if (!notes.flows.length) todo.push('大事な操作がまだ1つもありません');
  for (const file of uncovered) todo.push(`${file}: どの操作にも入っていません。操作の paths に足すか、画面に関係なければ app.md の ignore に足してください`);
  let result = {};
  if (chosen.length && !notes.problems.length) { result = runTests(root, notes, chosen); todo.push(...result.problems); }
  if (result.passed !== undefined) console.log(`\n残したテスト: ${result.passed}件合格（${result.seconds}秒、操作 ${chosen.length}/${notes.flows.length}）`);
  show('人に確認すること（前からある期待値か決まりが変わっています）', loosened(root, from));
  show('まだ終わっていないこと', todo);
  if (!todo.length) console.log('\nノートとテストはそろっています。');
  return todo.length ? 1 : 0;
}

function init(root, options) {
  const home = join(root, NOTES);
  if (existsSync(home)) { console.error(`${NOTES}/ はもうあります。`); return 2; }
  if (!options.start || !options.url) { console.error('使い方: init --start "<起動コマンド>" --url <URL>'); return 2; }
  const files = {
    'app.md': `---\nignore: ["**/*.md", ".github/**", ".gitignore"]\ntools: []\n---\n\n# 動かし方\n\n起動コマンドとURLは playwright.config.mjs にある。ここには、それ以外に知っておくことを書く。\n\n- データの初期化: （まだ調べていない）\n- ログイン: （まだ調べていない）\n`,
    'playwright.config.mjs': `import { defineConfig, devices } from '@playwright/test';\n\nconst url = process.env.VERIFY_URL ?? ${JSON.stringify(options.url)};\n\nexport default defineConfig({\n  testDir: './tests',\n  forbidOnly: true,\n  workers: 1,\n  timeout: 30_000,\n  outputDir: './results',\n  use: { baseURL: url, trace: 'retain-on-failure', screenshot: 'only-on-failure' },\n  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],\n  // 動いているアプリがあれば、それを使う。無ければ起動し、終わったら止める。\n  webServer: process.env.VERIFY_URL ? undefined : {\n    command: ${JSON.stringify(options.start)},\n    cwd: '..',\n    url,\n    reuseExistingServer: !process.env.CI,\n    timeout: 120_000,\n  },\n});\n`,
    'package.json': `${JSON.stringify({ private: true, type: 'module', dependencies: { '@playwright/test': '^1.66.1' }, devDependencies: { '@playwright/cli': '^0.1.27' } }, null, 2)}\n`,
    '.gitignore': 'node_modules/\nresults/\n.playwright-cli/\n',
  };
  for (const kind of ['flows', 'rules', 'tests']) mkdirSync(join(home, kind), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  console.log(`${NOTES}/ を作りました。次に ${NOTES}/ の中で npm install と npx playwright install chromium を実行してください。`);
  return 0;
}

const NODE = '22.22.3以上の22系か、24.8以上';
export function supported(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major === 22 ? minor > 22 || (minor === 22 && patch >= 3) : major === 24 ? minor >= 8 : major > 24;
}

function e2e(root, options) {
  const home = join(root, NOTES), agent = Object.hasOwn(AGENTS, options.agent ?? '') && AGENTS[options.agent];
  if (!existsSync(home)) { console.error('ノートがありません。先に init をしてください。'); return 2; }
  if (existsSync(join(home, 'e2e.config.mjs'))) { console.error(`${NOTES}/e2e.config.mjs はもうあります。`); return 2; }
  if (!agent || !options.start || !options.url) { console.error('使い方: e2e --agent claude|codex --start "<起動コマンド>" --url <URL>'); return 2; }
  if (!supported(process.versions.node)) { console.error(`e2eには Node.js ${NODE} が要ります（今は ${process.versions.node}）。`); return 2; }
  const path = join(home, 'package.json'), pack = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { private: true, type: 'module' };
  // dependencies replay the kept tests; devDependencies are for AI, so CI can leave them out (--omit=dev).
  const { '@playwright/test': runner, ...dev } = pack.devDependencies ?? {}; // where an earlier init put it
  pack.dependencies = { ...(runner && { '@playwright/test': runner }), ...pack.dependencies, ...E2E };
  pack.devDependencies = { ...dev, ...agent.needs };
  const ignore = join(home, '.gitignore'), ignored = existsSync(ignore) ? readFileSync(ignore, 'utf8').trimEnd() : '';
  const config = `import { web } from '@e2e-dev/web';

const url = process.env.VERIFY_URL ?? ${JSON.stringify(options.url)};

// verify.mjs check は VERIFY_REPLAY を付けて動かす。記録を再生するだけで、AIが要る所では止まる。
const replayOnly = {
  name: 'replay-only',
  version: '1',
  runStep: async () => ({ status: 'blocked', errorCode: 'AUTOMATION_UNSUPPORTED', summary: 'AIなしで再生できる記録がありません' }),
  answer: async () => { throw new Error('AIなしでは答えられません'); },
};
const executor = process.env.VERIFY_REPLAY ? replayOnly : (await import('@e2e-dev/acp')).${agent.call}();

export default {
  projectId: ${JSON.stringify(basename(root))}, // 記録はこの名前に結び付く。変えると記録し直しになる
  tests: ['tests/**/*.e2e.mjs'],
  workers: 1,
  agents: { default: { executor } },
  targets: [{
    name: 'web',
    engine: web(),
    app: {
      identity: 'app',
      url,
      // 動いているアプリがあれば、それを使う。無ければ起動し、終わったら止める。
      command: process.env.VERIFY_URL ? undefined : {
        executable: 'sh',
        args: ['-c', ${JSON.stringify(options.start)}],
        cwd: '..',
        reuseExisting: true,
        startupTimeout: 120_000,
        inheritEnv: [], // アプリに渡す環境変数の名前。書いたものだけが渡る
      },
    },
  }],
};
`;
  writeFileSync(join(home, 'e2e.config.mjs'), config);
  writeFileSync(path, `${JSON.stringify(pack, null, 2)}\n`);
  writeFileSync(ignore, `${ignored}\n.e2e/*\n!.e2e/cache/\n`.trimStart());
  console.log(`e2eを足しました。次に ${NOTES}/ の中で npm install を実行してください。ブラウザは初めて動かすときに入ります。`);
  return 0;
}

function main([command, ...rest]) {
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--all') options.all = true;
    else if (['--base', '--start', '--url', '--agent'].includes(rest[i]) && rest[i + 1]) options[rest[i].slice(2)] = rest[++i];
    else { console.error(`分からない指定です: ${rest[i]}`); return 2; }
  }
  const root = attempt(() => git('.', 'rev-parse', '--show-toplevel').trim());
  if (!root) { console.error('Gitのリポジトリの中で動かしてください。'); return 2; }
  const work = { init, e2e, recall, check }[command];
  if (!work) { console.error('使い方: verify.mjs init | e2e | recall | check'); return 2; }
  try { return work(root, options); } catch (error) { console.error(error.message.split('\n')[0]); return 2; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
