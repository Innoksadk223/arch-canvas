/**
 * 大模型词元（token）粗估：
 * 中日韩字符按接近 1 字 1 词元计，英文/数字/符号按约 3.6 字符 1 词元折算，换行少量计入。
 * 只用于界面上的“实时 token 估算”提示，不追求与具体模型分词器逐字一致。
 */
const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;

export function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s.trim()) return 0;
  let cjk = 0;
  let other = 0;
  let lines = 0;
  for (const ch of s) {
    if (ch === '\n') {
      lines += 1;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (CJK_RE.test(ch)) cjk += 1;
    else other += 1;
  }
  const tokens = cjk * 0.95 + other / 3.6 + lines * 0.5;
  return Math.max(1, Math.round(tokens));
}
