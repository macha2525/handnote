import { describe, it, expect } from 'vitest';
import { placeImage, resizeImage, moveImage, imageAt, MIN_IMAGE } from '../../src/editor/images';
import type { Page } from '../../src/model/types';

const page: Page = { id: 'p', source: { type: 'blank' }, width: 600, height: 800, strokes: [] };

describe('page images', () => {
  it('places a big image at 60% of the page width, centered on the given point, keeping its ratio', () => {
    const im = placeImage('img', 2000, 1000, page, { x: 300, y: 400 });
    expect(im.w).toBeCloseTo(360);
    expect(im.h).toBeCloseTo(180);
    expect(im.x + im.w / 2).toBeCloseTo(300);
    expect(im.y + im.h / 2).toBeCloseTo(400);
    expect(im.imageId).toBe('img');
  });
  it('keeps a small image at its own size and inside the page', () => {
    const im = placeImage('img', 100, 50, page, { x: 590, y: 5 });
    expect(im.w).toBe(100);
    expect(im.x + im.w).toBeLessThanOrEqual(600);
    expect(im.y).toBeGreaterThanOrEqual(0);
  });
  it('fits a very tall image inside the page height', () => {
    const im = placeImage('img', 500, 5000, page, { x: 300, y: 400 });
    expect(im.h).toBeLessThanOrEqual(800 * 0.9);
    expect(im.w / im.h).toBeCloseTo(0.1);
  });
  it('resizing keeps the ratio and a minimum size', () => {
    const im = placeImage('img', 400, 200, page, { x: 300, y: 400 });
    const big = resizeImage(im, im.w + 100);
    expect(big.w / big.h).toBeCloseTo(2);
    const tiny = resizeImage(im, 1);
    expect(tiny.w).toBe(MIN_IMAGE);
    expect(tiny.w / tiny.h).toBeCloseTo(2);
  });
  it('moving keeps at least part of the image on the page', () => {
    const im = placeImage('img', 400, 200, page, { x: 300, y: 400 });
    const off = moveImage(im, 5000, 5000, page);
    expect(off.x).toBeLessThan(600);
    expect(off.y).toBeLessThan(800);
  });
  it('finds the topmost image under a point', () => {
    const a = { ...placeImage('a', 200, 200, page, { x: 200, y: 200 }), id: 'A' };
    const b = { ...placeImage('b', 200, 200, page, { x: 250, y: 250 }), id: 'B' };
    expect(imageAt([a, b], { x: 240, y: 240 })?.id).toBe('B');
    expect(imageAt([a, b], { x: 120, y: 120 })?.id).toBe('A');
    expect(imageAt([a, b], { x: 590, y: 790 })).toBeUndefined();
  });
});
