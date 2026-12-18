export interface CustomSearchTemplate {
  id: string;
  name: string;
  /** HTTPS URL containing optional `{query}` placeholder (if omitted, `?q=` or query is appended). */
  urlTemplate: string;
  createdAt: number;
}

const STORAGE_PREFIX = 'sp_custom_search_templates_v1_';
const listeners = new Set<() => void>();

function storageKey(workspaceId: string): string {
  return `${STORAGE_PREFIX}${workspaceId}`;
}

function emitChange(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeCustomSearchTemplates(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function loadCustomSearchTemplates(workspaceId: string): CustomSearchTemplate[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomSearchTemplate =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as CustomSearchTemplate).id === 'string' &&
        typeof (item as CustomSearchTemplate).name === 'string' &&
        typeof (item as CustomSearchTemplate).urlTemplate === 'string' &&
        /^https:\/\//i.test((item as CustomSearchTemplate).urlTemplate),
    );
  } catch {
    return [];
  }
}

export function saveCustomSearchTemplates(
  workspaceId: string,
  templates: CustomSearchTemplate[],
): CustomSearchTemplate[] {
  const clean = templates.filter((t) => /^https:\/\//i.test(t.urlTemplate.trim()));
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(clean));
    } catch {
      // ignore quota error
    }
  }
  emitChange();
  return clean;
}

export function addCustomSearchTemplate(
  workspaceId: string,
  input: { name: string; urlTemplate: string },
): CustomSearchTemplate[] {
  const urlTemplate = input.urlTemplate.trim();
  if (!/^https:\/\//i.test(urlTemplate)) {
    throw new Error('自定义检索源必须以 https:// 开头');
  }
  let fallbackName = '自定义检索源';
  try {
    fallbackName = new URL(urlTemplate).hostname.replace(/^www\./, '');
  } catch {
    // keep fallback
  }
  const existing = loadCustomSearchTemplates(workspaceId);
  const next: CustomSearchTemplate[] = [
    ...existing,
    {
      id: `cst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim() || fallbackName,
      urlTemplate,
      createdAt: Date.now(),
    },
  ];
  return saveCustomSearchTemplates(workspaceId, next);
}

export function removeCustomSearchTemplate(
  workspaceId: string,
  id: string,
): CustomSearchTemplate[] {
  const existing = loadCustomSearchTemplates(workspaceId);
  return saveCustomSearchTemplates(
    workspaceId,
    existing.filter((t) => t.id !== id),
  );
}

export function buildCustomSearchUrl(template: CustomSearchTemplate, query: string): string {
  const encoded = encodeURIComponent(query.trim());
  if (template.urlTemplate.includes('{query}')) {
    return template.urlTemplate.replace(/\{query\}/g, encoded);
  }
  const sep = template.urlTemplate.includes('?') ? '&' : '?';
  return `${template.urlTemplate}${sep}q=${encoded}`;
}
