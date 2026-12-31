import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { changed, glob, load, loosened, parse, pick, supported, tally, tallyE2e } from '../skills/verify/scripts/verify.mjs';

const script = resolve(import.meta.dirname, '../skills/verify/scripts/verify.mjs');

function project(t, files = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'verify-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' });
  const write = (name, text) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'x'); };
  git('init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) write(name, text);
  commit();
  return { root, git, write, commit, run: (...args) => spawnSync('node', [script, ...args], { cwd: root, encoding: 'utf8' }) };
}
const NOTES = {
  '.verify/app.md': '---\nignore: ["**/*.md"]\ntools: [visual]\n---\n',
  '.verify/flows/order.md': '---\ndescription: 注文する\npaths: ["src/orders/**"]\ntest: .verify/tests/order.spec.mjs\n---\n',
  '.verify/flows/login.md': '---\ndescription: ログインする\npaths: [src/login.js]\ntest: .verify/tests/login.spec.mjs\n---\n',
  '.verify/rules/cancel.md': '---\ndescription: 取り消した注文は戻らない\nsource: Issue #12\n---\n本文\n',
  '.verify/tests/order.spec.mjs': "test('a', () => {\n  expect(1).toBe(1);\n});\n",
  '.verify/tests/login.spec.mjs': '',
  'src/orders/new.js': '', 'src/login.js': '',
};

test('ノートの頭の部分を読む', () => {
  assert.deepEqual(parse('---\n# メモ\ndescription: "a: b"\npaths: ["a/**", b.js]\n---\n本文').meta, { description: 'a: b', paths: ['a/**', 'b.js'] });
  assert.throws(() => parse('---\nなにか\n---\n'));
});

test('場所の書き方が、思ったファイルにだけ当たる', () => {
  for (const [pattern, file, want] of [['src/**', 'src/a/b.js', true], ['src/*.js', 'src/a/b.js', false], ['**/*.md', 'README.md', true],
    ['**/*.md', 'a/b/c.md', true], ['a.js', 'abjs', false], ['app/[id]/page.tsx', 'app/[id]/page.tsx', true], ['src/**/x.js', 'src/x.js', true]])
    assert.equal(glob(pattern).test(file), want, `${pattern} ${file}`);
});

test('変更に関係する操作だけを選び、どこにも入っていない変更を示す', t => {
  const { root, write } = project(t, NOTES);
  assert.equal(pick(load(root), changed(root, 'HEAD')).flows.length, 2); // 変更なし: 全部
  write('src/orders/new.js', '1'); write('src/日本語 画面.js', '1'); write('memo.md', '1');
  const { flows, uncovered } = pick(load(root), changed(root, 'HEAD'));
  assert.deepEqual(flows.map(f => f.description), ['注文する']);
  assert.deepEqual(uncovered, ['src/日本語 画面.js']);
});

test('思い出すとき、説明だけを出して本文は出さない', t => {
  const { run, write } = project(t, NOTES);
  write('src/orders/new.js', '1');
  const { stdout, status } = run('recall');
  assert.equal(status, 0);
  assert.match(stdout, /関係する操作\n- 注文する/);
  assert.match(stdout, /ほかの操作\n- ログインする/);
  assert.match(stdout, /取り消した注文は戻らない/);
  assert.doesNotMatch(stdout, /本文/);
});

test('ノートの不備を見つけ、合格にしない', t => {
  const { root, run, write } = project(t, NOTES);
  write('.verify/rules/new.md', '---\ndescription: 出どころが無い\n---\n');
  write('.verify/flows/gone.md', '---\ndescription: x\npaths: [x]\ntest: .verify/tests/none.spec.mjs\n---\n');
  assert.deepEqual(load(root).problems.sort(), ['.verify/flows/gone.md: テスト .verify/tests/none.spec.mjs がありません', '.verify/rules/new.md: source がありません']);
  assert.equal(run('check').status, 1);
});

test('前からある期待値と決まりの変更だけを、人の確認に回す', t => {
  const { root, write } = project(t, NOTES);
  write('.verify/tests/order.spec.mjs', "test('a', () => {\n  expect(1).toBe(2);\n});\n");
  write('.verify/tests/new.spec.mjs', 'expect(1).toBe(1);\n');
  assert.deepEqual(loosened(root, 'HEAD'), ['.verify/tests/order.spec.mjs: expect(1).toBe(1);']);
  write('.verify/rules/cancel.md', NOTES['.verify/rules/cancel.md'].replace('戻らない', '戻る'));
  assert.equal(loosened(root, 'HEAD').length, 2);
});

test('スキップと不安定を、合格に数えない', () => {
  const spec = (title, status) => ({ title, file: 'a.spec.mjs', tests: [{ status }] });
  const { files } = tally({ suites: [{ file: 'a.spec.mjs', specs: [spec('1', 'expected'), spec('2', 'skipped')],
    suites: [{ specs: [spec('3', 'flaky'), spec('4', 'unexpected')] }] }] });
  assert.deepEqual(files['a.spec.mjs'], { passed: 1, failed: ['4'], skipped: ['2'], flaky: ['3'] });
});

test('初回にノートのひな形を作り、2回目は上書きしない', t => {
  const { root, run } = project(t, { 'a.js': '' });
  assert.match(run('recall').stdout, /ノートがまだありません/);
  assert.equal(run('init').status, 2);
  assert.equal(run('init', '--start', 'npm run "dev"', '--url', 'http://localhost:3000').status, 0);
  assert.match(readFileSync(join(root, '.verify/playwright.config.mjs'), 'utf8'), /command: "npm run \\"dev\\""/);
  assert.deepEqual(load(root).problems, []);
  assert.equal(run('init', '--start', 'x', '--url', 'y').status, 2);
  assert.equal(run('check').status, 1); // 操作がまだ無い
});

test('Playwrightが入っていなければ、合格にせず理由を出す', t => {
  const { root, run } = project(t, { 'a.js': '' });
  run('init', '--start', 'x', '--url', 'http://localhost:1');
  mkdirSync(join(root, '.verify/tests'), { recursive: true });
  writeFileSync(join(root, '.verify/tests/a.spec.mjs'), '');
  writeFileSync(join(root, '.verify/flows/a.md'), '---\ndescription: a\npaths: [a.js]\ntest: .verify/tests/a.spec.mjs\n---\n');
  const { status, stdout } = run('check');
  assert.equal(status, 1);
  assert.match(stdout, /npm install を確かめてください/);
});

// e2eの報告の見本。形は e2e 0.26.1 の report-1 から取った。
const result = (title, status, steps = [], more = {}) =>
  ({ file: 'tests/buy.e2e.mjs', titlePath: [title], selected: true, status, attempts: [{ steps }], ...more });
const act = (mode, reason) => ({ api: 'agent.act', cache: { mode, reason } });
const report = (results, more = {}) => ({ run: { results, errors: [], ...more } });

// 本物の代わりに、渡された引数と環境変数を書き残し、決めた報告を置く e2e を入れる。
function withE2e(t, output, status = 0) {
  const made = project(t, { ...NOTES,
    '.verify/flows/buy.md': '---\ndescription: 買う\npaths: ["src/buy/**"]\ntest: .verify/tests/buy.e2e.mjs\n---\n',
    '.verify/tests/buy.e2e.mjs': '', '.verify/e2e.config.mjs': '', '.verify/playwright.config.mjs': '', 'src/buy/a.js': '' });
  made.write('.verify/node_modules/.bin/e2e', `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync('called.json', JSON.stringify({ args: process.argv.slice(2), replay: process.env.VERIFY_REPLAY, telemetry: process.env.E2E_TELEMETRY_DISABLED }));
const output = ${JSON.stringify(output)};
if (output) { output.run.startedAt ??= new Date().toISOString(); fs.mkdirSync('.e2e', { recursive: true }); fs.writeFileSync('.e2e/report.json', JSON.stringify(output)); }
process.exit(${status});
`);
  chmodSync(join(made.root, '.verify/node_modules/.bin/e2e'), 0o755);
  made.write('src/buy/a.js', '1'); // 買う操作だけが関係する
  return made;
}

test('e2eの報告から、AIなしで通ったものだけを合格に数える', () => {
  const { files, errors } = tallyE2e(report([
    result('再生', 'passed', [act('self-finalized')]), result('AIなし', 'passed', [{ api: 'expect.toBeVisible' }]),
    result('記録なし', 'failed', [act('missed', 'no-entry')]), result('古い', 'failed', [act('self-finalized'), act('agent-concluded', 'end-mismatch')]),
    result('AIが動いた', 'passed', [act('missed', 'no-entry')]), result('毎回', 'passed', [{ api: 'agent.assert' }]),
    result('記録できない', 'failed', [act('agent-concluded', 'gap')]), result('壊れた', 'failed', [act('missed', 'invalid-entry')]),
    result('落ちた', 'failed'), result('中断', 'interrupted'), result('時間切れ', 'timed-out'), result('飛ばす', 'skipped'), result('ゆらぐ', 'flaky'),
    result('選んでいない', 'skipped', [], { selected: false }),
  ], { errors: [{ code: 'MODEL_UNAVAILABLE', message: '1行目\n2行目' }] }));
  const { live, ...row } = files['tests/buy.e2e.mjs'];
  assert.deepEqual(row, { passed: 2, failed: ['落ちた', '中断', '時間切れ'], skipped: ['飛ばす'], flaky: ['ゆらぐ'] });
  assert.deepEqual(live.map(text => text.match(/「(.+?)」/)[1]), ['記録なし', '古い', 'AIが動いた', '毎回', '記録できない', '壊れた']);
  assert.match(live[0], /記録がまだありません/);
  assert.match(live[1], /画面が記録と合いません.*end-mismatch/);
  assert.match(live[3], /毎回AIを使う/);
  assert.match(live[4], /毎回AIを使う/);
  assert.match(live[5], /記録し直して/);
  assert.deepEqual(errors, ['MODEL_UNAVAILABLE 1行目']);
});

test('e2eのテストは、再生だけの指定でe2eに渡す', t => {
  const { root, run } = withE2e(t, report([result('買う', 'passed', [act('self-finalized')])]));
  const { status, stdout } = run('check');
  assert.equal(status, 0, stdout);
  assert.match(stdout, /残したテスト: 1件合格/);
  const called = JSON.parse(readFileSync(join(root, '.verify/called.json'), 'utf8'));
  assert.equal(called.replay, '1');
  assert.equal(called.telemetry, '1');
  assert.ok(called.args.includes('--strict-cache'));
  assert.equal(called.args.at(-1), join(root, '.verify/tests/buy.e2e.mjs'));
});

test('Playwrightとe2eの結果を、1つにまとめる', t => {
  const { run } = withE2e(t, report([result('買う', 'passed')]));
  const { status, stdout } = run('check', '--all'); // Playwrightは入っていない
  assert.equal(status, 1);
  assert.match(stdout, /残したテスト: 1件合格/);
  assert.match(stdout, /Playwrightを動かせませんでした/);
});

test('e2eが途中で止まったら、合格にしない', async t => {
  const passed = [result('買う', 'passed')], old = report(passed, { startedAt: '2020-01-01T00:00:00.000Z' });
  for (const [name, output, status, want] of [
    ['報告が無い', null, 2, /e2eを動かせませんでした（終了コード 2）/],
    ['前回の報告が残っている', old, 2, /e2eを動かせませんでした（終了コード 2）/],
    ['全体のエラー', report(passed, { errors: [{ code: 'X', message: 'y' }] }), 3, /e2e: X y/],
    ['理由の分からない失敗', report(passed), 3, /終了コード 3 で終わりました/],
    ['1件も動いていない', report([]), 0, /テストが1件も動いていません/],
  ]) await t.test(name, t => {
    const { status: code, stdout } = withE2e(t, output, status).run('check');
    assert.equal(code, 1);
    assert.match(stdout, want);
  });
});

test('e2eを足す。今ある内容は残し、2回目は上書きしない', { skip: !supported(process.versions.node) }, t => {
  const { root, git, run, write } = project(t, { 'a.js': '' });
  const add = ['e2e', '--agent', 'codex', '--start', 'npm run "dev"', '--url', 'http://localhost:3000'];
  assert.equal(run(...add).status, 2); // ノートがまだ無い
  run('init', '--start', 'x', '--url', 'http://localhost:3000');
  for (const agent of ['gemini', 'toString']) assert.equal(run('e2e', '--agent', agent, '--start', 'x', '--url', 'y').status, 2);
  assert.ok(!existsSync(join(root, '.verify/e2e.config.mjs')));
  assert.equal(run(...add).status, 0);
  const read = name => readFileSync(join(root, '.verify', name), 'utf8');
  assert.match(read('e2e.config.mjs'), /args: \['-c', "npm run \\"dev\\""\]/);
  assert.match(read('e2e.config.mjs'), /\.codex\(\)/);
  assert.equal(spawnSync('node', ['--check', join(root, '.verify/e2e.config.mjs')]).status, 0);
  const { dependencies, devDependencies } = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(dependencies), ['@playwright/test', 'e2e', '@e2e-dev/web']);
  assert.ok(devDependencies['@playwright/cli'] && devDependencies['@agentclientprotocol/codex-acp']);
  write('.verify/.e2e/cache/a.json', '{}'); write('.verify/.e2e/report.json', '{}'); write('.verify/node_modules/a.js', '');
  const seen = git('ls-files', '--others', '--exclude-standard', '.verify');
  assert.match(seen, /\.e2e\/cache\/a\.json/);
  assert.doesNotMatch(seen, /report\.json|node_modules/);
  assert.equal(run(...add).status, 2);
});

test('再生のとき、作った設定はAIの部品が無くても読め、AIを呼ばない', { skip: !supported(process.versions.node) }, async t => {
  const { root, run, write } = project(t, { 'a.js': '' });
  run('init', '--start', 'x', '--url', 'http://localhost:3000');
  run('e2e', '--agent', 'claude', '--start', 'x', '--url', 'http://localhost:3000');
  write('.verify/node_modules/@e2e-dev/web/package.json', '{"name":"@e2e-dev/web","type":"module","exports":"./index.js"}');
  write('.verify/node_modules/@e2e-dev/web/index.js', 'export const web = () => ({});');
  const show = "import('./e2e.config.mjs').then(async ({ default: { agents } }) => { const { executor } = agents.default; console.log(executor.name, (await executor.runStep()).status, await executor.answer().catch(() => 'throws')); })";
  const load = env => spawnSync('node', ['-e', show], { cwd: join(root, '.verify'), encoding: 'utf8', env: { ...process.env, VERIFY_REPLAY: '', ...env } });
  assert.equal(load({ VERIFY_REPLAY: '1' }).stdout.trim(), 'replay-only blocked throws');
  assert.match(load({}).stderr, /@e2e-dev\/acp/); // 記録のときは、AIの部品を読む
});

test('前のinitで作ったノートでは、Playwrightも再生に要る側へ移す', { skip: !supported(process.versions.node) }, t => {
  const { root, run, write } = project(t, { 'a.js': '' });
  write('.verify/package.json', '{"private":true,"devDependencies":{"@playwright/cli":"1","@playwright/test":"2"}}');
  write('.verify/.gitignore', 'node_modules/\n\n# メモ\nresults/');
  assert.equal(run('e2e', '--agent', 'claude', '--start', 'x', '--url', 'http://localhost:3000').status, 0);
  const { dependencies, devDependencies } = JSON.parse(readFileSync(join(root, '.verify/package.json'), 'utf8'));
  assert.equal(dependencies['@playwright/test'], '2');
  assert.deepEqual([devDependencies['@playwright/cli'], devDependencies['@playwright/test']], ['1', undefined]);
  assert.equal(readFileSync(join(root, '.verify/.gitignore'), 'utf8'), 'node_modules/\n\n# メモ\nresults/\n.e2e/*\n!.e2e/cache/\n');
});

test('e2eが動くNode.jsの版を見分ける', () => {
  for (const [version, want] of [['20.11.0', false], ['22.22.2', false], ['22.22.3', true], ['22.23.0', true], ['23.9.0', false],
    ['24.7.9', false], ['24.8.0', true], ['26.0.0', true]]) assert.equal(supported(version), want, version);
});
