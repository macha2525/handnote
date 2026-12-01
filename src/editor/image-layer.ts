// 貼った画像の画面：ページ1枚ぶんの画像の層（紙の上、手書きの下）
import type { Page, PageImage } from '../model/types';
import { getImage } from '../storage/db';
import { moveImage, resizeImage } from './images';

export interface ImageLayer {
  el: HTMLDivElement;
  render(): void;
  select(id: string | null): void;
  selected(): string | null;
  destroy(): void;
}

export interface ImageLayerOptions {
  page(): Page | undefined;
  scale(): number;
  /** 「文字と画像」の道具のとき true（そのときだけ選んだり動かしたりできる） */
  active(): boolean;
  /** 画像の配列を差し替える。record があれば「元に戻す」の1手にする */
  setImages(next: PageImage[], record: { before: PageImage[] } | null): void;
}

const same = (a: PageImage[], b: PageImage[]) => JSON.stringify(a) === JSON.stringify(b);

export function createImageLayer(o: ImageLayerOptions): ImageLayer {
  const el = document.createElement('div');
  el.className = 'layer images';
  const nodes = new Map<string, { box: HTMLDivElement; img: HTMLImageElement }>();
  const urls = new Map<string, string>(); // imageId → 表示用の URL
  const list = () => o.page()?.images ?? [];
  let selectedId: string | null = null;

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'tb-btn pen-delete image-delete glass';
  del.textContent = '削除';
  del.setAttribute('aria-label', 'この画像を削除');
  del.addEventListener('click', () => {
    if (!selectedId) return;
    const before = list();
    o.setImages(before.filter(im => im.id !== selectedId), { before });
    selectedId = null;
    render();
  });
  el.append(del);

  async function load(imageId: string, img: HTMLImageElement) {
    if (!urls.has(imageId)) {
      const blob = await getImage(imageId);
      if (!blob) return;
      if (!urls.has(imageId)) urls.set(imageId, URL.createObjectURL(blob));
    }
    img.src = urls.get(imageId)!;
  }

  function make(im: PageImage) {
    const box = document.createElement('div');
    box.className = 'pimg';
    const img = document.createElement('img');
    img.alt = '貼り付けた画像';
    img.draggable = false;
    box.append(img);
    for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
      const h = document.createElement('div');
      h.className = `pimg-handle ${corner}`;
      h.setAttribute('aria-hidden', 'true');
      box.append(h);
      drag(h, im.id, (start, dx) => {
        // 右側のつまみは右へ、左側のつまみは左へ引くと大きくなる
        const grow = corner.endsWith('e') ? dx : -dx;
        const r = resizeImage(start, start.w + grow);
        return {
          ...r,
          x: corner.endsWith('w') ? start.x + start.w - r.w : start.x,
          y: corner.startsWith('n') ? start.y + start.h - r.h : start.y,
        };
      });
    }
    drag(box, im.id, (start, dx, dy) => moveImage(start, start.x + dx, start.y + dy, o.page()!), true);
    el.append(box);
    void load(im.imageId, img);
    const n = { box, img };
    nodes.set(im.id, n);
    return n;
  }

  /** ドラッグ：触れたら選ぶ。動いたら、離したときに1手 */
  function drag(handle: HTMLElement, id: string, apply: (start: PageImage, dx: number, dy: number) => PageImage, isBody = false) {
    handle.addEventListener('pointerdown', e => {
      if (!o.active() || !o.page()) return;
      if (isBody && e.target !== handle && !(e.target as HTMLElement).matches('img')) return;
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      selectedId = id;
      render();
      const before = list();
      const start = before.find(im => im.id === id);
      if (!start) return;
      const s = o.scale();
      const x0 = e.clientX, y0 = e.clientY;
      const move = (m: PointerEvent) => {
        o.setImages(before.map(im => (im.id === id ? apply(start, (m.clientX - x0) / s, (m.clientY - y0) / s) : im)), null);
        render();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        if (!same(before, list())) o.setImages(list(), { before });
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  function render() {
    if (!o.page()) return;
    const s = o.scale();
    const active = o.active();
    el.classList.toggle('is-active', active);
    if (!active) selectedId = null;
    const items = list();
    for (const [id, n] of nodes) if (!items.some(im => im.id === id)) { n.box.remove(); nodes.delete(id); }
    for (const im of items) {
      const n = nodes.get(im.id) ?? make(im);
      Object.assign(n.box.style, { left: `${im.x * s}px`, top: `${im.y * s}px`, width: `${im.w * s}px`, height: `${im.h * s}px` });
      n.box.classList.toggle('is-selected', im.id === selectedId);
    }
    const sel = items.find(im => im.id === selectedId);
    del.hidden = !sel;
    if (sel) {
      del.style.left = `${sel.x * s}px`;
      del.style.top = `${(sel.y + sel.h) * s + 10}px`;
    }
  }

  render();
  return {
    el, render,
    select(id) { selectedId = id; render(); },
    selected: () => selectedId,
    destroy() {
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear(); nodes.clear(); el.remove();
    },
  };
}
