import { describe, it, expect } from 'vitest';
import { newTextBox, updateBox, removeBox, splitToFit, TEXT_PT, PAGE_MARGIN } from '../../src/editor/texts';
import type { TextBox } from '../../src/model/types';

describe('text boxes', () => {
  it('a new box starts at the tap, medium ink, and fits inside the page', () => {
    const b = newTextBox(100, 200, 595);
    expect(b).toMatchObject({ x: 100, y: 200, text: '', size: 'm', bold: false });
    expect(b.x + b.w).toBeLessThanOrEqual(595 - PAGE_MARGIN);
    const edge = newTextBox(560, 10, 595);
    expect(edge.x + edge.w).toBeLessThanOrEqual(595 - PAGE_MARGIN);
    expect(edge.w).toBeGreaterThanOrEqual(80);
  });
  it('sizes are 10 / 13 / 18 pt', () => {
    expect(TEXT_PT).toEqual({ s: 10, m: 13, l: 18 });
  });
  it('updates and removes without changing the original arrays', () => {
    const a: TextBox[] = [newTextBox(10, 10, 595), newTextBox(10, 100, 595)];
    const before = JSON.stringify(a);
    const u = updateBox(a, a[0].id, { text: 'こんにちは', bold: true });
    expect(u[0]).toMatchObject({ text: 'こんにちは', bold: true });
    expect(u[1]).toBe(a[1]);
    expect(removeBox(a, a[1].id)).toHaveLength(1);
    expect(JSON.stringify(a)).toBe(before);
  });
  it('splitToFit finds how much text fits, preferring a line break', () => {
    const fits = (s: string) => s.length <= 10;
    expect(splitToFit('0123456789abcdef', fits)).toBe(10);
    expect(splitToFit('0123\n56789abc', fits)).toBe(5);  // 改行の直後で切る
    expect(splitToFit('short', fits)).toBe(5);
    expect(splitToFit('xxxx', () => false)).toBe(0);
  });
});
