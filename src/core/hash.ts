/**
 * 状态哈希（FNV-1a 32 位，FR-12 联机防漂移 / FR-11 回放校验）。
 *
 * 规范化序列化：对象键排序、数组保序、数标准 Number 字符串——
 * 同一状态在任何遍历序下哈希一致（desync 检测前提）。
 */

/** FNV-1a 32 位 */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 规范化 JSON（键排序递归） */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

/** 状态哈希：规范化 JSON → FNV-1a */
export function stateHash(state: unknown): string {
  return fnv1a(canonicalJson(state));
}
