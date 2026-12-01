// 赤シート：暗記用の線を覆う「覆い」を計算する（描くのは render.ts、めくる状態は編集画面）
import type { Stroke } from '../model/types';
import { strokeHit } from './eraser';

export interface Rect { x: number; y: number; w: number; h: number; }
export interface Cover {
  /** めくった状態を覚えるための id（線が変わらなければ同じ） */
  id: string;
  kind: 'pen' | 'marker';
  strokeIds: string[];
  /** ページ座標の外接矩形（余白込み） */
  rect: Rect;
}

/** 暗記ペンの字を「ひとかたまり」とみなす距離（pt） */
const GROUP_GAP = 6;
/** 覆いを字より少し大きくする（pt） */
const PAD = 3;

function bbox(s: Stroke): Rect {
  const xs = s.points.map(p => p.x), ys = s.points.map(p => p.y);
  const r = s.size / 2;
  const x = Math.min(...xs) - r, y = Math.min(...ys) - r;
  return { x, y, w: Math.max(...xs) + r - x, h: Math.max(...ys) + r - y };
}
const grow = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + d * 2, h: r.h + d * 2 });
const overlap = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function memoCovers(strokes: Stroke[]): Cover[] {
  const covers: Cover[] = [];
  for (const s of strokes) {
    if (s.memo && s.tool === 'highlighter' && s.points.length) {
      covers.push({ id: 'm:' + s.id, kind: 'marker', strokeIds: [s.id], rect: grow(bbox(s), PAD) });
    }
  }
  // 暗記ペン：近い線どうしをまとめる（つながっていれば1つ）
  const pens = strokes.filter(s => s.memo && s.tool === 'pen' && s.points.length);
  const boxes = pens.map(bbox);
  const parent = pens.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < pens.length; i++) {
    for (let j = i + 1; j < pens.length; j++) {
      if (overlap(grow(boxes[i], GROUP_GAP / 2), grow(boxes[j], GROUP_GAP / 2))) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  pens.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });
  for (const idx of groups.values()) {
    const ids = idx.map(i => pens[i].id).sort();
    const rect = idx.map(i => boxes[i]).reduce(union);
    covers.push({ id: 'p:' + ids[0], kind: 'pen', strokeIds: ids, rect: grow(rect, PAD) });
  }
  return covers;
}

/** タップした場所の覆い。マーカーは塗った形の上だけ、ペンは矩形の中 */
export function coverAt(covers: Cover[], pt: { x: number; y: number }, strokes?: Stroke[]): Cover | undefined {
  const inRect = (r: Rect) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
  return [...covers].reverse().find(c => {
    if (!inRect(c.rect)) return false;
    if (c.kind === 'pen' || !strokes) return true;
    const s = strokes.find(x => x.id === c.strokeIds[0]);
    return !s || strokeHit(s, pt, PAD);
  });
}
