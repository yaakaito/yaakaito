import { afterEach, beforeEach, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let directory: string;
let noteDirectory: string;

beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'notes-from-issue-'));
    noteDirectory = path.join(directory, 'src/pages/note');
    mkdirSync(path.join(directory, 'scripts'));
    mkdirSync(noteDirectory, { recursive: true });
    copyFileSync(path.join(import.meta.dir, 'notes-from-issue.ts'), path.join(directory, 'scripts/notes-from-issue.ts'));
});

afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
});

function issue(number: number, title: string, labels = ['Note']) {
    return {
        number,
        title,
        body: `## 本文 ${number}\n\n[リンク](https://example.com/${number})`,
        created_at: '2025-05-24T12:00:00Z',
        labels: labels.map(name => ({ name }))
    };
}

interface Page {
    issues?: ReturnType<typeof issue>[];
    status?: number;
    error?: string;
}

async function runImporter(pages: Page[], credentials: { token?: string } = { token: 'test-token' }) {
    writeFileSync(path.join(directory, 'requests.jsonl'), '');
    writeFileSync(path.join(directory, 'fetch-fixture.ts'), `
        import { appendFileSync } from 'node:fs';
        const pages = ${JSON.stringify(pages)};
        globalThis.fetch = async (url, options) => {
            appendFileSync('requests.jsonl', JSON.stringify({ url, headers: options.headers }) + '\\n');
            const page = pages.shift();
            if (!page) throw new Error('Unexpected request');
            if (page.error) throw new Error(page.error);
            return Response.json(page.issues ?? [], { status: page.status ?? 200 });
        };
    `);
    const env = { ...process.env };
    if (credentials.token === undefined) {
        delete env.GH_TOKEN;
    } else {
        env.GH_TOKEN = credentials.token;
    }
    const child = Bun.spawn([
        '/bin/sh', '-ec',
        '"$1" --preload ./fetch-fixture.ts ./scripts/notes-from-issue.ts\n: > downstream-ran',
        'notes-from-issue-test', process.execPath
    ], { cwd: directory, env, stdout: 'pipe', stderr: 'pipe' });
    const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ]);
    const requests = readFileSync(path.join(directory, 'requests.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map(line => JSON.parse(line) as {
            url: string;
            headers: Record<string, string>;
        });
    return { exitCode, stdout, stderr, requests, downstreamRan: existsSync(path.join(directory, 'downstream-ran')) };
}

function expectFailure(result: Awaited<ReturnType<typeof runImporter>>, diagnostic: string) {
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('Error fetching issues:');
    expect(result.stderr).toContain(diagnostic);
    expect(result.stdout).not.toContain('All issues have been saved as Markdown files.');
    expect(result.downstreamRan).toBe(false);
}

test.each([
    ['未設定', undefined],
    ['空文字', '']
])('GH_TOKEN が%sなら通信せず異常終了する', async (_name, token) => {
    const result = await runImporter([], { token });

    expectFailure(result, 'GH_TOKEN');
    expect(result.requests).toEqual([]);
    expect(readdirSync(noteDirectory)).toEqual([]);
});

test.each([401, 500])('API が %i を返したら異常終了して後続コマンドを止める', async status => {
    const result = await runImporter([{ status }]);

    expectFailure(result, `GitHub API responded with status: ${status}`);
    expect(result.requests).toHaveLength(1);
    expect(readdirSync(noteDirectory)).toEqual([]);
});

test('通信例外で異常終了して後続コマンドを止める', async () => {
    const result = await runImporter([{ error: 'Connection failed' }]);

    expectFailure(result, 'Connection failed');
    expect(result.requests).toHaveLength(1);
    expect(readdirSync(noteDirectory)).toEqual([]);
});

test('2ページ目の取得失敗で異常終了して後続コマンドを止める', async () => {
    const result = await runImporter([{ issues: [issue(1, 'ノート')] }, { status: 500 }]);

    expectFailure(result, 'GitHub API responded with status: 500');
    expect(result.requests.map(request => new URL(request.url).searchParams.get('page'))).toEqual(['1', '2']);
    expect(readdirSync(noteDirectory)).toEqual([]);
});

test('ファイルの書き込み失敗で異常終了して後続コマンドを止める', async () => {
    mkdirSync(path.join(noteDirectory, '2.md'));

    const result = await runImporter([{ issues: [issue(1, '最初のノート'), issue(2, '書き込めないノート')] }, { issues: [] }]);

    expectFailure(result, 'EISDIR');
    expect(result.stderr).toContain(path.join(noteDirectory, '2.md'));
    expect(existsSync(path.join(noteDirectory, '1.md'))).toBe(true);
    expect(result.requests).toHaveLength(2);
});

test('複数ページから Note を抽出し Workspace を除外して従来の Markdown を保存する', async () => {
    const result = await runImporter([
        { issues: [issue(1, '🚀  絵文字のノート'), issue(2, '除外するノート', ['Note', 'Workspace']), issue(3, '別の Issue', [])] },
        { issues: [issue(4, '通常のノート', ['TypeScript', 'Note']), issue(5, '✈️ 飛行機のノート')] },
        { issues: [] }
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.downstreamRan).toBe(true);
    expect(result.stdout).toContain('All issues have been saved as Markdown files.');
    expect(readdirSync(noteDirectory).sort()).toEqual(['1.md', '4.md', '5.md']);
    for (const [index, request] of result.requests.entries()) {
        const url = new URL(request.url);
        expect(url.origin + url.pathname).toBe('https://api.github.com/repos/yaakaito/yaakaito/issues');
        expect(Object.fromEntries(url.searchParams)).toEqual({ creator: 'yaakaito', state: 'closed', per_page: '100', page: String(index + 1) });
        expect(request.headers).toEqual({ Authorization: 'token test-token', 'User-Agent': 'request' });
    }
    expect(result.requests).toHaveLength(3);
    for (const [number, title, emoji] of [[1, '絵文字のノート', '🚀'], [4, '通常のノート', '🖊'], [5, '飛行機のノート', '✈️']] as const) {
        expect(readFileSync(path.join(noteDirectory, `${number}.md`), 'utf8')).toBe(`---
layout: ../../layouts/blog-post.astro
title: "${title}"
emoji: ${emoji}
date: 2025-05-24T12:00:00Z
tags:
    - note
---

## 本文 ${number}

[リンク](https://example.com/${number})`);
    }
});
