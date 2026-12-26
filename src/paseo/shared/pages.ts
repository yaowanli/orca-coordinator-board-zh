type PageRequest = { limit: number; cursor?: string };
type Page<T> = { entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } };

// Cursor order must remain stable when a session starts or finishes between pages.
export async function readPages<T>(read: (page: PageRequest) => Promise<Page<T>>): Promise<T[]> {
  const entries: T[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await read(cursor ? { limit: 100, cursor } : { limit: 100 });
    entries.push(...page.entries);
    if (!page.pageInfo.hasMore) return entries;
    const next = page.pageInfo.nextCursor;
    if (!next || visited.has(next)) throw new Error("Paseo 未返回下一页列表。请刷新。");
    visited.add(next);
    cursor = next;
  }
}
