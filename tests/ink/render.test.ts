import { describe, it, expect } from 'vitest';
import { drawPage, drawBackground, COVER_COLOR } from '../../src/ink/render';
import { memoCovers } from '../../src/ink/memo';
import type { Page } from '../../src/model/types';

function mockCtx() {
  const calls: { op: string; fillStyle: unknown; alpha: number }[] = [];
  const ctx: Record<string, unknown> = { fillStyle: '', strokeStyle: '', globalAlpha: 1, lineWidth: 1 };
  for (const m of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'closePath', 'fill', 'stroke', 'fillRect', 'clearRect', 'setTransform', 'scale', 'arc', 'roundRect', 'rect']) {
    ctx[m] = () => calls.push({ op: m, fillStyle: ctx.fillStyle, alpha: ctx.globalAlpha as number });
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('drawPage', () => {
  it('drawPage draws highlighter before pen', () => {
    const pts = [{ x: 10, y: 10, p: 0.5 }, { x: 50, y: 10, p: 0.5 }, { x: 90, y: 12, p: 0.5 }];
    const page: Page = {
      id: 'p', source: { type: 'blank' }, width: 595, height: 842,
      strokes: [
        { id: 'pen', tool: 'pen', color: '#111111', size: 2.5, points: pts },
        { id: 'hl', tool: 'highlighter', color: '#F2D35B', size: 14, points: pts },
      ],
    };
    const { ctx, calls } = mockCtx();
    drawPage(ctx, page, 'ruled', 1);
    const fills = calls.filter(c => c.op === 'fill');
    const hl = fills.findIndex(c => c.fillStyle === '#F2D35B');
    const pen = fills.findIndex(c => c.fillStyle === '#111111');
    expect(hl).toBeGreaterThanOrEqual(0);
    expect(pen).toBeGreaterThan(hl);
    expect(fills[hl].alpha).toBeCloseTo(0.35);
  });

  it('with the sheet on, covers hide memo ink but ordinary pen stays on top; revealed covers are skipped', () => {
    const pts = [{ x: 10, y: 10, p: 0.5 }, { x: 50, y: 10, p: 0.5 }];
    const page: Page = {
      id: 'p', source: { type: 'blank' }, width: 595, height: 842,
      strokes: [
        { id: 'pen', tool: 'pen', color: '#111111', size: 2.5, points: pts },
        { id: 'memo', tool: 'pen', color: '#E8742A', size: 2.5, points: pts, memo: true },
        { id: 'mk', tool: 'highlighter', color: '#4CC38A', size: 14, points: pts.map(p => ({ ...p, y: 200 })), memo: true },
      ],
    };
    const covers = memoCovers(page.strokes);
    const { ctx, calls } = mockCtx();
    drawPage(ctx, page, 'plain', 1, { covers, revealed: new Set() });
    const fills = calls.filter(c => c.op === 'fill' || c.op === 'fillRect');
    const memo = fills.findIndex(c => c.fillStyle === '#E8742A');
    const cover = fills.findIndex(c => c.fillStyle === COVER_COLOR);
    const pen = fills.findIndex(c => c.fillStyle === '#111111');
    expect(memo).toBeGreaterThanOrEqual(0);
    expect(cover).toBeGreaterThan(memo);
    expect(pen).toBeGreaterThan(cover);
    expect(fills.filter(c => c.fillStyle === COVER_COLOR)).toHaveLength(2);

    const again = mockCtx();
    drawPage(again.ctx, page, 'plain', 1, { covers, revealed: new Set(covers.map(c => c.id)) });
    expect(again.calls.filter(c => (c.op === 'fill' || c.op === 'fillRect') && c.fillStyle === COVER_COLOR)).toHaveLength(0);
  });

  it('with no background, the ink layer does not paint the paper (so images below stay visible)', () => {
    const page: Page = { id: 'p', source: { type: 'blank' }, width: 595, height: 842, strokes: [] };
    const { ctx, calls } = mockCtx();
    drawPage(ctx, page, null, 1);
    expect(calls.filter(c => c.op === 'fillRect')).toHaveLength(0);
    const bg = mockCtx();
    drawBackground(bg.ctx, page, 'ruled');
    expect(bg.calls.some(c => c.op === 'fillRect')).toBe(true);
  });
});
