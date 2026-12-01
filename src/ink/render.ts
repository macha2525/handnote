import type { Background, Page, Stroke } from '../model/types';
import type { Cover } from './memo';
import { strokeOutline } from './geometry';
import { PAPER, RULE } from '../model/colors';

const RULED_PT = 22.7; // 8mm
const GRID_PT = 14.2;  // 5mm
export const HIGHLIGHTER_ALPHA = 0.35;
/** 赤シートの覆いの色（紙より少し濃い灰色） */
export const COVER_COLOR = '#CDD3DE';

/** 紙と罫線（白紙ページ）。PDF のページは何もしない */
export function drawBackground(ctx: CanvasRenderingContext2D, page: Page, bg: Background): void {
  if (page.source.type === 'pdf') return; // PDFは下のキャンバスに描かれている
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, page.width, page.height);
  if (bg === 'plain') return;
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  const step = bg === 'ruled' ? RULED_PT : GRID_PT;
  for (let y = step; y < page.height; y += step) { ctx.moveTo(0, y); ctx.lineTo(page.width, y); }
  if (bg === 'grid') for (let x = step; x < page.width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, page.height); }
  ctx.stroke();
}

export function fillStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, alpha?: number): void {
  const pts = strokeOutline(stroke);
  if (pts.length < 2) return;
  ctx.save();
  ctx.globalAlpha = alpha ?? (stroke.tool === 'highlighter' ? HIGHLIGHTER_ALPHA : 1);
  ctx.fillStyle = stroke.color;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** 赤シートの覆いを1つ描く。マーカーは塗った形どおり、ペンは角の丸い四角 */
function drawCover(ctx: CanvasRenderingContext2D, c: Cover, strokes: Stroke[]): void {
  ctx.save();
  ctx.fillStyle = COVER_COLOR;
  if (c.kind === 'marker') {
    const s = strokes.find(x => x.id === c.strokeIds[0]);
    if (s) {
      // 線より少し太く塗りつぶして、下の字がはみ出さないようにする
      fillStroke(ctx, { ...s, color: COVER_COLOR, size: s.size + 6 }, 1);
    }
  } else {
    const { x, y, w, h } = c.rect;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, 3); else ctx.rect(x, y, w, h);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * 背景→蛍光ペン→ペンの順で描く。ctx はページ座標×scale で描く。
 * sheet（赤シートがオン）のときは、蛍光ペン→暗記ペン→覆い→ふつうのペンの順。ふつうの線は覆いの上に出る
 */
export function drawPage(
  ctx: CanvasRenderingContext2D, page: Page, background: Background | null, scale: number,
  sheet?: { covers: Cover[]; revealed: Set<string> },
): void {
  ctx.save();
  ctx.scale(scale, scale);
  // background が null のときは紙を描かない（紙は一番下の層に描き、その上に画像を置くため）
  if (background) drawBackground(ctx, page, background);
  for (const s of page.strokes) if (s.tool === 'highlighter') fillStroke(ctx, s);
  if (!sheet) {
    for (const s of page.strokes) if (s.tool !== 'highlighter') fillStroke(ctx, s);
  } else {
    for (const s of page.strokes) if (s.tool !== 'highlighter' && s.memo) fillStroke(ctx, s);
    for (const c of sheet.covers) if (!sheet.revealed.has(c.id)) drawCover(ctx, c, page.strokes);
    for (const s of page.strokes) if (s.tool !== 'highlighter' && !s.memo) fillStroke(ctx, s);
  }
  ctx.restore();
}
