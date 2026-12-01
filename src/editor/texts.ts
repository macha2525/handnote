// 文字の箱：データの扱い（画面は text-layer.ts）
import type { TextBox, TextSize } from '../model/types';
import { newId } from '../model/ids';
import { INK, REDPEN } from '../model/colors';

/** 文字の大きさ（ページ座標の pt） */
export const TEXT_PT: Record<TextSize, number> = { s: 10, m: 13, l: 18 };
export const TEXT_COLORS: { value: string; name: string }[] = [
  { value: INK, name: '墨' }, { value: REDPEN, name: '赤' }, { value: '#2F6FB3', name: '青' },
];
/** ページの端からの余白（pt） */
export const PAGE_MARGIN = 16;
const DEFAULT_W = 220;
const MIN_W = 80;

export function newTextBox(x: number, y: number, pageWidth: number): TextBox {
  const maxX = pageWidth - PAGE_MARGIN - MIN_W;
  const bx = Math.max(PAGE_MARGIN, Math.min(x, maxX));
  const w = Math.max(MIN_W, Math.min(DEFAULT_W, pageWidth - PAGE_MARGIN - bx));
  return { id: newId(), x: bx, y: Math.max(PAGE_MARGIN, y), w, text: '', size: 'm', color: INK, bold: false };
}

export function updateBox(list: TextBox[], id: string, change: Partial<Omit<TextBox, 'id'>>): TextBox[] {
  return list.map(b => (b.id === id ? { ...b, ...change } : b));
}

export function removeBox(list: TextBox[], id: string): TextBox[] {
  return list.filter(b => b.id !== id);
}

export const clampWidth = (w: number, x: number, pageWidth: number) =>
  Math.max(MIN_W, Math.min(w, pageWidth - PAGE_MARGIN - x));

/**
 * 先頭から何文字までがページに収まるか。fits(先頭の部分) が true になる最長を二分探索で探す。
 * 収まる範囲に改行があれば、その直後で切る（文の途中で切れにくくする）
 */
export function splitToFit(text: string, fits: (s: string) => boolean): number {
  if (fits(text)) return text.length;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(text.slice(0, mid))) lo = mid; else hi = mid - 1;
  }
  const nl = text.lastIndexOf('\n', lo - 1);
  return nl >= 0 && nl + 1 <= lo ? nl + 1 : lo;
}
