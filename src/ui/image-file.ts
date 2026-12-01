// 貼り付ける画像の下ごしらえ：大きすぎるものだけ、見た目が変わらない程度に縮める
const MAX_SIDE = 2400;
const MAX_BYTES = 2 * 1024 * 1024;

export interface PreparedImage { blob: Blob; width: number; height: number; }

async function decode(blob: Blob): Promise<{ img: CanvasImageSource; width: number; height: number; close(): void }> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    return { img: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  }
  const url = URL.createObjectURL(blob);
  const el = new Image();
  el.src = url;
  await el.decode();
  return { img: el, width: el.naturalWidth, height: el.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

/** 画像として読めないときは Error（文言はそのまま画面に出せる） */
export async function prepareImage(blob: Blob): Promise<PreparedImage> {
  let d;
  try {
    d = await decode(blob);
  } catch {
    throw new Error('この画像は読み込めません。PNG か JPEG の画像を選んでください');
  }
  try {
    const long = Math.max(d.width, d.height);
    if (long <= MAX_SIDE && blob.size <= MAX_BYTES) return { blob, width: d.width, height: d.height };
    const k = Math.min(1, MAX_SIDE / long);
    const w = Math.round(d.width * k), h = Math.round(d.height * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff'; // 透明な部分は白にする（JPEG は透明を持てない）
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(d.img, 0, 0, w, h);
    const out = await new Promise<Blob | null>(res => c.toBlob(res, 'image/jpeg', 0.9));
    c.width = 0; c.height = 0;
    if (!out) return { blob, width: d.width, height: d.height };
    return { blob: out, width: w, height: h };
  } finally {
    d.close();
  }
}
