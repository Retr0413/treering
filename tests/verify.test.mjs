import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { changed, glob, load, loosened, parse, pick, tally } from '../skills/verify/scripts/verify.mjs';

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
