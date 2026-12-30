import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Article } from '../src/articles/types';

let directory: string;
let mcpDirectory: string;
let outputFile: string;

beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'generate-articles-'));
    mcpDirectory = path.join(directory, 'mcp-server');
    outputFile = path.join(mcpDirectory, 'src/articles/__generated-articles.ts');
    mkdirSync(mcpDirectory);
    mkdirSync(path.join(directory, 'web/src/pages/blog'), { recursive: true });
    mkdirSync(path.join(directory, 'web/src/pages/note'), { recursive: true });
    writeArticle('blog/post.md', '---\ntitle: "ブログ記事"\ndate: 2025-01-02T12:00:00Z\ntags: ["TypeScript", \'Bun\']\n---\n\nブログ本文\n');
    writeArticle('note/note.md', '---\ntitle: ノート\ndate: 2025-01-03T12:00:00+09:00\ntags: メモ\n---\nノート本文');
});

afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
});

function writeArticle(relativePath: string, content: string) {
    const filePath = path.join(directory, 'web/src/pages', relativePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
}

async function runGenerator() {
    const child = Bun.spawn([
        '/bin/sh', '-ec',
        '"$1" "$2"\n: > downstream-ran',
        'generate-articles-test', process.execPath, path.join(import.meta.dir, 'generate-articles.ts')
    ], {
        cwd: mcpDirectory,
        stdout: 'pipe',
        stderr: 'pipe'
    });
    const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ]);
    return { exitCode, stdout, stderr, downstreamRan: existsSync(path.join(mcpDirectory, 'downstream-ran')) };
}

function expectParseFailure(result: Awaited<ReturnType<typeof runGenerator>>, section: string) {
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`../web/src/pages/${section}/invalid.md`);
    expect(result.downstreamRan).toBe(false);
}

test.each(['blog', 'note'])('%s の不正日付で異常終了し、生成ファイルを作らず後続コマンドを止める', async section => {
    writeArticle(`${section}/invalid.md`, '---\ntitle: 不正な記事\ndate: invalid-date\n---\n本文');

    const result = await runGenerator();

    expectParseFailure(result, section);
    expect(existsSync(outputFile)).toBe(false);
});

test.each(['blog', 'note'])('%s の不正日付で異常終了し、既存の生成ファイルをバイト単位で維持する', async section => {
    writeArticle(`${section}/invalid.md`, '---\ntitle: 不正な記事\ndate: invalid-date\n---\n本文');
    mkdirSync(path.dirname(outputFile), { recursive: true });
    const existingOutput = Buffer.from('// 既存の記事データ\r\nexport const articles = [];\r\n');
    writeFileSync(outputFile, existingOutput);

    const result = await runGenerator();

    expectParseFailure(result, section);
    expect(readFileSync(outputFile)).toEqual(existingOutput);
});

test('正常なブログとノートを再帰探索し、全件の順序・識別子・全フィールドを維持して生成する', async () => {
    writeArticle('blog/z-nested/child.md', '---\r\ntitle: 入れ子のブログ\r\ndate: 2025-01-04\r\n---\r\n  入れ子の本文  \r\n');
    writeArticle('note/z-nested/child.md', '---\ntitle: 入れ子のノート\ndate: 2025-01-01\n---\n入れ子のメモ');
    writeArticle('blog/ignored.txt', 'マークダウンではないファイル');

    const result = await runGenerator();

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.downstreamRan).toBe(true);
    const { articles }: { articles: Article[] } = await import(outputFile);
    expect(articles).toEqual([
        {
            id: 'post', title: 'ブログ記事', content: 'ブログ本文',
            createdAt: '2025-01-02T12:00:00.000Z', updatedAt: '2025-01-02T12:00:00.000Z',
            publishedAt: '2025-01-02T12:00:00.000Z', tags: ['TypeScript', 'Bun'], path: '/blog/post'
        },
        {
            id: 'child', title: '入れ子のブログ', content: '入れ子の本文',
            createdAt: '2025-01-04T00:00:00.000Z', updatedAt: '2025-01-04T00:00:00.000Z',
            publishedAt: '2025-01-04T00:00:00.000Z', tags: [], path: '/blog/child'
        },
        {
            id: 'note', title: 'ノート', content: 'ノート本文',
            createdAt: '2025-01-03T03:00:00.000Z', updatedAt: '2025-01-03T03:00:00.000Z',
            publishedAt: '2025-01-03T03:00:00.000Z', tags: ['メモ'], path: '/note/note'
        },
        {
            id: 'child', title: '入れ子のノート', content: '入れ子のメモ',
            createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z',
            publishedAt: '2025-01-01T00:00:00.000Z', tags: [], path: '/note/child'
        }
    ]);
});

test.each([
    ['frontmatter なし', '  本文だけの記事  \n', '', '本文だけの記事'],
    ['date なし', '---\ntitle: 日付なし\n---\n本文', '日付なし', '本文'],
    ['date が空文字列', '---\ndate: ""\n---\n本文', '', '本文']
])('日付を省略した既存の入力を引き続き許容する（%s）', async (_name, content, title, body) => {
    writeArticle('note/undated.md', content);
    const startedAt = Date.now();

    const result = await runGenerator();

    const finishedAt = Date.now();
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.downstreamRan).toBe(true);
    const { articles }: { articles: Article[] } = await import(outputFile);
    expect(articles).toHaveLength(3);
    const article = articles[2];
    expect(article).toEqual({
        id: 'undated', title, content: body,
        createdAt: expect.any(String), updatedAt: expect.any(String), publishedAt: expect.any(String),
        tags: [], path: '/note/undated'
    });
    const publishedAt = new Date(article.publishedAt as string);
    expect(article.createdAt).toBe(publishedAt.toISOString());
    expect(article.updatedAt).toBe(publishedAt.toISOString());
    expect(article.publishedAt).toBe(publishedAt.toISOString());
    expect(publishedAt.getTime()).toBeGreaterThanOrEqual(startedAt);
    expect(publishedAt.getTime()).toBeLessThanOrEqual(finishedAt);
});
