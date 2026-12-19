import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let directory: string;
let webDirectory: string;

beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'generate-readme-'));
    webDirectory = path.join(directory, 'web');
    mkdirSync(path.join(webDirectory, 'src/pages/blog'), { recursive: true });
    mkdirSync(path.join(webDirectory, 'src/pages/note'), { recursive: true });
    writeFileSync(path.join(webDirectory, 'humans.md'), 'プロフィール');
});

afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
});

async function runGenerator() {
    const child = Bun.spawn([
        '/bin/sh', '-ec',
        '"$1" "$2"\n: > downstream-ran',
        'generate-readme-test', process.execPath, path.join(import.meta.dir, 'generate-readme.js')
    ], {
        cwd: webDirectory,
        env: { ...process.env, TZ: 'UTC', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
        stdout: 'pipe',
        stderr: 'pipe'
    });
    const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ]);
    return { exitCode, stdout, stderr, downstreamRan: existsSync(path.join(webDirectory, 'downstream-ran')) };
}

function expectFailure(result: Awaited<ReturnType<typeof runGenerator>>, diagnostic: string) {
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(diagnostic);
    expect(result.downstreamRan).toBe(false);
}

test('humans.md がなければ異常終了して後続コマンドを止める', async () => {
    rmSync(path.join(webDirectory, 'humans.md'));

    const result = await runGenerator();

    expectFailure(result, 'ENOENT');
    expect(result.stderr).toContain('humans.md');
    expect(existsSync(path.join(directory, 'README.md'))).toBe(false);
});

test('frontmatter の構文エラーで異常終了して後続コマンドを止める', async () => {
    writeFileSync(path.join(webDirectory, 'src/pages/blog/invalid.md'), '---\ntitle: [\n---\n');

    const result = await runGenerator();

    expectFailure(result, 'YAMLException');
    expect(existsSync(path.join(directory, 'README.md'))).toBe(false);
});

test('README.md がディレクトリなら異常終了して後続コマンドを止める', async () => {
    mkdirSync(path.join(directory, 'README.md'));

    const result = await runGenerator();

    expectFailure(result, 'EISDIR');
    expect(result.stderr).toContain('README.md');
});

test('正常な入力から従来の README を生成して後続コマンドを実行する', async () => {
    writeFileSync(path.join(webDirectory, 'src/pages/blog/post.md'), '---\ntitle: ブログ記事\nemoji: 📝\ndate: 2025-01-02T12:00:00Z\n---\n本文');
    writeFileSync(path.join(webDirectory, 'src/pages/note/note.md'), '---\ntitle: ノート\nemoji: 🖊\ndate: 2025-01-03T12:00:00Z\n---\n本文');

    const result = await runGenerator();

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.downstreamRan).toBe(true);
    expect(readFileSync(path.join(directory, 'README.md'), 'utf8')).toBe(`### Hi there 👋

プロフィール

## Latest Blog Posts

- 📝 [ブログ記事](https://yaakai.to/blog/post) - 1/2/2025

## Latest Notes

- 🖊 [ノート](https://yaakai.to/note/note) - 1/3/2025

<!--
**yaakaito/yaakaito** is a ✨ _special_ ✨ repository because its \`README.md\` (this file) appears on your GitHub profile.
-->
`);
});
