import { saveCachedPapers } from '../lib/db';
import { invalidateDataClientCache } from '../lib/dataClient';
import { getActiveWorkspaceId } from './workspaceRepository';
import type {
  LabRepository,
  LabUndoPatch,
  NotesRepository,
  NotesUndoPatch,
  ReadingQueueStatus,
  ReadingRepository,
  ReadingUndoPatch,
  SourceFetchPipeline,
  StudioRepository,
  StudioUndoPatch,
} from './contracts';
import { defaultStudioRepository } from './studioRepository';
import { defaultNotesRepository } from './notesRepository';
import { defaultReadingRepository, getLocalTodayIsoDate } from './readingRepository';
import { defaultLabRepository } from './labRepository';
import { buildWeeklyResearchDigest, computeReadingAnalytics } from './readingAnalytics';
import { queryStructuredNotes } from './notesQuery';
import { createSourceFetchPipeline } from './sourceFetcher';

export interface StudioToolOutcome {
  ok: boolean;
  observation: string;
  uiActionLabel?: string;
  undoPatchId?: string;
  focusTopicId?: string;
}

interface UndoRegistryEntry {
  summary: string;
  undone: boolean;
  run: (overrideRepo?: StudioRepository) => Promise<{ ok: boolean; message?: string }>;
}

const undoPatchRegistry = new Map<string, UndoRegistryEntry>();

function pushUndoEntry(patchId: string, entry: UndoRegistryEntry): string {
  undoPatchRegistry.set(patchId, entry);
  if (undoPatchRegistry.size > 40) {
    const oldestKey = undoPatchRegistry.keys().next().value;
    if (oldestKey) undoPatchRegistry.delete(oldestKey);
  }
  return patchId;
}

export function registerStudioUndoPatch(
  patch: StudioUndoPatch,
  repo: StudioRepository = defaultStudioRepository,
): string {
  return pushUndoEntry(patch.patchId, {
    summary: patch.summary,
    undone: false,
    run: async (override) => {
      const res = await (override ?? repo).undo(patch);
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    },
  });
}

export function registerNotesUndoPatch(
  patch: NotesUndoPatch,
  repo: NotesRepository = defaultNotesRepository,
): string {
  return pushUndoEntry(patch.patchId, {
    summary: patch.summary,
    undone: false,
    run: async () => {
      const res = await repo.undo(patch);
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    },
  });
}

export function registerReadingUndoPatch(
  patch: ReadingUndoPatch,
  repo: ReadingRepository = defaultReadingRepository,
): string {
  return pushUndoEntry(patch.patchId, {
    summary: patch.summary,
    undone: false,
    run: async () => {
      const res = await repo.undo(patch);
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    },
  });
}

export function registerLabUndoPatch(
  patch: LabUndoPatch,
  repo: LabRepository = defaultLabRepository,
): string {
  return pushUndoEntry(patch.patchId, {
    summary: patch.summary,
    undone: false,
    run: async () => {
      const res = await repo.undo(patch);
      return res.ok ? { ok: true } : { ok: false, message: res.message };
    },
  });
}

export function isStudioPatchUndone(patchId: string): boolean {
  return undoPatchRegistry.get(patchId)?.undone ?? true;
}

export function clearStudioUndoRegistry(): void {
  undoPatchRegistry.clear();
}

export async function undoStudioPatchById(
  patchId: string,
  repo?: StudioRepository,
): Promise<{ ok: boolean; message: string }> {
  const entry = undoPatchRegistry.get(patchId);
  if (!entry) {
    return { ok: false, message: '撤销记录已过期' };
  }
  if (entry.undone) {
    return { ok: false, message: '该修改已撤销' };
  }
  const res = await entry.run(repo);
  if (!res.ok) {
    return { ok: false, message: res.message ?? '撤销失败' };
  }
  entry.undone = true;
  return { ok: true, message: `已撤销：${entry.summary}` };
}

function findMatchingSource(
  sources: Awaited<ReturnType<StudioRepository['loadProfile']>>['sources'],
  query: string,
) {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  return sources.find((s) => {
    if (s.id.toLowerCase() === q) return true;
    if (s.name.toLowerCase().includes(q)) return true;
    if (s.kind === 'hacker_news' && (q === 'hn' || q.includes('hacker'))) return true;
    if (s.kind === 'hf_daily' && (q === 'hf' || q.includes('hugging'))) return true;
    if (s.kind === 'github_query' && q.includes('github')) return true;
    if (s.kind === 'arxiv_category' && q.includes('arxiv')) return true;
    if (s.config.kind === 'rss_feed' && s.config.slug.toLowerCase().includes(q)) return true;
    return false;
  });
}

export async function executeManageSourcesTool(
  args: Record<string, unknown>,
  deps?: { repo?: StudioRepository; fetcher?: SourceFetchPipeline; signal?: AbortSignal; workspaceId?: string },
): Promise<StudioToolOutcome> {
  const repo = deps?.repo ?? defaultStudioRepository;
  const action = String(args.action ?? 'list').trim().toLowerCase();
  const profile = await repo.loadProfile();

  if (action === 'list') {
    const lines = profile.sources.map(
      (s) =>
        `- [${s.enabled ? '开启' : '关闭'}] ${s.name} (id=${s.id}, 类型=${s.kind}, 权威=${s.authorityScore})`,
    );
    return {
      ok: true,
      observation: `当前共配置 ${profile.sources.length} 个信息源（已开启 ${profile.sources.filter((s) => s.enabled).length} 个）：\n${lines.join('\n')}`,
    };
  }

  if (action === 'toggle') {
    const query = String(args.id ?? args.query ?? args.name ?? '').trim();
    const enabled = args.enabled !== false;
    const match = findMatchingSource(profile.sources, query);
    if (!match) {
      return { ok: false, observation: `未找到匹配「${query}」的信息源。` };
    }
    const res = await repo.execute({ type: 'toggle_source', id: match.id, enabled });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已${enabled ? '启用' : '关闭'}信息源「${match.name}」，首页 Feed 已实时生效。`,
      uiActionLabel: `${enabled ? '启用' : '关闭'}源：${match.name}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'add_rss') {
    const url = String(args.url ?? '').trim();
    let hostLabel = 'Custom RSS';
    try {
      hostLabel = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // let repo validation return clean error
    }
    const name = String(args.name ?? hostLabel).trim();
    const slug = String(args.slug ?? hostLabel.split('.')[0] ?? 'rss').trim();
    const authority = typeof args.authorityScore === 'number' ? args.authorityScore : 8.5;
    const res = await repo.execute({
      type: 'upsert_source',
      input: {
        name,
        kind: 'rss_feed',
        enabled: true,
        authorityScore: authority,
        config: {
          kind: 'rss_feed',
          slug,
          url,
          itemType: 'blog',
          maxItems: 8,
        },
      },
    });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已新增 RSS 订阅「${name}」（${url}）。可在研究工作台点击“立即抓取”或直接导出 sources.yaml。`,
      uiActionLabel: `新增 RSS：${name}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'remove') {
    const query = String(args.id ?? args.query ?? args.name ?? '').trim();
    const match = findMatchingSource(profile.sources, query);
    if (!match) return { ok: false, observation: `未找到信息源「${query}」。` };
    const res = await repo.execute({ type: 'remove_source', id: match.id });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已移除信息源「${match.name}」（软删除，支持一键撤销）。`,
      uiActionLabel: `移除源：${match.name}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'fetch_now') {
    const fetcher = deps?.fetcher ?? createSourceFetchPipeline();
    const query = String(args.id ?? args.query ?? args.name ?? '').trim();
    const targetSources = query
      ? profile.sources.filter((s) => findMatchingSource([s], query))
      : profile.sources.filter((s) => s.enabled);
    if (targetSources.length === 0) {
      return { ok: false, observation: '没有可抓取的已启用信息源。' };
    }
    const batch = await fetcher.fetchAllEnabled(targetSources, { signal: deps?.signal });
    const totalItems = batch.succeeded.reduce((sum, r) => sum + r.items.length, 0);
    const targetWsId = deps?.workspaceId ?? getActiveWorkspaceId();
    const telemetryBatch = [
      ...batch.succeeded.map((okRes) => ({
        sourceId: okRes.sourceId,
        fetchedAt: okRes.fetchedAt,
        itemCount: okRes.items.length,
        error: null as string | null,
      })),
      ...batch.failed.map((failRes) => ({
        sourceId: failRes.sourceId,
        fetchedAt: Date.now(),
        itemCount: null as number | null,
        error: failRes.message,
      })),
    ];
    const papersToCache = batch.succeeded.flatMap((okRes) =>
      okRes.items.map((paper) => ({
        id: paper.id,
        workspaceId: targetWsId,
        date: paper.date,
        paper,
        markdown: null,
        source: 'live_custom' as const,
        updatedAt: okRes.fetchedAt,
      })),
    );
    if (telemetryBatch.length > 0) {
      if (repo.recordFetchTelemetryBatch) {
        await repo.recordFetchTelemetryBatch(telemetryBatch);
      } else {
        for (const t of telemetryBatch) {
          await repo.recordFetchTelemetry(t.sourceId, t);
        }
      }
    }
    if (papersToCache.length > 0) {
      await saveCachedPapers(papersToCache);
    }
    if (totalItems > 0) {
      invalidateDataClientCache();
    }
    return {
      ok: batch.succeeded.length > 0,
      observation: `直连抓取完成：成功 ${batch.succeeded.length} 源（入库 ${totalItems} 条），失败 ${batch.failed.length} 源${batch.failed.length > 0 ? `（${batch.failed.map((f) => `${f.sourceName}: ${f.message}`).join('；')}）` : ''}。`,
      uiActionLabel: `抓取入库 ${totalItems} 条`,
    };
  }

  return { ok: false, observation: `不支持的 manage_sources 动作：${action}` };
}

export async function executeManageTopicsTool(
  args: Record<string, unknown>,
  deps?: { repo?: StudioRepository },
): Promise<StudioToolOutcome> {
  const repo = deps?.repo ?? defaultStudioRepository;
  const action = String(args.action ?? 'list').trim().toLowerCase();
  const profile = await repo.loadProfile();

  if (action === 'list') {
    const boosts = profile.topics.filter((t) => t.polarity === 'boost');
    const mutes = profile.topics.filter((t) => t.polarity === 'mute');
    return {
      ok: true,
      observation: `关注主题（${boosts.length} 个）：${boosts.map((b) => `${b.label}(×${b.weight})`).join('、')}\n屏蔽/降噪规则（${mutes.length} 个）：${mutes.length > 0 ? mutes.map((m) => `${m.label}[${m.muteBehavior}]`).join('、') : '暂无'}`,
    };
  }

  if (action === 'upsert_boost') {
    const label = String(args.label ?? args.topic ?? '').trim();
    const rawKws = Array.isArray(args.keywords)
      ? args.keywords.map((k) => String(k))
      : label
        ? [label]
        : [];
    const weight = typeof args.weight === 'number' ? args.weight : 3.8;
    const res = await repo.execute({
      type: 'upsert_topic',
      input: {
        label,
        keywords: rawKws,
        polarity: 'boost',
        weight,
        pinned: Boolean(args.pinned ?? weight >= 3.5),
      },
    });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已将「${label}」设为关注主题（权重 ×${Math.min(5, Math.max(0.5, weight))}，关键词：${rawKws.join(', ')}），首页已实时重排。`,
      uiActionLabel: `关注主题：${label} ×${Math.min(5, Math.max(0.5, weight))}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'add_mute') {
    const label = String(args.label ?? args.keyword ?? '').trim();
    const rawKws = Array.isArray(args.keywords)
      ? args.keywords.map((k) => String(k))
      : label
        ? [label]
        : [];
    const behavior = (args.muteBehavior ?? args.behavior) === 'demote' ? 'demote' : 'hide';
    const res = await repo.execute({
      type: 'upsert_topic',
      input: {
        label,
        keywords: rawKws,
        polarity: 'mute',
        weight: 0,
        muteBehavior: behavior,
      },
    });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已添加屏蔽规则「${label}」（${behavior === 'hide' ? '默认隐藏，可在首页顶部展开' : '降权沉底 ×0.5'}）。`,
      uiActionLabel: `屏蔽词：${label}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'remove') {
    const q = String(args.id ?? args.label ?? args.query ?? '').trim().toLowerCase();
    const match = profile.topics.find(
      (t) => t.id.toLowerCase() === q || t.label.toLowerCase().includes(q) || t.keywords.some((k) => k === q),
    );
    if (!match) return { ok: false, observation: `未找到主题「${q}」。` };
    const res = await repo.execute({ type: 'remove_topic', id: match.id });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerStudioUndoPatch(res.value.undoPatch, repo);
    return {
      ok: true,
      observation: `已删除主题「${match.label}」（可一键撤销）。`,
      uiActionLabel: `删除主题：${match.label}`,
      undoPatchId: patchId,
    };
  }

  if (action === 'focus_topic') {
    const q = String(args.id ?? args.label ?? args.query ?? '').trim().toLowerCase();
    const match = profile.topics.find(
      (t) =>
        t.polarity === 'boost' &&
        (t.id.toLowerCase() === q || t.label.toLowerCase().includes(q) || t.keywords.some((k) => k.includes(q))),
    );
    if (!match) return { ok: false, observation: `未找到关注主题「${q}」。` };
    return {
      ok: true,
      observation: `已切换至「${match.label}」专题聚合视角。`,
      uiActionLabel: `专题视角：${match.label}`,
      focusTopicId: match.id,
    };
  }

  return { ok: false, observation: `不支持的 manage_topics 动作：${action}` };
}

export async function executeManageNotesTool(
  args: Record<string, unknown>,
  deps?: { notesRepo?: NotesRepository; studioRepo?: StudioRepository },
): Promise<StudioToolOutcome> {
  const notesRepo = deps?.notesRepo ?? defaultNotesRepository;
  const studioRepo = deps?.studioRepo ?? defaultStudioRepository;
  const action = String(args.action ?? 'search').trim().toLowerCase();

  if (action === 'search' || action === 'list') {
    const snap = await notesRepo.loadNotes();
    const query = String(args.query ?? '').trim();
    const tag = args.tag ? String(args.tag).trim() : null;
    const res = queryStructuredNotes(snap.notes, { query, tag });
    if (res.items.length === 0) {
      return {
        ok: true,
        observation: query
          ? `笔记库中未找到匹配「${query}」的记录（当前共有 ${snap.notes.length} 条笔记）。`
          : '笔记库目前为空。你可以在阅读页点段落「摘录」或让我帮你记录主题笔记。',
      };
    }
    const lines = res.items.slice(0, 8).map((n, idx) => {
      const kindTag = n.kind === 'highlight' ? '摘录' : n.kind === 'topic_note' ? '主题' : '论文';
      const snippet = (n.bodyMarkdown || n.quote || '').replace(/\s+/g, ' ').slice(0, 90);
      return `${idx + 1}. [${kindTag}] ${n.title}${n.paperId ? ` ([[${n.paperId}]])` : ''}${n.tags.length > 0 ? ` ${n.tags.map((t) => `#${t}`).join(' ')}` : ''} — ${snippet}`;
    });
    return {
      ok: true,
      observation: `命中 ${res.items.length} 条结构化笔记（全库 ${snap.notes.length} 条）：\n${lines.join('\n')}`,
    };
  }

  if (action === 'add_topic_note' || action === 'add_paper_note') {
    const kind = action === 'add_paper_note' ? 'paper_note' : 'topic_note';
    const bodyMarkdown = String(args.bodyMarkdown ?? args.content ?? '').trim();
    const title = args.title ? String(args.title).trim() : undefined;
    const paperId = kind === 'paper_note' ? String(args.paperId ?? '').trim() : null;
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : undefined;
    const topicIds = Array.isArray(args.topicIds) ? args.topicIds.map((t) => String(t)) : undefined;
    const res = await notesRepo.execute({
      type: 'upsert_note',
      input: {
        kind,
        paperId,
        title,
        bodyMarkdown,
        tags,
        topicIds,
      },
    });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerNotesUndoPatch(res.value.undoPatch, notesRepo);
    return {
      ok: true,
      observation: `已写入${kind === 'topic_note' ? '独立主题笔记' : '论文笔记'}（${res.value.undoPatch.summary}），可在研究工作台「笔记」页全文搜索与导出。`,
      uiActionLabel: res.value.undoPatch.summary,
      undoPatchId: patchId,
    };
  }

  if (action === 'summarize_topic_notes') {
    const [notesSnap, studioSnap] = await Promise.all([notesRepo.loadNotes(), studioRepo.loadProfile()]);
    const query = String(args.topic ?? args.query ?? '').trim().toLowerCase();
    const matchedTopic = query
      ? studioSnap.topics.find(
          (t) => t.label.toLowerCase().includes(query) || t.keywords.some((k) => k.includes(query)),
        )
      : undefined;
    const filtered = queryStructuredNotes(notesSnap.notes, {
      topicId: matchedTopic?.id ?? null,
      query: matchedTopic ? '' : query,
    }).items;

    if (filtered.length === 0) {
      return {
        ok: true,
        observation: `当前没有找到与「${query || '全部'}」相关的笔记记录，暂无可汇总内容。`,
      };
    }

    const digestLines = filtered.slice(0, 12).map((n, i) => {
      const ref = n.paperId ? ` [[${n.paperId}]]` : '';
      const q = n.quote ? `\n   > 摘录：${n.quote.slice(0, 120)}` : '';
      const b = n.bodyMarkdown ? `\n   - 要点：${n.bodyMarkdown.replace(/\s+/g, ' ').slice(0, 160)}` : '';
      return `${i + 1}. **${n.title}**${ref}${q}${b}`;
    });
    return {
      ok: true,
      observation: `已汇总「${matchedTopic?.label ?? (query || '全部笔记')}」下共 ${filtered.length} 条笔记：\n${digestLines.join('\n')}`,
    };
  }

  if (action === 'remove') {
    const snap = await notesRepo.loadNotes();
    const q = String(args.id ?? args.query ?? '').trim().toLowerCase();
    const target = snap.notes.find((n) => n.id.toLowerCase() === q || n.title.toLowerCase().includes(q));
    if (!target) return { ok: false, observation: `未找到匹配「${q}」的笔记。` };
    const res = await notesRepo.execute({ type: 'remove_note', id: target.id });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerNotesUndoPatch(res.value.undoPatch, notesRepo);
    return {
      ok: true,
      observation: `已删除笔记「${target.title}」（支持一键撤销）。`,
      uiActionLabel: `删除笔记：${target.title.slice(0, 18)}`,
      undoPatchId: patchId,
    };
  }

  return { ok: false, observation: `不支持的 manage_notes 动作：${action}` };
}

export async function executeManageReadingTool(
  args: Record<string, unknown>,
  deps?: {
    readingRepo?: ReadingRepository;
    notesRepo?: NotesRepository;
    studioRepo?: StudioRepository;
    todayDay?: string;
  },
): Promise<StudioToolOutcome> {
  const readingRepo = deps?.readingRepo ?? defaultReadingRepository;
  const notesRepo = deps?.notesRepo ?? defaultNotesRepository;
  const studioRepo = deps?.studioRepo ?? defaultStudioRepository;
  const todayDay = deps?.todayDay ?? getLocalTodayIsoDate();
  const action = String(args.action ?? 'stats').trim().toLowerCase();

  if (action === 'stats' || action === 'list') {
    const [reading, profile] = await Promise.all([
      readingRepo.loadReading(),
      studioRepo.loadProfile(),
    ]);
    const stats = computeReadingAnalytics({ reading, topics: profile.topics, todayDay });
    const weeklyMins = Math.round(stats.weeklyReadingSec / 60);
    const totalMins = Math.round(stats.totalReadingSec / 60);
    const topTopics =
      stats.topicBreakdown.length > 0
        ? stats.topicBreakdown
            .slice(0, 4)
            .map((t) => `${t.label} ${t.percent}%`)
            .join('、')
        : '暂无主题时长数据';
    const backlogPreview =
      stats.backlogTopItems.length > 0
        ? `\n稍后读队列前 ${Math.min(5, stats.backlogTopItems.length)} 篇：\n${stats.backlogTopItems
            .slice(0, 5)
            .map((q, idx) => `${idx + 1}. [[${q.paperId}]] ${q.title}`)
            .join('\n')}`
        : '';
    return {
      ok: true,
      observation: [
        `阅读轨迹统计（截至 ${todayDay}）：`,
        `- 本周精读：${weeklyMins} 分钟（累计 ${totalMins} 分钟）`,
        `- 连续学习：${stats.streakDays} 天`,
        `- 完读论文：本周 ${stats.completedThisWeek} 篇 / 累计 ${stats.completedTotal} 篇`,
        `- 队列状态：稍后读 ${stats.laterQueueCount} 篇 · 精读中 ${stats.readingNowCount} 篇`,
        `- 主题分布：${topTopics}${backlogPreview}`,
      ].join('\n'),
    };
  }

  if (action === 'set_status') {
    const paperId = String(args.paperId ?? args.id ?? '').trim();
    const rawStatus = String(args.status ?? 'later').trim().toLowerCase();
    const statusMap: Record<string, ReadingQueueStatus> = {
      inbox: 'inbox',
      later: 'later',
      reading: 'reading',
      done: 'done',
      archived: 'archived',
    };
    const status = statusMap[rawStatus];
    if (!status) {
      return { ok: false, observation: `不支持的阅读状态：${rawStatus}` };
    }
    const title = args.title ? String(args.title).trim() : undefined;
    const date = args.date ? String(args.date).trim() : undefined;
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : undefined;
    const res = await readingRepo.execute({
      type: 'set_status',
      paperId,
      status,
      meta: { title, date, tags },
    });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerReadingUndoPatch(res.value.undoPatch, readingRepo);
    return {
      ok: true,
      observation: `已更新阅读队列：${res.value.undoPatch.summary}（支持一键撤销）。`,
      uiActionLabel: res.value.undoPatch.summary,
      undoPatchId: patchId,
    };
  }

  if (action === 'remove') {
    const paperId = String(args.paperId ?? args.id ?? '').trim();
    const res = await readingRepo.execute({ type: 'remove_from_queue', paperId });
    if (!res.ok) return { ok: false, observation: res.message };
    const patchId = registerReadingUndoPatch(res.value.undoPatch, readingRepo);
    return {
      ok: true,
      observation: `已移出阅读队列（${res.value.undoPatch.summary}，可一键撤销）。`,
      uiActionLabel: res.value.undoPatch.summary,
      undoPatchId: patchId,
    };
  }

  if (action === 'weekly_digest') {
    const [reading, notesSnap, profile] = await Promise.all([
      readingRepo.loadReading(),
      notesRepo.loadNotes(),
      studioRepo.loadProfile(),
    ]);
    const digest = buildWeeklyResearchDigest({
      reading,
      notes: notesSnap.notes,
      topics: profile.topics,
      todayDay,
    });
    return {
      ok: true,
      observation: digest.markdown,
      uiActionLabel: `已生成本周简报（${digest.rangeLabel}）`,
    };
  }

  return { ok: false, observation: `不支持的 manage_reading 动作：${action}` };
}
