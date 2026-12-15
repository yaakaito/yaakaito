import * as fs from 'fs';
import * as path from 'path';
import { Article } from '../src/articles/types';

const BLOG_DIR = '../web/src/pages/blog';
const NOTE_DIR = '../web/src/pages/note';
const OUTPUT_FILE = path.resolve('./src/articles/__generated-articles.ts');

function findMarkdownFiles(dir: string): string[] {
  let results: string[] = [];
  const items = fs.readdirSync(dir);

  for (const item of items) {
    const itemPath = path.join(dir, item);
    const stat = fs.statSync(itemPath);

    if (stat.isDirectory()) {
      results = results.concat(findMarkdownFiles(itemPath));
    } else if (item.endsWith('.md')) {
      results.push(itemPath);
    }
  }

  return results;
}

function parseFrontMatter(content: string): { frontMatter: Record<string, any>; content: string } {
  // フロントマターのパターン（---で囲まれた部分）
  const frontMatterPattern = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;
  const match = content.match(frontMatterPattern);

  if (!match) {
    return {
      frontMatter: {},
      content: content.trim()
    };
  }

  const [, frontMatterStr, contentStr] = match;
  const frontMatter: Record<string, any> = {};

  const lines = frontMatterStr.split(/\r?\n/);
  for (const line of lines) {
    // key: value の形式を解析
    const keyValueMatch = line.match(/^([^:]+):\s*(.+)\s*$/);
    if (keyValueMatch) {
      const [, key, value] = keyValueMatch;

      // 配列の処理（[tag1, tag2]のような形式）
      if (value.trim().startsWith('[') && value.trim().endsWith(']')) {
        const arrayItems = value.substring(1, value.length - 1)
          .split(',')
          .map(item => item.trim().replace(/['"]/g, ''));
        frontMatter[key.trim()] = arrayItems;
      } else {
        frontMatter[key.trim()] = value.trim().replace(/^['"](.*)['"]$/, '$1');
      }
    }
  }

  return {
    frontMatter,
    content: contentStr.trim()
  };
}

function parseMarkdownFile(filePath: string): Article {
  const fileContent = fs.readFileSync(filePath, 'utf-8');

  const { frontMatter: data, content } = parseFrontMatter(fileContent);

  const id = path.basename(filePath, '.md');

  // パスを相対パスに変換
  const relativePath = filePath.includes('blog')
    ? path.relative(BLOG_DIR, filePath)
    : path.relative(NOTE_DIR, filePath);

  // 日付情報を取得
  const dateStr = data.date ? data.date.toString() : new Date().toISOString();
  const publishedDate = new Date(dateStr);

  const tags = Array.isArray(data.tags) ? data.tags : data.tags ? [data.tags] : [];

  // パスをURLに変換
  const articlePath = filePath.includes('blog')
    ? `/blog/${id}`
    : `/note/${id}`;

  return {
    id,
    title: data.title || '',
    content: content,
    createdAt: publishedDate.toISOString(),
    updatedAt: publishedDate.toISOString(),
    publishedAt: publishedDate.toISOString(),
    tags: tags,
    path: articlePath
  };
}

function generateArticles() {
  try {
    console.log('ブログとノートの記事を収集しています...');

    // ブログとノートのマークダウンファイルのパスを取得
    const blogPaths = findMarkdownFiles(BLOG_DIR);
    const notePaths = findMarkdownFiles(NOTE_DIR);
    const allPaths = [...blogPaths, ...notePaths];

    console.log(`${allPaths.length}個のマークダウンファイルが見つかりました`);

    const articles = allPaths.map(filePath => {
      try {
        return parseMarkdownFile(filePath);
      } catch (err) {
        console.error(`${filePath} の解析中にエラーが発生しました:`, err);
        return null;
      }
    }).filter((article): article is Article => article !== null);

    console.log(`${articles.length}個の記事データを生成しました`);

    // TypeScriptファイルを生成
    const tsContent = `// filepath: ${OUTPUT_FILE}
// このファイルは自動生成されています。手動で変更しないでください。
// 生成日時: ${new Date().toISOString()}
import { Article } from './types';

/**
 * 全記事データ
 */
export const articles: Article[] = ${JSON.stringify(articles, null, 2)};`;

    const outputDir = path.dirname(OUTPUT_FILE);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    fs.writeFileSync(OUTPUT_FILE, tsContent, 'utf-8');

    console.log(`記事データが正常に生成され、${OUTPUT_FILE} に保存されました`);
  } catch (error) {
    console.error('記事データの生成中にエラーが発生しました:', error);
    throw error; // process.exit(1) の代わりにエラーをスローする
  }
}

generateArticles();
