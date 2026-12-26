// ─── Minimal safe Markdown ────────────────────────────────────────────────
// Deliberately tiny (Redmi battery + bundle size). HTML is escaped FIRST,
// then a small allow-list of constructs is re-introduced. Links are only
// http/https. This is safe to render with dangerouslySetInnerHTML because
// no raw user/model HTML can survive the escape step.

export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderMarkdown(src: string): string {
  const codeBlocks: string[] = [];
  let text = src.replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, _lang: string, code: string) => {
    codeBlocks.push(`<pre class="md-code"><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0000${codeBlocks.length - 1}\u0000`;
  });

  text = escapeHtml(text);
  text = text
    .replace(/`([^`\n]+)`/g, '<code class="md-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/^#{1,3}\s+(.*)$/gm, '<strong class="md-heading">$1</strong>');

  const lines = text.split('\n');
  const out: string[] = [];
  let inList = false;
  for (const line of lines) {
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!inList) {
        out.push('<ul class="md-list">');
        inList = true;
      }
      out.push(`<li>${li[1]}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(line.trim() === '' ? '' : `<p>${line}</p>`);
    }
  }
  if (inList) out.push('</ul>');

  return out
    .join('\n')
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codeBlocks[Number(i)] ?? '');
}
