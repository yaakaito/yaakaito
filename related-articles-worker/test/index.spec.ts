import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import worker from '../src';
import type { Env } from '../src';

const testGlobal = globalThis as typeof globalThis & { caches: unknown };
testGlobal.caches = {
  default: {
    match: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(false)
  }
};

const mockArticleData = {
  id: 'test-article-1',
  url: 'https://example.com/test-article-1',
  title: 'テスト記事1',
  emoji: '🚀',
  content: 'これはテスト記事の内容です。',
  similarity: 0.95
};

const mockEyecatchData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const mockEnv: Env = {
  VECTORIZE: {
    upsert: vi.fn(),
    getByIds: vi.fn().mockResolvedValue([{
      id: 'test-article-1',
      values: [0.1, 0.2, 0.3],
      metadata: null
    }]),
    query: vi.fn().mockResolvedValue({
      matches: [{
        id: 'test-article-2',
        score: 1,
        values: null,
        metadata: {
          url: 'https://example.com/test-article-2',
          title: 'テスト記事2',
          emoji: '🔥',
          content: 'これは関連記事のテスト内容です。'
        }
      }, {
        id: 'test-article-1',
        score: 1,
        values: null,
        metadata: {
          url: 'https://example.com/test-article-1',
          title: 'テスト記事1',
          emoji: '🚀',
          content: 'これはテスト記事の内容です。'
        }
      }, {
        id: 'test-article-3',
        score: 0.85,
        values: null,
        metadata: {
          url: 'https://example.com/test-article-3',
          title: 'テスト記事3',
          emoji: '🌱',
          content: 'これは3件目の記事の内容です。'
        }
      }, {
        id: 'test-article-4',
        score: 0.75,
        values: null,
        metadata: {
          url: 'https://example.com/test-article-4',
          title: 'テスト記事4',
          emoji: '📚',
          content: 'これは4件目の記事の内容です。'
        }
      }]
    })
  } as any,
  AI: {} as any,
  API_KEY: 'test-api-key',
  OPENAI_API_KEY: 'test-openai-api-key',
  EYECATCH_STORE: {
    put: vi.fn(),
    get: vi.fn().mockImplementation(async (key: string) => {
      if (key === 'eyecatch:test-article-1') {
        return mockEyecatchData;
      }
      return null;
    }),
    list: vi.fn().mockResolvedValue({ keys: [] })
  } as any,
  ASSETS: {
    fetch: vi.fn().mockImplementation(() => {
      return Promise.resolve(new Response('Static asset content'));
    })
  }
};

const createMockExecutionContext = () => {
  const waitUntilPromises: Promise<any>[] = [];
  return {
    waitUntil: (promise: Promise<any>) => {
      waitUntilPromises.push(promise);
    },
    passThroughOnException: vi.fn(),
    exports: {},
    props: {},
    abort: vi.fn(),
    waitForAllPromises: async () => {
      await Promise.all(waitUntilPromises);
    }
  } as any;
};

describe('関連記事ワーカーのテスト', () => {
  it('/registerはAPIキーが不正な場合、401を返し記事を保存しない', async () => {
    const miniflare = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response(null, { status: 404 }); } };',
      kvNamespaces: ['EYECATCH_STORE']
    });
    const previousCaches = testGlobal.caches;

    try {
      const indexedArticles = new Map<string, VectorizeVector['metadata']>();
      const env: Env = {
        ...mockEnv,
        EYECATCH_STORE: await miniflare.getKVNamespace('EYECATCH_STORE') as unknown as Env['EYECATCH_STORE'],
        AI: { run: vi.fn().mockResolvedValue({ data: [[0.1, 0.2, 0.3]] }) } as any,
        VECTORIZE: {
          upsert: async (vectors: VectorizeVector[]) => {
            for (const vector of vectors) {
              indexedArticles.set(vector.id, structuredClone(vector.metadata));
            }
            return { mutationId: 'test-mutation' };
          }
        } as any
      };
      testGlobal.caches = await miniflare.getCaches();

      const response = await worker.fetch(new Request('http://example.com/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': 'invalid' },
        body: JSON.stringify(mockArticleData)
      }), env, createMockExecutionContext());
      expect(response.status).toBe(401);

      const pending = await worker.fetch(new Request('http://example.com/pending_eyecatches', {
        headers: { Cookie: `apiKey=${env.API_KEY}` }
      }), env, createMockExecutionContext());
      expect(pending.status).toBe(200);
      expect(await pending.json()).toEqual({ articles: [] });
      expect(indexedArticles).toEqual(new Map());
    } finally {
      testGlobal.caches = previousCaches;
      await miniflare.dispose();
    }
  });

  it('画像作成済みの記事を再登録すると画像を維持し、検索用の記事情報を更新する', async () => {
    const miniflare = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response(null, { status: 404 }); } };',
      kvNamespaces: ['EYECATCH_STORE']
    });
    const previousCaches = testGlobal.caches;

    try {
      const indexedArticles = new Map<string, VectorizeVector>();
      const env: Env = {
        ...mockEnv,
        EYECATCH_STORE: await miniflare.getKVNamespace('EYECATCH_STORE') as unknown as Env['EYECATCH_STORE'],
        AI: {
          run: async (_model: string, { text }: { text: string }) => {
            if (text === '更新前の本文です。') return { data: [[0.1, 0.2, 0.3]] };
            if (text === '更新後の本文です。') return { data: [[0.7, 0.8, 0.9]] };
            throw new Error('Unexpected article content');
          }
        } as any,
        VECTORIZE: {
          upsert: async (vectors: VectorizeVector[]) => {
            for (const vector of vectors) {
              indexedArticles.set(vector.id, structuredClone(vector));
            }
            return { mutationId: 'test-mutation' };
          }
        } as any
      };
      testGlobal.caches = await miniflare.getCaches();
      const article = {
        id: 'reregistered-article',
        url: 'https://example.com/reregistered-article',
        title: '更新前の記事',
        emoji: '🚀',
        content: '更新前の本文です。'
      };
      const register = (data: typeof article) => worker.fetch(new Request('http://example.com/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': env.API_KEY },
        body: JSON.stringify(data)
      }), env, createMockExecutionContext());
      const pendingEyecatches = () => worker.fetch(new Request('http://example.com/pending_eyecatches', {
        headers: { Cookie: `apiKey=${env.API_KEY}` }
      }), env, createMockExecutionContext());

      const registered = await register(article);
      expect(registered.status).toBe(200);
      expect(await registered.json()).toEqual({ success: true });
      expect(indexedArticles.get(article.id)?.values).toEqual([0.1, 0.2, 0.3]);
      const pending = await pendingEyecatches();
      expect(pending.status).toBe(200);
      expect(await pending.json()).toEqual({
        articles: [{ id: article.id, content: `${article.content}...` }]
      });

      const uploaded = await worker.fetch(new Request('http://example.com/upload_eyecatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `apiKey=${env.API_KEY}`,
          'X-API-Key': env.API_KEY
        },
        body: JSON.stringify({ id: article.id, imageData: mockEyecatchData })
      }), env, createMockExecutionContext());
      expect(uploaded.status).toBe(200);
      expect(await uploaded.json()).toEqual({ success: true });
      const completed = await pendingEyecatches();
      expect(completed.status).toBe(200);
      expect(await completed.json()).toEqual({ articles: [] });

      const updatedArticle = { ...article, title: '更新後の記事', content: '更新後の本文です。' };
      const reregistered = await register(updatedArticle);
      expect(reregistered.status).toBe(200);
      expect(await reregistered.json()).toEqual({ success: true });
      const stillCompleted = await pendingEyecatches();
      expect(stillCompleted.status).toBe(200);
      expect(await stillCompleted.json()).toEqual({ articles: [] });
      const image = await worker.fetch(new Request(`http://example.com/eyecatch?id=${article.id}`), env, createMockExecutionContext());
      expect(image.status).toBe(200);
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(mockEyecatchData, 'base64')));
      expect(indexedArticles.get(article.id)?.values).toEqual([0.7, 0.8, 0.9]);
      expect(indexedArticles.get(article.id)?.metadata).toEqual({
        url: updatedArticle.url,
        title: updatedArticle.title,
        emoji: updatedArticle.emoji,
        content: updatedArticle.content
      });
    } finally {
      testGlobal.caches = previousCaches;
      await miniflare.dispose();
    }
  });

  describe('アイキャッチのアップロード', () => {
    const article = { ...mockArticleData, hasEyecatch: false };
    const articleKey = `article:${article.id}`;
    const imageKey = `eyecatch:${article.id}`;
    const uploadBody = JSON.stringify({ id: article.id, imageData: mockEyecatchData });
    let store: Map<string, string>;
    let env: Env;

    beforeEach(() => {
      store = new Map([[articleKey, JSON.stringify(article)]]);
      env = {
        ...mockEnv,
        EYECATCH_STORE: {
          ...mockEnv.EYECATCH_STORE,
          get: vi.fn().mockImplementation(async (key: string) => store.get(key) ?? null),
          put: vi.fn().mockImplementation(async (key: string, value: string) => {
            store.set(key, value);
          }),
          list: vi.fn().mockImplementation(async ({ prefix }: { prefix: string }) => ({
            keys: [...store.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })),
            list_complete: true
          }))
        }
      };
    });

    const upload = (body = uploadBody, headers = {}) => worker.fetch(new Request('http://example.com/upload_eyecatch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `apiKey=${mockEnv.API_KEY}`,
        'X-API-Key': mockEnv.API_KEY,
        ...headers
      },
      body
    }), env, createMockExecutionContext());

    const pendingEyecatches = () => worker.fetch(new Request('http://example.com/pending_eyecatches', {
      headers: { Cookie: `apiKey=${env.API_KEY}` }
    }), env, createMockExecutionContext());

    const eyecatch = () => worker.fetch(new Request(`http://example.com/eyecatch?id=${article.id}`), env, createMockExecutionContext());

    it('画像の保存に失敗した記事は未作成一覧に残り、画像取得は404になる', async () => {
      vi.mocked(env.EYECATCH_STORE.put).mockImplementation(async (key, value) => {
        if (key === imageKey) throw new Error('画像保存失敗');
        store.set(key, String(value));
      });

      const response = await upload();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: 'Failed to upload eyecatch' });

      const pending = await pendingEyecatches();
      expect(pending.status).toBe(200);
      expect(await pending.json()).toEqual({
        articles: [{ id: article.id, content: `${article.content}...` }]
      });
      expect((await eyecatch()).status).toBe(404);
      expect(JSON.parse(store.get(articleKey)!)).toEqual(article);
    });

    it('フラグ更新に失敗しても同じリクエストを再送すると登録が完了する', async () => {
      let failFlagUpdate = true;
      vi.mocked(env.EYECATCH_STORE.put).mockImplementation(async (key, value) => {
        if (key === articleKey && failFlagUpdate) {
          failFlagUpdate = false;
          throw new Error('フラグ更新失敗');
        }
        store.set(key, String(value));
      });

      const failed = await upload();
      expect(failed.status).toBe(500);
      expect(await failed.json()).toMatchObject({ error: 'Failed to upload eyecatch' });
      const savedImage = await eyecatch();
      expect(savedImage.status).toBe(200);
      expect(new Uint8Array(await savedImage.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(mockEyecatchData, 'base64')));
      const pending = await pendingEyecatches();
      expect(await pending.json()).toEqual({
        articles: [{ id: article.id, content: `${article.content}...` }]
      });
      expect(JSON.parse(store.get(articleKey)!)).toEqual(article);

      const retried = await upload();
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({ success: true });
      const image = await eyecatch();
      expect(image.status).toBe(200);
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(mockEyecatchData, 'base64')));
      const completed = await pendingEyecatches();
      expect(completed.status).toBe(200);
      expect(await completed.json()).toEqual({ articles: [] });
      expect(JSON.parse(store.get(articleKey)!)).toEqual({ ...article, hasEyecatch: true });
    });

    it('同じ画像を2回アップロードしても画像のバイト列と記事の既存フィールドを維持する', async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await upload();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ success: true });
        const image = await eyecatch();
        expect(image.status).toBe(200);
        expect(image.headers.get('Content-Type')).toBe('image/png');
        expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(mockEyecatchData, 'base64')));
        expect(store.get(imageKey)).toBe(mockEyecatchData);
        expect(JSON.parse(store.get(articleKey)!)).toEqual({ ...article, hasEyecatch: true });
        const pending = await pendingEyecatches();
        expect(pending.status).toBe(200);
        expect(await pending.json()).toEqual({ articles: [] });
      }
    });

    it('Cookie認証がない場合は保存せずリダイレクトする', async () => {
      const response = await upload(uploadBody, { Cookie: '' });
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('http://example.com/');
      expect(store).toEqual(new Map([[articleKey, JSON.stringify(article)]]));
    });

    it('APIキーが不正な場合は保存せず401を返す', async () => {
      const response = await upload(uploadBody, { 'X-API-Key': 'invalid' });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Invalid API key' });
      expect(store).toEqual(new Map([[articleKey, JSON.stringify(article)]]));
    });

    it.each([
      null,
      [],
      42,
      true,
      'invalid',
      {},
      { imageData: mockEyecatchData },
      { id: article.id },
      { id: '', imageData: mockEyecatchData },
      { id: article.id, imageData: '' },
      { id: 1, imageData: mockEyecatchData },
      { id: article.id, imageData: {} },
      { id: article.id, imageData: '!!!' }
    ])('入力が不正な場合はKVにアクセスせず400を返し、記事と画像を保持する: %j', async body => {
      for (const hasEyecatch of [false, true]) {
        if (hasEyecatch) expect((await upload()).status).toBe(200);
        const saved = new Map(store);
        vi.mocked(env.EYECATCH_STORE.get).mockClear();
        vi.mocked(env.EYECATCH_STORE.put).mockClear();
        vi.mocked(env.EYECATCH_STORE.list).mockClear();

        const response = await upload(JSON.stringify(body));
        expect(response.status).toBe(400);
        expect(response.headers.get('Content-Type')).toBe('application/json');
        expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
        expect(env.EYECATCH_STORE.get).not.toHaveBeenCalled();
        expect(env.EYECATCH_STORE.put).not.toHaveBeenCalled();
        expect(env.EYECATCH_STORE.list).not.toHaveBeenCalled();
        expect(store).toEqual(saved);

        const pending = await pendingEyecatches();
        expect(pending.status).toBe(200);
        expect(await pending.json()).toEqual({
          articles: hasEyecatch ? [] : [{ id: article.id, content: `${article.content}...` }]
        });
        const image = await eyecatch();
        expect(image.status).toBe(hasEyecatch ? 200 : 404);
        if (hasEyecatch) {
          expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(mockEyecatchData, 'base64')));
        }
      }
    });

    it('リクエストのJSONが不正な場合はKVにアクセスせず400を返す', async () => {
      const response = await upload('{');
      expect(response.status).toBe(400);
      expect(env.EYECATCH_STORE.get).not.toHaveBeenCalled();
      expect(env.EYECATCH_STORE.put).not.toHaveBeenCalled();
      expect(env.EYECATCH_STORE.list).not.toHaveBeenCalled();
      expect(store).toEqual(new Map([[articleKey, JSON.stringify(article)]]));
    });

    it.each([
      mockEyecatchData.replace(/=+$/, ''),
      ` \t${mockEyecatchData.slice(0, 20)}\r\n${mockEyecatchData.slice(20)} `,
      ' \t\r\n'
    ])('取得側で復号できるBase64は元の文字列を保存し、同じバイト列を返す: %j', async imageData => {
      const response = await upload(JSON.stringify({ id: article.id, imageData }));
      expect(response.status).toBe(200);
      expect(store.get(imageKey)).toBe(imageData);
      const image = await eyecatch();
      expect(image.status).toBe(200);
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(Buffer.from(imageData, 'base64')));
      expect(JSON.parse(store.get(articleKey)!)).toEqual({ ...article, hasEyecatch: true });
      expect(await (await pendingEyecatches()).json()).toEqual({ articles: [] });
    });

    it('記事の取得に失敗した場合は画像とフラグを保存せず500を返す', async () => {
      vi.mocked(env.EYECATCH_STORE.get).mockRejectedValueOnce(new Error('記事取得失敗'));
      const response = await upload();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: 'Failed to upload eyecatch' });
      expect(env.EYECATCH_STORE.put).not.toHaveBeenCalled();
      expect(store).toEqual(new Map([[articleKey, JSON.stringify(article)]]));
    });

    it('記事が存在しない場合は画像を保存せず404を返す', async () => {
      store.clear();
      const response = await upload();
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Article not found' });
      expect(store.size).toBe(0);
      expect((await eyecatch()).status).toBe(404);
    });

    it('記事のJSONが不正な場合は画像を保存せず500を返す', async () => {
      store.set(articleKey, '{');
      const response = await upload();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: 'Failed to upload eyecatch' });
      expect(store).toEqual(new Map([[articleKey, '{']]));
      expect((await eyecatch()).status).toBe(404);
    });
  });

  describe('認証なしでアクセスできるエンドポイント', () => {
    it('/validate_api_key はCookieなしでも正しいAPIキーに200を返す', async () => {
      const request = new Request('http://example.com/validate_api_key', {
        method: 'POST',
        headers: { 'X-API-Key': mockEnv.API_KEY }
      });
      const response = await worker.fetch(request, mockEnv, createMockExecutionContext());

      expect(response.status).toBe(200);
    });

    it('/validate_api_key はCookieなしの不正なAPIキーに401を返す', async () => {
      const request = new Request('http://example.com/validate_api_key', {
        method: 'POST',
        headers: { 'X-API-Key': 'invalid' }
      });
      const response = await worker.fetch(request, mockEnv, createMockExecutionContext());

      expect(response.status).toBe(401);
    });

    it('/related_articles の応答は認証なしでブログから読み取れる', async () => {
      const request = new Request('http://example.com/related_articles?id=test-article-1', {
        headers: { Origin: 'https://yaakai.to' }
      });
      const ctx = createMockExecutionContext();
      const response = await worker.fetch(request, mockEnv, ctx);
      await ctx.waitForAllPromises();

      expect(response.status).toBe(200);
      expect(['https://yaakai.to', '*']).toContain(response.headers.get('Access-Control-Allow-Origin'));

      const responseData = await response.json() as { articles: any[] };

      expect(responseData.articles.map(({ id, url, title, emoji }) => ({ id, url, title, emoji }))).toEqual([
        {
          id: 'test-article-2',
          url: 'https://example.com/test-article-2',
          title: 'テスト記事2',
          emoji: '🔥'
        },
        {
          id: 'test-article-3',
          url: 'https://example.com/test-article-3',
          title: 'テスト記事3',
          emoji: '🌱'
        },
        {
          id: 'test-article-4',
          url: 'https://example.com/test-article-4',
          title: 'テスト記事4',
          emoji: '📚'
        }
      ]);
    });
  });

  describe('認証が必要なエンドポイント', () => {
    it('/register.html エンドポイントは認証なしではアクセスできない', async () => {
      const request = new Request('http://example.com/register.html');
      const ctx = createMockExecutionContext();
      const response = await worker.fetch(request, mockEnv, ctx);
      await ctx.waitForAllPromises();

      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('http://example.com/');
    });
  });
});
