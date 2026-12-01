import { describe, it, expect } from 'vitest';
import { memoCovers, coverAt } from '../../src/ink/memo';
import type { Stroke } from '../../src/model/types';

const pen = (id: string, x: number, y: number, w = 10, memo = true): Stroke => ({
  id, tool: 'pen', color: '#E8742A', size: 2, memo: memo || undefined,
  points: [{ x, y, p: 0.5 }, { x: x + w, y: y + 8, p: 0.5 }],
});
const marker = (id: string, x: number, y: number): Stroke => ({
  id, tool: 'highlighter', color: '#4CC38A', size: 14, memo: true,
  points: [{ x, y, p: 0.5 }, { x: x + 80, y, p: 0.5 }],
});

describe('memoCovers', () => {
  it('ignores ordinary strokes', () => {
    expect(memoCovers([pen('a', 0, 0, 10, false)])).toEqual([]);
  });
  it('groups memo pen strokes written close together into one cover', () => {
    const covers = memoCovers([pen('a', 0, 0), pen('b', 13, 0), pen('c', 26, 2)]);
    expect(covers).toHaveLength(1);
    expect(covers[0].kind).toBe('pen');
    expect(covers[0].strokeIds.sort()).toEqual(['a', 'b', 'c']);
    expect(covers[0].rect.x).toBeLessThanOrEqual(0);
    expect(covers[0].rect.x + covers[0].rect.w).toBeGreaterThanOrEqual(36);
  });
  it('keeps far-apart words as separate covers', () => {
    const covers = memoCovers([pen('a', 0, 0), pen('b', 200, 0), pen('c', 0, 100)]);
    expect(covers).toHaveLength(3);
  });
  it('gives each memo marker its own cover, and ids stay the same between calls', () => {
    const strokes = [marker('m1', 0, 50), marker('m2', 0, 52), pen('a', 0, 200)];
    const c1 = memoCovers(strokes), c2 = memoCovers(strokes);
    expect(c1.filter(c => c.kind === 'marker')).toHaveLength(2);
    expect(c1.map(c => c.id)).toEqual(c2.map(c => c.id));
  });
  it('finds the cover under a tap, or none', () => {
    const covers = memoCovers([pen('a', 0, 0), marker('m1', 0, 100)]);
    expect(coverAt(covers, { x: 5, y: 4 })?.strokeIds).toEqual(['a']);
    expect(coverAt(covers, { x: 40, y: 100 })?.kind).toBe('marker');
    expect(coverAt(covers, { x: 300, y: 300 })).toBeUndefined();
  });
});
