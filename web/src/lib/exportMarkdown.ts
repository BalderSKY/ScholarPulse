import type { IndexPaperSummary, PaperItem } from '../types/paper';
import { saveTextFilePortable } from './nativeBridge';

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

export function buildExportMarkdown(
  paper: PaperItem | IndexPaperSummary,
  personalNote?: string,
): string {
  const lines: string[] = [
    '---',
    `id: ${yamlQuote(paper.id)}`,
    `title_zh: ${yamlQuote(paper.title_zh)}`,
    `title_en: ${yamlQuote(paper.title_en)}`,
    `date: ${yamlQuote(paper.date)}`,
    'tags:',
    ...paper.tags.map((tag) => `  - ${yamlQuote(tag)}`),
    `hf_url: ${paper.links.hf_url ? yamlQuote(paper.links.hf_url) : 'null'}`,
    `arxiv_url: ${paper.links.arxiv_url ? yamlQuote(paper.links.arxiv_url) : 'null'}`,
    `github_repo: ${paper.links.github_repo ? yamlQuote(paper.links.github_repo) : 'null'}`,
    '---',
    '',
    `# ${paper.title_zh}`,
    '',
    `> ${paper.title_en}`,
    '',
  ];

  if ('study_card' in paper) {
    const sc = paper.study_card;
    lines.push(
      '## 5 分钟精读卡',
      '',
      `- **一句话总结**：${sc.one_liner_zh}`,
      `- **核心痛点**：${sc.pain_point}`,
      '- **核心方法**：',
      ...sc.core_method.map((item) => `  - ${item}`),
      `- **实验结论**：${sc.key_results}`,
      `- **局限性**：${sc.limitations}`,
      `- **为什么读**：${sc.why_read}`,
      '',
    );
  } else {
    lines.push('## 一句话总结', '', paper.one_liner_zh, '');
  }

  if (personalNote && personalNote.trim()) {
    lines.push('## 我的笔记', '', personalNote.trim(), '');
  }

  lines.push('## 相关链接', '');
  if (paper.links.primary_url) {
    lines.push(`- Original: ${paper.links.primary_url}`);
  }
  if (paper.links.hf_url) {
    lines.push(`- Hugging Face: ${paper.links.hf_url}`);
  }
  if (paper.links.arxiv_url) {
    lines.push(`- arXiv: ${paper.links.arxiv_url}`);
  }
  if (paper.links.pdf_url) {
    lines.push(`- PDF: ${paper.links.pdf_url}`);
  }
  if (paper.links.discussion_url) {
    lines.push(`- Discussion: ${paper.links.discussion_url}`);
  }
  if (paper.links.github_repo) {
    lines.push(`- GitHub: ${paper.links.github_repo}`);
  }
  if (paper.links.project_page) {
    lines.push(`- Project Page: ${paper.links.project_page}`);
  }
  lines.push('');

  return lines.join('\n');
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall back to execCommand
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/markdown;charset=utf-8',
): { ok: boolean; via: 'native' | 'browser'; location?: string } {
  return saveTextFilePortable(filename, content, mime);
}
