import type {
  DailyHeatmapCell,
  InterestTopicRecord,
  ReadingAnalyticsSummary,
  ReadingSnapshot,
  StructuredNoteRecord,
  TopicTimeShare,
  WeeklyDigestResult,
} from './contracts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * DST-safe ISO date shifting anchored at UTC noon.
 */
export function shiftIsoDay(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map((n) => Number(n));
  const shifted = new Date(Date.UTC(y, m - 1, d, 12, 0, 0) + deltaDays * MS_PER_DAY);
  const sy = shifted.getUTCFullYear();
  const sm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const sd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${sy}-${sm}-${sd}`;
}

export function listConsecutiveDaysEndingAt(todayDay: string, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    out.push(shiftIsoDay(todayDay, -i));
  }
  return out;
}

function formatLocalDay(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeIntensity(durationSec: number, completedCount: number): 0 | 1 | 2 | 3 | 4 {
  if (durationSec <= 0 && completedCount <= 0) return 0;
  if (durationSec < 300) return 1;
  if (durationSec < 900) return 2;
  if (durationSec < 1800) return 3;
  return 4;
}

export function computeReadingAnalytics(params: {
  reading: ReadingSnapshot;
  topics: InterestTopicRecord[];
  todayDay: string;
}): ReadingAnalyticsSummary {
  const { reading, topics, todayDay } = params;
  const activeQueue = reading.queue.filter((q) => q.deletedAt === null);
  const activeSessions = reading.sessions.filter((s) => s.deletedAt === null);

  const durationByDay = new Map<string, number>();
  const sessionsCountByDay = new Map<string, number>();
  const completedCountByDay = new Map<string, number>();
  const activeDays = new Set<string>();

  let totalReadingSec = 0;
  for (const s of activeSessions) {
    const dur = Math.max(0, s.durationSec);
    totalReadingSec += dur;
    durationByDay.set(s.day, (durationByDay.get(s.day) ?? 0) + dur);
    sessionsCountByDay.set(s.day, (sessionsCountByDay.get(s.day) ?? 0) + 1);
    if (dur > 0) activeDays.add(s.day);
  }

  let completedTotal = 0;
  let laterQueueCount = 0;
  let readingNowCount = 0;
  for (const q of activeQueue) {
    if (q.status === 'done') {
      completedTotal += 1;
      const doneDay = q.finishedAt ? formatLocalDay(q.finishedAt) : formatLocalDay(q.updatedAt);
      completedCountByDay.set(doneDay, (completedCountByDay.get(doneDay) ?? 0) + 1);
      activeDays.add(doneDay);
    } else if (q.status === 'later') {
      laterQueueCount += 1;
    } else if (q.status === 'reading') {
      readingNowCount += 1;
    }
  }

  const days30 = listConsecutiveDaysEndingAt(todayDay, 30);
  const heatmap30d: DailyHeatmapCell[] = days30.map((day) => {
    const durationSec = durationByDay.get(day) ?? 0;
    const sessionsCount = sessionsCountByDay.get(day) ?? 0;
    const completedCount = completedCountByDay.get(day) ?? 0;
    return {
      day,
      durationSec,
      sessionsCount,
      completedCount,
      intensity: computeIntensity(durationSec, completedCount),
    };
  });

  const last7DaysSet = new Set(listConsecutiveDaysEndingAt(todayDay, 7));
  let weeklyReadingSec = 0;
  let completedThisWeek = 0;
  for (const day of last7DaysSet) {
    weeklyReadingSec += durationByDay.get(day) ?? 0;
    completedThisWeek += completedCountByDay.get(day) ?? 0;
  }

  // Consecutive streak ending today, or ending yesterday if user has not read yet today
  let streakDays = 0;
  let cursor = activeDays.has(todayDay)
    ? todayDay
    : activeDays.has(shiftIsoDay(todayDay, -1))
      ? shiftIsoDay(todayDay, -1)
      : null;
  while (cursor && activeDays.has(cursor) && streakDays < 3650) {
    streakDays += 1;
    cursor = shiftIsoDay(cursor, -1);
  }

  // Topic time-share breakdown across active boost topics (zero NaN guaranteed)
  const boostTopics = topics.filter((t) => t.deletedAt === null && t.polarity === 'boost');
  const readItems = activeQueue.filter(
    (q) => q.totalDurationSec > 0 || q.status === 'done' || q.status === 'reading',
  );
  const topicTotals: Array<{
    topicId: string;
    label: string;
    durationSec: number;
    paperCount: number;
  }> = [];

  for (const topic of boostTopics) {
    const needles = Array.from(
      new Set(
        [topic.label, ...topic.keywords]
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k.length > 0),
      ),
    );
    if (needles.length === 0) continue;
    let durationSec = 0;
    let paperCount = 0;
    for (const item of readItems) {
      const haystack = `${item.title} ${item.tags.join(' ')}`.toLowerCase();
      if (needles.some((needle) => haystack.includes(needle))) {
        paperCount += 1;
        durationSec += Math.max(0, item.totalDurationSec);
      }
    }
    if (paperCount > 0 || durationSec > 0) {
      topicTotals.push({
        topicId: topic.id,
        label: topic.label,
        durationSec,
        paperCount,
      });
    }
  }

  const sumTopicSec = topicTotals.reduce((acc, t) => acc + t.durationSec, 0);
  const sumTopicPapers = topicTotals.reduce((acc, t) => acc + t.paperCount, 0);
  const topicBreakdown: TopicTimeShare[] = topicTotals
    .map((t) => ({
      ...t,
      percent:
        sumTopicSec > 0
          ? Math.round((t.durationSec / sumTopicSec) * 100)
          : sumTopicPapers > 0
            ? Math.round((t.paperCount / sumTopicPapers) * 100)
            : 0,
    }))
    .sort((a, b) => b.durationSec - a.durationSec || b.paperCount - a.paperCount || a.label.localeCompare(b.label));

  const backlogTopItems = activeQueue
    .filter((q) => q.status === 'later')
    .sort((a, b) => b.updatedAt - a.updatedAt || a.paperId.localeCompare(b.paperId))
    .slice(0, 8);

  return {
    totalReadingSec,
    weeklyReadingSec,
    completedTotal,
    completedThisWeek,
    laterQueueCount,
    readingNowCount,
    streakDays,
    heatmap30d,
    topicBreakdown,
    backlogTopItems,
  };
}

export function buildWeeklyResearchDigest(params: {
  reading: ReadingSnapshot;
  notes: StructuredNoteRecord[];
  topics: InterestTopicRecord[];
  todayDay: string;
}): WeeklyDigestResult {
  const { reading, notes, topics, todayDay } = params;
  const weekDays = listConsecutiveDaysEndingAt(todayDay, 7);
  const weekStart = weekDays[0];
  const weekSet = new Set(weekDays);
  const rangeLabel = `${weekStart} ~ ${todayDay}`;

  const analytics = computeReadingAnalytics({ reading, topics, todayDay });
  const activeQueue = reading.queue.filter((q) => q.deletedAt === null);

  const completedThisWeekItems = activeQueue
    .filter((q) => {
      if (q.status !== 'done') return false;
      const doneDay = q.finishedAt ? formatLocalDay(q.finishedAt) : formatLocalDay(q.updatedAt);
      return weekSet.has(doneDay);
    })
    .sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt));

  const weeklyNotes = notes
    .filter((n) => n.deletedAt === null && weekSet.has(formatLocalDay(n.updatedAt)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);

  const weeklyMinutes = Math.round(analytics.weeklyReadingSec / 60);
  const lines: string[] = [
    '---',
    `title: ${JSON.stringify(`Weekly Research Digest (${rangeLabel})`)}`,
    `range: ${JSON.stringify(rangeLabel)}`,
    `completed_count: ${completedThisWeekItems.length}`,
    `weekly_minutes: ${weeklyMinutes}`,
    `notes_created: ${weeklyNotes.length}`,
    `later_backlog: ${analytics.laterQueueCount}`,
    '---',
    '',
    `# 本周研究简报（${rangeLabel}）`,
    '',
    '## 1. 阅读与产出概览',
    `- 完读论文：**${completedThisWeekItems.length}** 篇（累计完读 ${analytics.completedTotal} 篇）`,
    `- 本周精读时长：**${weeklyMinutes}** 分钟（连续学习 **${analytics.streakDays}** 天）`,
    `- 本周笔记与摘录：**${weeklyNotes.length}** 条`,
    `- 稍后读待清：**${analytics.laterQueueCount}** 篇`,
    '',
    '## 2. 本周完读清单',
  ];

  if (completedThisWeekItems.length === 0) {
    lines.push('- 本周暂无标记完读的论文，可从下方「稍后读」队列挑选一篇开始精读。');
  } else {
    for (const item of completedThisWeekItems) {
      const mins = Math.max(1, Math.round(item.totalDurationSec / 60));
      const tagStr = item.tags.length > 0 ? ` (${item.tags.slice(0, 3).join(', ')})` : '';
      lines.push(
        `- [[${item.paperId}]] **${item.title}**${tagStr} — ${item.totalDurationSec > 0 ? `约 ${mins} 分钟` : '已完读'}`,
      );
    }
  }

  lines.push('', '## 3. 本周灵感与段落摘录');
  if (weeklyNotes.length === 0) {
    lines.push('- 本周暂无新增结构化笔记或段落摘录。');
  } else {
    for (const note of weeklyNotes.slice(0, 10)) {
      const kindLabel =
        note.kind === 'highlight' ? '摘录' : note.kind === 'topic_note' ? '主题笔记' : '论文笔记';
      const ref = note.paperId ? ` [[${note.paperId}]]` : '';
      const tagSuffix = note.tags.length > 0 ? ` ${note.tags.map((t) => `#${t}`).join(' ')}` : '';
      lines.push(`### [${kindLabel}] ${note.title}${ref}${tagSuffix}`);
      if (note.quote) {
        lines.push(`> ${note.quote.replace(/\n+/g, '\n> ')}`);
      }
      if (note.bodyMarkdown.trim()) {
        lines.push(note.bodyMarkdown.trim());
      }
      lines.push('');
    }
  }

  if (analytics.topicBreakdown.length > 0) {
    lines.push('## 4. 主题精力分布');
    for (const share of analytics.topicBreakdown.slice(0, 6)) {
      const mins = Math.round(share.durationSec / 60);
      lines.push(`- **${share.label}**：${share.percent}%（${share.paperCount} 篇，${mins} 分钟）`);
    }
    lines.push('');
  }

  lines.push('## 5. 下周稍后读优先队列');
  if (analytics.backlogTopItems.length === 0) {
    lines.push('- 稍后读队列已清空。');
  } else {
    for (const item of analytics.backlogTopItems.slice(0, 5)) {
      lines.push(`- [ ] [[${item.paperId}]] ${item.title}`);
    }
  }

  return {
    rangeLabel,
    markdown: lines.join('\n').trim() + '\n',
    stats: {
      completedCount: completedThisWeekItems.length,
      weeklyMinutes,
      notesCreatedCount: weeklyNotes.length,
      laterBacklogCount: analytics.laterQueueCount,
    },
  };
}
