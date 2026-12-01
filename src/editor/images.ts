// 貼り付けた画像：置き方・大きさ・当たり判定（画面は image-layer.ts）
import type { Page, PageImage } from '../model/types';
import { newId } from '../model/ids';

/** 画像の一番小さい幅（pt） */
export const MIN_IMAGE = 40;
/** 動かしても、ページにこれだけは残す（pt） */
const KEEP = 30;

/** 新しく貼る画像の位置と大きさ。大きい画像はページ幅の6割、縦長はページの高さの9割に収める */
export function placeImage(imageId: string, naturalW: number, naturalH: number, page: Page, center: { x: number; y: number }): PageImage {
  const ratio = naturalW / naturalH;
  let w = Math.min(naturalW, page.width * 0.6);
  let h = w / ratio;
  if (h > page.height * 0.9) { h = page.height * 0.9; w = h * ratio; }
  const x = Math.min(Math.max(0, center.x - w / 2), page.width - w);
  const y = Math.min(Math.max(0, center.y - h / 2), page.height - h);
  return { id: newId(), imageId, x, y, w, h };
}

/** 幅を変える（縦横比はそのまま） */
export function resizeImage(im: PageImage, w: number): PageImage {
  const ratio = im.w / im.h;
  const nw = Math.max(MIN_IMAGE, w);
  return { ...im, w: nw, h: nw / ratio };
}

/** 動かす。ページの外へ行きすぎないようにする */
export function moveImage(im: PageImage, x: number, y: number, page: Page): PageImage {
  return {
    ...im,
    x: Math.min(Math.max(x, KEEP - im.w), page.width - KEEP),
    y: Math.min(Math.max(y, KEEP - im.h), page.height - KEEP),
  };
}

/** その点にある、いちばん上の画像 */
export function imageAt(list: PageImage[], pt: { x: number; y: number }): PageImage | undefined {
  return [...list].reverse().find(im => pt.x >= im.x && pt.x <= im.x + im.w && pt.y >= im.y && pt.y <= im.y + im.h);
}
