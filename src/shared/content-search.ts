export type ContentSearchKind = 'project' | 'collection' | 'screenshot' | 'drawing' | 'text';
export type ContentSearchMatchSource = 'name' | 'description' | 'context' | 'markdown' | 'title';
export type ContentSearchScope = 'active' | 'archived';

export interface ContentSearchDocument {
  projectPath: string;
  projectId: string;
  projectName: string;
  status: ContentSearchScope;
  favourite?: boolean;
  collectionId?: string;
  collectionName?: string;
  itemId?: string;
  kind: ContentSearchKind;
  label: string;
  fields: Partial<Record<ContentSearchMatchSource, string>>;
}

export interface ContentSearchResult {
  projectPath: string;
  projectId: string;
  projectName: string;
  collectionId?: string;
  collectionName?: string;
  itemId?: string;
  kind: ContentSearchKind;
  label: string;
  matchSource: ContentSearchMatchSource;
  excerpt?: string;
}

export interface ContentSearchRequest {
  workspacePath: string;
  query: string;
  refresh?: boolean;
  favouritesOnly?: boolean;
  scope?: ContentSearchScope;
}

export interface ContentSearchResponse {
  results: ContentSearchResult[];
  warnings: string[];
  totalMatches: number;
}

const sourceOrder: ContentSearchMatchSource[] = ['name', 'title', 'description', 'context', 'markdown'];

export function normalizedSearchTerms(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

export function searchContent(
  documents: readonly ContentSearchDocument[],
  query: string,
  limit: number,
): Pick<ContentSearchResponse, 'results' | 'totalMatches'> {
  const terms = normalizedSearchTerms(query);
  const results: ContentSearchResult[] = [];
  let totalMatches = 0;
  if (!terms.length) return { results, totalMatches };

  for (const document of documents) {
    let remaining = terms;
    let field: ContentSearchMatchSource | undefined;
    for (const source of sourceOrder) {
      const value = document.fields[source];
      if (!value) continue;
      const folded = value.toLocaleLowerCase();
      const unmatched = remaining.filter((term) => !folded.includes(term));
      if (unmatched.length < remaining.length) field ??= source;
      remaining = unmatched;
      if (!remaining.length) break;
    }
    if (remaining.length || !field) continue;
    // Count all matches for the truncation warning. Only the visible page needs excerpts.
    totalMatches += 1;
    if (totalMatches > limit) continue;
    results.push({
      projectPath: document.projectPath,
      projectId: document.projectId,
      projectName: document.projectName,
      collectionId: document.collectionId,
      collectionName: document.collectionName,
      itemId: document.itemId,
      kind: document.kind,
      label: document.label,
      matchSource: field,
      excerpt:
        field === 'name' || field === 'title'
          ? undefined
          : searchExcerpt(document.fields[field] ?? '', terms),
    });
  }
  return { results, totalMatches };
}

export function searchExcerpt(value: string, terms: readonly string[], maximum = 180): string | undefined {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  const lower = compact.toLocaleLowerCase();
  const matches = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
  const first = matches.length ? Math.min(...matches) : 0;
  const start = Math.max(0, first - Math.floor(maximum / 3));
  const end = Math.min(compact.length, start + maximum);
  return `${start ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}
