export interface Article {
  id: string;
  title: string;
  content: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  publishedAt?: string;
  tags: string[];
  path: string;
}
