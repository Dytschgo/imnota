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
    const fields = sourceOrder.flatMap((source) => {
      const value = document.fields[source];
      return value ? [{ source, value, folded: value.toLocaleLowerCase() }] : [];
    });
    if (!terms.every((term) => fields.some(({ folded }) => folded.includes(term)))) continue;
    // Count all matches for the truncation warning. Only the visible page needs excerpts.
    totalMatches += 1;
    if (totalMatches > limit) continue;
    const field = fields.find(({ folded }) => terms.some((term) => folded.includes(term)));
    if (!field) continue;
    results.push({
      projectPath: document.projectPath,
      projectId: document.projectId,
      projectName: document.projectName,
      collectionId: document.collectionId,
      collectionName: document.collectionName,
      itemId: document.itemId,
      kind: document.kind,
      label: document.label,
      matchSource: field.source,
      excerpt:
        field.source === 'name' || field.source === 'title' ? undefined : searchExcerpt(field.value, terms),
    });
  }
  return { results, totalMatches };
}

export function searchExcerpt(value: string, terms: readonly string[], maximum = 180): string | undefined {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  const lower = compact.toLocaleLowerCase();
  const first = Math.max(0, ...terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0));
  const start = Math.max(0, first - Math.floor(maximum / 3));
  const end = Math.min(compact.length, start + maximum);
  return `${start ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}
