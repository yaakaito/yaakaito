import { articles } from "./__generated-articles";
import { Article } from "./types";

export function getArticleById(id: string): Article | undefined {
  return articles.find(article => article.id === id);
}

export function getAllArticles(): Article[] {
  return articles;
}

export function getArticlesByTag(tag: string): Article[] {
  return articles.filter(article => article.tags.includes(tag));
}

export function getAllTags(): string[] {
  const tagsSet = new Set<string>();
  articles.forEach(article => {
    article.tags.forEach(tag => tagsSet.add(tag));
  });
  return Array.from(tagsSet);
}
