import type { Note, Page, Stroke, StrokePoint, TextBox } from '../model/types';
import { A4 } from '../model/types';
import { newId } from '../model/ids';
import { deleteImage, getNote, getPdf, putImage, saveNote } from '../storage/db';
import { noteChanged } from '../shelf/folder-link';
import { openPdf, insertBlankPageAfter, visiblePageRange, type PdfDoc } from '../pdf/pdf-doc';
import { History, type InkOp } from '../ink/history';
import { attachInkInput, type InputState } from '../ink/input';
import { drawBackground, drawPage, fillStroke } from '../ink/render';
import { createImageLayer, type ImageLayer } from './image-layer';
import { placeImage } from './images';
import { prepareImage } from '../ui/image-file';
import { createTextLayer, type TextLayer } from './text-layer';
import { newTextBox, PAGE_MARGIN, updateBox } from './texts';
import { coverAt, memoCovers } from '../ink/memo';
import { MEMO_MARKER_COLOR, MEMO_PEN_COLOR } from './pens';
import { eraseAt, erasePartAt } from '../ink/eraser';
import { createAutosave } from './autosave';
import { TapGesture, type TapTouch } from './tap-gesture';
import { askTitle } from '../shelf/shelf';
import { createToolbar, ERASER_RADIUS } from './toolbar';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const PAGE_GAP = 16;
/** iPadのSafariはキャンバス1枚の画素数に上限があるので、これを超えないよう解像度を落とす */
const MAX_CANVAS_PIXELS = 6_000_000;

export interface EditorOptions {
  onBack(): void;
  onImportPdf(file: File, note: Note): void;
  /** PDFページなど、線の下に描くもの。Task 5 で使う */
  underlay?: {
    render(page: Page, canvas: HTMLCanvasElement, scale: number): Promise<void>;
  };
  /** 描くページを絞る。既定はすべてのページ */
  visibleRange?(scrollTop: number, viewportH: number, tops: number[], heights: number[]): [number, number];
  /** ページを足す位置の決め方（既定は末尾） */
  addPage?(note: Note, currentIndex: number): Note;
}

interface PageView {
  el: HTMLDivElement;
  under: HTMLCanvasElement | null;
  ink: HTMLCanvasElement | null;
  text: TextLayer | null;
  images: ImageLayer | null;
  detach: (() => void) | null;
}

function pixelScale(page: Page, scale: number): number {
  const dpr = window.devicePixelRatio || 1;
  const want = scale * dpr;
  const cap = Math.sqrt(MAX_CANVAS_PIXELS / (page.width * page.height));
  return Math.min(want, cap);
}

function sizeCanvas(c: HTMLCanvasElement, page: Page, ps: number) {
  c.width = Math.max(1, Math.round(page.width * ps));
  c.height = Math.max(1, Math.round(page.height * ps));
}

export async function openEditor(root: HTMLElement, noteId: string, opts: EditorOptions): Promise<() => Promise<void>> {
  const loaded = await getNote(noteId);
  if (!loaded) throw new Error('ノートが見つかりません');
  const note: Note = loaded;

  // PDFノート：PDFは下のキャンバスに、線は上の透明キャンバスに描く
  let pdf: PdfDoc | null = null;
  if (note.pdfId) {
    const blob = await getPdf(note.pdfId);
    if (blob) pdf = await openPdf(blob, { sizes: false });
  }
  const underlay = opts.underlay ?? (pdf ? {
    render: (page: Page, c: HTMLCanvasElement, s: number) =>
      page.source.type === 'pdf' ? pdf!.renderPage(page.source.pdfPage, c, s) : Promise.resolve(),
  } : undefined);
  const visibleRange = opts.visibleRange ?? visiblePageRange;
  const addPageAt = opts.addPage ?? ((n: Note, i: number) => insertBlankPageAfter(n, i));

  root.replaceChildren();
  root.className = 'screen editor';

  const history = new History();
  const opPage = new WeakMap<InkOp, string>();
  const inputState: InputState = { penSeen: false };
  const autosave = createAutosave(saveNote);

  const banner = document.createElement('div');
  banner.className = 'save-error';
  banner.setAttribute('role', 'alert');
  banner.hidden = true;
  autosave.onError(e => {
    banner.textContent = e.name === 'StorageFullError'
      ? '保存できませんでした。iPadの空き容量を確認してください'
      : '保存できませんでした。もう一度書くと保存し直します';
    banner.hidden = false;
  });
  autosave.onSaved(() => {
    banner.hidden = true;
    void noteChanged(note.id); // PC でフォルダにつないでいれば、少し後にフォルダへも書く
  });

  const toolbar = createToolbar({
    title: note.title,
    onBack: opts.onBack,
    onUndo: () => step('undo'),
    onRedo: () => step('redo'),
    onAddPage: () => addPage(),
    onImportPdf: f => opts.onImportPdf(f, note),
    onSheet: () => { revealed.clear(); redrawInk(); renderTexts(); },
    onPasteImage: () => void pasteFromClipboard(),
    onPickImage: f => void insertImage(f),
    onToolChange: () => renderTexts(),
    onRevealAll: () => {
      for (const p of note.pages) for (const c of memoCovers(p.strokes)) revealed.add(c.id);
      redrawInk();
    },
    onHideAll: () => { revealed.clear(); redrawInk(); },
    onRename: async () => {
      const t = await askTitle(root, { title: 'ノートの名前を変える', label: '名前', value: note.title });
      if (!t || t === note.title) return;
      note.title = t;
      toolbar.setTitle(t);
      changed();
    },
  });

  const scroller = document.createElement('div');
  scroller.className = 'pages';
  const inner = document.createElement('div');
  inner.className = 'pages-inner';
  scroller.append(inner);
  root.append(toolbar.el, banner, scroller);

  let zoom = 1;
  let views: PageView[] = [];
  let tops: number[] = [];
  let heights: number[] = [];

  const fitScale = () => {
    const maxW = Math.max(...note.pages.map(p => p.width), A4.width);
    return Math.max(0.1, (scroller.clientWidth - PAGE_GAP * 2) / maxW);
  };
  const scale = () => fitScale() * zoom;

  function changed() {
    note.updatedAt = Date.now();
    autosave.schedule(note);
    toolbar.setHistory(history.canUndo(), history.canRedo());
  }

  // ---- ページの配置 ----
  function layout() {
    const s = scale();
    // 1枚目の上には、紙の上に浮かぶ道具バーのぶんの余白がある（CSS で決める）
    let y = views[0] ? views[0].el.offsetTop : PAGE_GAP;
    tops = []; heights = [];
    note.pages.forEach((p, i) => {
      const v = views[i];
      v.el.style.width = `${p.width * s}px`;
      v.el.style.height = `${p.height * s}px`;
      tops.push(y);
      heights.push(p.height * s);
      y += p.height * s + PAGE_GAP;
    });
  }

  function buildViews() {
    for (const v of views) unmount(v);
    inner.replaceChildren();
    views = note.pages.map(() => {
      const el = document.createElement('div');
      el.className = 'page';
      // ページのタップ：赤シートならめくる。「文字と画像」なら、外す・画像を選ぶ・文字の箱を作るのどれか
      el.addEventListener('pointerdown', () => { busyAtDown = isBusy(); }, true);
      el.addEventListener('click', e => tapPage(el, e));
      inner.append(el);
      return { el, under: null, ink: null, text: null, images: null, detach: null };
    });
    layout();
  }

  function unmount(v: PageView) {
    v.detach?.();
    v.detach = null;
    v.text?.destroy();
    v.text = null;
    v.images?.destroy();
    v.images = null;
    // iPadのSafariはキャンバスの画素を早く手放さないとメモリが足りなくなる
    for (const c of [v.under, v.ink]) if (c) { c.width = 0; c.height = 0; c.remove(); }
    v.under = null; v.ink = null;
  }

  function drawInk(i: number) {
    const v = views[i], page = note.pages[i];
    if (!v.ink) return;
    const ps = pixelScale(page, scale());
    sizeCanvas(v.ink, page, ps);
    const ctx = v.ink.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, v.ink.width, v.ink.height);
    // 紙と罫線は一番下の層に描く（画像がその上に来るように）。ここでは線と赤シートの覆いだけ
    drawPage(ctx, page, null, ps, toolbar.state.sheet ? { covers: memoCovers(page.strokes), revealed } : undefined);
  }

  function drawUnder(i: number) {
    const v = views[i], page = note.pages[i];
    if (!v.under) return;
    const ps = pixelScale(page, scale());
    if (page.source.type === 'pdf') {
      underlay?.render(page, v.under, ps).catch(() => { /* 範囲外で破棄された等 */ });
      return;
    }
    // 白紙ページ：紙と罫線
    sizeCanvas(v.under, page, ps);
    const ctx = v.under.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(ps, ps);
    drawBackground(ctx, page, note.background);
  }

  function mount(i: number) {
    const v = views[i];
    if (v.ink) return;
    const page = note.pages[i];
    // 層：紙（またはPDF） → 画像 → 手書き → 文字の箱
    if (page.source.type === 'blank' || underlay) {
      v.under = document.createElement('canvas');
      v.under.className = 'layer under';
      v.el.append(v.under);
      drawUnder(i);
    }
    v.images = makeImageLayer(v);
    v.el.append(v.images.el);
    v.ink = document.createElement('canvas');
    v.ink.className = 'layer ink';
    v.el.append(v.ink);
    // 文字の箱は透明なので線は透けて見え、ペンの道具のときは操作を下に通すので文字の上にも書ける
    v.text = makeTextLayer(v);
    v.el.append(v.text.el);
    drawInk(i);
    v.detach = attachPageInput(i);
  }

  let rangeFrame = 0;
  function refreshRange() {
    cancelAnimationFrame(rangeFrame);
    rangeFrame = requestAnimationFrame(() => {
      const [a, b] = visibleRange(scroller.scrollTop, scroller.clientHeight, tops, heights);
      views.forEach((v, i) => { if (i < a || i > b) unmount(v); });
      for (let i = a; i <= b && i < views.length; i++) mount(i);
    });
  }

  // ---- 赤シート：めくった覆い（画面だけの状態。保存しない） ----
  const revealed = new Set<string>();
  function reveal(el: HTMLElement, e: MouseEvent) {
    if (!toolbar.state.sheet) return;
    const i = views.findIndex(v => v.el === el);
    if (i < 0) return;
    const r = el.getBoundingClientRect();
    const s = scale();
    const page = note.pages[i];
    const c = coverAt(memoCovers(page.strokes), { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s }, page.strokes);
    if (!c) return;
    if (revealed.has(c.id)) revealed.delete(c.id); else revealed.add(c.id);
    drawInk(i);
  }
  const redrawInk = () => views.forEach((v, i) => { if (v.ink) drawInk(i); });
  const renderTexts = () => views.forEach(v => {
    if (v.text) { if (toolbar.state.tool !== 'text') v.text.blur(); v.text.render(); }
    v.images?.render();
    v.el.classList.toggle('is-arranging', toolbar.state.tool === 'text' && !toolbar.state.sheet);
  });

  // ---- ページのタップ（文字と画像） ----
  let busyAtDown = false;
  /** 文字を入力中か、画像を選んでいるか */
  const isBusy = () => views.some(v => v.text?.isEditing() || v.images?.selected());
  function tapPage(el: HTMLElement, e: MouseEvent) {
    if (toolbar.state.sheet) { reveal(el, e); return; }
    if (toolbar.state.tool !== 'text') return;
    const v = views.find(x => x.el === el);
    if (!v?.text) return;
    const t = e.target as HTMLElement;
    if (t.closest('.tbox, .text-bar, .pimg, .image-delete')) return; // 箱や画像は自分で受ける
    // 入力中・選択中に何もない所をタップしたら、外すだけ
    if (busyAtDown || isBusy()) {
      busyAtDown = false;
      for (const x of views) { x.text?.blur(); x.images?.select(null); }
      return;
    }
    v.text.createAt(e.clientX, e.clientY);
  }

  // ---- 画像 ----
  function makeImageLayer(v: PageView): ImageLayer {
    const pageId = note.pages[views.indexOf(v)].id;
    const page = () => note.pages.find(p => p.id === pageId);
    return createImageLayer({
      page, scale,
      active: () => toolbar.state.tool === 'text' && !toolbar.state.sheet,
      setImages(next, record) {
        const pg = page();
        if (!pg) return;
        pg.images = next;
        if (record) {
          const op: InkOp = { kind: 'images', before: record.before, after: next };
          history.push(op); opPage.set(op, pg.id);
        }
        changed();
      },
    });
  }
  /** この画面で貼った画像。閉じるときに、ページに残っていないもの（消した・取り消した）を片付ける */
  const addedImages = new Set<string>();
  /** 画像を、見ているページの真ん中に貼る */
  async function insertImage(blob: Blob) {
    let prepared;
    try {
      prepared = await prepareImage(blob);
    } catch (e) {
      showToast((e as Error).message);
      return;
    }
    let imageId: string;
    try {
      imageId = await putImage(prepared.blob);
      addedImages.add(imageId);
    } catch (e) {
      showToast((e as Error).message);
      return;
    }
    const i = currentIndex();
    const page = note.pages[i];
    const s = scale();
    const midY = (scroller.scrollTop + scroller.clientHeight / 2 - tops[i]) / s;
    const item = placeImage(imageId, prepared.width, prepared.height, page,
      { x: page.width / 2, y: Math.min(Math.max(midY, 0), page.height) });
    const before = page.images ?? [];
    page.images = [...before, item];
    const op: InkOp = { kind: 'images', before, after: page.images };
    history.push(op); opPage.set(op, page.id);
    changed();
    toolbar.select('text');
    mount(i);
    views[i].images?.render();
    views[i].images?.select(item.id);
    showToast('画像を貼りました');
  }
  async function pasteFromClipboard() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (type) { await insertImage(await it.getType(type)); return; }
      }
      showToast('コピーした画像がありません');
    } catch {
      showToast('コピーした画像を読み込めませんでした');
    }
  }
  // PC：Ctrl+V。画像が入っているときだけ受ける（文字の貼り付けはそのまま）
  const onPaste = (e: ClipboardEvent) => {
    const file = Array.from(e.clipboardData?.files ?? []).find(f => f.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    void insertImage(file);
  };
  document.addEventListener('paste', onPaste);

  // ---- 文字の箱 ----
  function makeTextLayer(v: PageView): TextLayer {
    // ページは id で探す（ページを足すと並び順が変わるため）
    const pageId = note.pages[views.indexOf(v)].id;
    const index = () => note.pages.findIndex(p => p.id === pageId);
    return createTextLayer({
      page: () => note.pages[index()],
      scale,
      active: () => toolbar.state.tool === 'text' && !toolbar.state.sheet,
      setTexts(next, record) {
        const page = note.pages[index()];
        if (!page) return;
        page.texts = next;
        if (record) {
          const op: InkOp = { kind: 'texts', before: record.before, after: next };
          history.push(op); opPage.set(op, page.id);
        }
        changed();
      },
      overflow: (box, rest, caretAt) => spill(index(), box, rest, caretAt),
    });
  }
  /** はみ出した文字を次のページの一番上の箱へ。次のページが無ければ足す */
  function spill(i: number, box: TextBox, rest: string, caretAt: number | null) {
    if (i < 0) return;
    let added = false;
    if (i + 1 >= note.pages.length) { note.pages = insertBlankPageAfter(note, i).pages; added = true; }
    const next = note.pages[i + 1];
    const list = next.texts ?? [];
    const cont = list.find(b => b.from === box.id);
    let id: string;
    if (cont) {
      next.texts = updateBox(list, cont.id, { text: rest + cont.text });
      id = cont.id;
    } else {
      const nb = { ...newTextBox(box.x, PAGE_MARGIN, next.width), w: box.w, size: box.size, color: box.color, bold: box.bold, from: box.id, text: rest };
      next.texts = [...list, nb];
      id = nb.id;
    }
    changed();
    if (added) buildViews();
    // 次のページをすぐ用意する（待つと、その間に打った文字が前の箱に入ってしまう）
    mount(i + 1);
    const t = views[i + 1].text!;
    t.render();
    if (caretAt !== null) {
      views[i].text?.blur();
      scroller.scrollTop = tops[i + 1] - PAGE_GAP - 60;
      refreshRange();
      t.focus(id, caretAt);
    }
    // 貼り付けなどで次のページにも入りきらなければ、さらに次へ
    t.reflow(id);
  }

  function redrawAll() {
    layout();
    views.forEach((v, i) => { if (v.ink) { drawInk(i); drawUnder(i); v.images?.render(); v.text?.render(); } });
    refreshRange();
  }

  // ---- 書く・消す ----
  function attachPageInput(i: number): () => void {
    const v = views[i];
    let live: Stroke | null = null;
    let liveCanvas: HTMLCanvasElement | null = null;
    // 消しゴム1回（ペンを置いてから離すまで）の前の線。取り消すとこの状態に、重なり順もそのまま戻る
    let beforeErase: Stroke[] = [];
    let erasedAny = false;
    let ps = 1;

    let liveFrame = 0;
    // Apple Pencil は1秒に最大240回点が来るので、描き直しは画面の更新1回につき1回にまとめる
    const scheduleLive = () => {
      if (!liveFrame) liveFrame = requestAnimationFrame(() => { liveFrame = 0; drawLive(); });
    };
    const drawLive = () => {
      if (!live || !liveCanvas) return;
      const ctx = liveCanvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
      ctx.scale(ps, ps);
      fillStroke(ctx, live);
    };
    const erase = (p: StrokePoint) => {
      const page = note.pages[i];
      if (toolbar.state.eraserMode === 'part') {
        const { strokes, changed } = erasePartAt(page.strokes, p, ERASER_RADIUS);
        if (!changed) return;
        page.strokes = strokes;
      } else {
        const { kept, removed } = eraseAt(page.strokes, p, ERASER_RADIUS);
        if (!removed.length) return;
        page.strokes = kept;
      }
      erasedAny = true;
      drawInk(i);
    };

    return attachInkInput(v.el, {
      state: inputState,
      getScale: scale,
      ignore: () => toolbar.state.tool === 'text' && !toolbar.state.sheet,
      onStrokeStart(p) {
        const t = toolbar.state;
        if (t.sheet) return; // 赤シートの間は見る専用（タップはめくる操作）
        if (t.tool === 'eraser') { beforeErase = note.pages[i].strokes; erasedAny = false; erase(p); return; }
        const page = note.pages[i];
        ps = pixelScale(page, scale());
        live = t.tool === 'pen' ? { id: newId(), tool: 'pen', color: t.penColor, size: t.penSize, points: [p] }
          : t.tool === 'highlighter' ? { id: newId(), tool: 'highlighter', color: t.hlColor, size: t.hlSize, points: [p] }
          : t.tool === 'memo-pen' ? { id: newId(), tool: 'pen', color: MEMO_PEN_COLOR, size: t.memoPenSize, points: [p], memo: true }
          : { id: newId(), tool: 'highlighter', color: MEMO_MARKER_COLOR, size: t.memoMarkerSize, points: [p], memo: true };
        liveCanvas = document.createElement('canvas');
        liveCanvas.className = 'layer live';
        sizeCanvas(liveCanvas, page, ps);
        v.el.append(liveCanvas);
        drawLive();
      },
      onStrokeMove(p) {
        if (toolbar.state.sheet) return;
        if (toolbar.state.tool === 'eraser' && !live) { erase(p); return; }
        if (!live) return;
        live.points.push(p);
        scheduleLive();
      },
      onStrokeCancel() {
        if (live) {
          live = null;
          if (liveFrame) { cancelAnimationFrame(liveFrame); liveFrame = 0; }
          liveCanvas?.remove(); liveCanvas = null;
        } else if (erasedAny) {
          note.pages[i].strokes = beforeErase;
          beforeErase = []; erasedAny = false;
          drawInk(i);
        }
      },
      onStrokeEnd() {
        if (live) {
          const s = live;
          live = null;
          if (liveFrame) { cancelAnimationFrame(liveFrame); liveFrame = 0; }
          liveCanvas?.remove(); liveCanvas = null;
          // 配列は作り直す（取り消し用に覚えている前後の状態を書き換えないため）
          note.pages[i].strokes = [...note.pages[i].strokes, s];
          const op: InkOp = { kind: 'add', stroke: s };
          history.push(op); opPage.set(op, note.pages[i].id);
          drawInk(i);
          changed();
        } else if (erasedAny) {
          const op: InkOp = { kind: 'replace', before: beforeErase, after: note.pages[i].strokes };
          beforeErase = []; erasedAny = false;
          history.push(op); opPage.set(op, note.pages[i].id);
          changed();
        }
      },
    });
  }

  function step(dir: 'undo' | 'redo') {
    const op = dir === 'undo' ? history.peekUndo() : history.peekRedo();
    if (!op) return;
    const i = note.pages.findIndex(p => p.id === opPage.get(op));
    if (i < 0) return;
    const page = note.pages[i];
    page.strokes = dir === 'undo' ? history.undo(page.strokes) : history.redo(page.strokes);
    if (op.kind === 'texts') {
      views[i].text?.blur();
      page.texts = dir === 'undo' ? op.before : op.after;
      views[i].text?.render();
    }
    if (op.kind === 'images') {
      page.images = dir === 'undo' ? op.before : op.after;
      views[i].images?.select(null);
    }
    drawInk(i);
    changed();
  }

  function currentIndex(): number {
    const mid = scroller.scrollTop + scroller.clientHeight / 2;
    let idx = 0;
    tops.forEach((t, i) => { if (t <= mid) idx = i; });
    return idx;
  }

  function addPage() {
    const i = currentIndex();
    note.pages = addPageAt(note, i).pages;
    buildViews();
    // 足したページが見えるようにする
    scroller.scrollTop = tops[Math.min(i + 1, tops.length - 1)] - PAGE_GAP;
    refreshRange();
    changed();
  }

  // ---- 拡大・縮小（指2本 / Ctrl+ホイール） ----
  function setZoom(z: number, cx: number, cy: number) {
    const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    if (nz === zoom) return;
    const r = scroller.getBoundingClientRect();
    const ax = scroller.scrollLeft + cx - r.left, ay = scroller.scrollTop + cy - r.top;
    const k = nz / zoom;
    zoom = nz;
    layout();
    scroller.scrollLeft = ax * k - (cx - r.left);
    scroller.scrollTop = ay * k - (cy - r.top);
  }

  // 指2本で拡大。指の間隔がこれだけ変わるまでは拡大しない（2本指タップで拡大率が揺れないように）
  const PINCH_DEAD_ZONE = 10;
  let pinch: { d: number; z: number; started: boolean } | null = null;
  const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const taps = new TapGesture();
  const tapTouches = (list: TouchList): TapTouch[] => Array.from(list, t => ({
    id: t.identifier, x: t.clientX, y: t.clientY,
    stylus: (t as Touch & { touchType?: string }).touchType === 'stylus',
  }));
  const onTouchStart = (e: TouchEvent) => {
    taps.start(tapTouches(e.changedTouches), e.timeStamp);
    if (e.touches.length === 2) pinch = { d: dist(e.touches), z: zoom, started: false };
    else if (e.touches.length > 2) pinch = null;
  };
  const onTouchMove = (e: TouchEvent) => {
    taps.move(tapTouches(e.changedTouches));
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const t = e.touches;
    const d = dist(t);
    if (!pinch.started) {
      if (Math.abs(d - pinch.d) < PINCH_DEAD_ZONE) return;
      pinch = { d, z: zoom, started: true };
      taps.cancel();
    }
    setZoom(pinch.z * d / pinch.d, (t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
  };
  const onTouchEnd = (e: TouchEvent) => {
    if (e.type === 'touchcancel') taps.cancel();
    const result = taps.end(Array.from(e.changedTouches, t => t.identifier), e.timeStamp);
    if (pinch && e.touches.length < 2) {
      if (pinch.started) redrawAll();
      pinch = null;
    }
    if (result === 'doubleTap') {
      // 指1本で書ける間（Pencilを使う前）は、ダブルタップは点を2つ打つ操作なので切り替えない
      if (!inputState.penSeen || toolbar.state.sheet) return;
      const t = toolbar.toggleEraser();
      showToast(t === 'eraser' ? '消しゴム' : t === 'highlighter' ? '蛍光ペン' : 'ペン');
    } else if (result) {
      const can = result === 'undo' ? history.canUndo() : history.canRedo();
      step(result);
      showToast(!can ? (result === 'undo' ? '戻せる操作がありません' : 'やり直せる操作がありません')
        : result === 'undo' ? '元に戻しました' : 'やり直しました');
    }
  };
  // 指のタップで戻したとき、ボタンを押していないので小さく知らせる
  const toast = document.createElement('div');
  toast.className = 'toast glass';
  toast.setAttribute('role', 'status');
  root.append(toast);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function showToast(text: string) {
    toast.textContent = text;
    toast.classList.add('is-shown');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-shown'), 1200);
  }
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoom * Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(redrawAll, 150);
  };
  const stopGesture = (e: Event) => e.preventDefault();

  scroller.addEventListener('touchstart', onTouchStart, { passive: true });
  scroller.addEventListener('touchmove', onTouchMove, { passive: false });
  scroller.addEventListener('touchend', onTouchEnd);
  scroller.addEventListener('touchcancel', onTouchEnd);
  scroller.addEventListener('wheel', onWheel, { passive: false });
  scroller.addEventListener('gesturestart', stopGesture);
  scroller.addEventListener('scroll', refreshRange, { passive: true });

  // 回転・画面サイズの変化
  let lastWidth = 0;
  const ro = new ResizeObserver(() => {
    if (scroller.clientWidth === lastWidth) return;
    lastWidth = scroller.clientWidth;
    redrawAll();
  });
  ro.observe(scroller);
  // 道具バーが2段に折り返したら、1枚目の紙をそのぶん下げる
  let lastBarH = 0;
  const barRo = new ResizeObserver(() => {
    const h = toolbar.el.offsetHeight;
    if (!h || h === lastBarH) return;
    const delta = lastBarH ? h - lastBarH : 0;
    const keep = scroller.scrollTop > 0; // 一番上にいるときは、紙が隠れないよう下げる
    lastBarH = h;
    scroller.style.setProperty('--tb-h', `${h}px`);
    layout();
    // 道具バーの高さが変わっても、見ている紙の位置は動かさない
    if (keep && delta) scroller.scrollTop += delta;
    refreshRange();
  });
  barRo.observe(toolbar.el);

  buildViews();
  toolbar.setHistory(false, false);
  refreshRange();

  return async () => {
    ro.disconnect();
    barRo.disconnect();
    document.removeEventListener('paste', onPaste);
    cancelAnimationFrame(rangeFrame);
    for (const v of views) unmount(v);
    await autosave.flush();
    autosave.dispose();
    const used = new Set(note.pages.flatMap(p => (p.images ?? []).map(im => im.imageId)));
    for (const id of addedImages) if (!used.has(id)) await deleteImage(id).catch(() => { /* 次の機会でよい */ });
    await pdf?.destroy();
  };
}
