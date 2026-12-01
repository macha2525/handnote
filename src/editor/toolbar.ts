import { icon, type IconName } from '../ui/icons';
import { HIGHLIGHTER_ALPHA } from '../ink/render';
import {
  addPen, HIGHLIGHTER_RACK, loadPenId, loadPens, MEMO_MARKER_RACK, MEMO_PEN_RACK, PEN_RACK, removePen, savePenId,
  savePens, updatePen,
  type Pen, type RackDef,
} from './pens';

export type Tool = 'pen' | 'highlighter' | 'memo-pen' | 'memo-marker' | 'text' | 'eraser';

export const ERASER_RADIUS = 10;

export type EraserMode = 'stroke' | 'part';
export const ERASER_MODES: { value: EraserMode; name: string; title: string }[] = [
  { value: 'stroke', name: '線ごと', title: '消しゴム：触れた線をまるごと消す' },
  { value: 'part', name: '部分', title: '消しゴム：触れたところだけ消す' },
];
export interface ToolState {
  tool: Tool;
  penColor: string; penSize: number;
  hlColor: string; hlSize: number;
  memoPenSize: number; memoMarkerSize: number;
  eraserMode: EraserMode;
  /** 赤シートがオン（見る専用） */
  sheet: boolean;
}

const ERASER_MODE_KEY = 'handnote.eraserMode';
function loadEraserMode(): EraserMode {
  try { return localStorage.getItem(ERASER_MODE_KEY) === 'part' ? 'part' : 'stroke'; } catch { return 'stroke'; }
}
function saveEraserMode(m: EraserMode): void {
  try { localStorage.setItem(ERASER_MODE_KEY, m); } catch { /* 保存できなくても動く */ }
}
type DrawTool = 'pen' | 'highlighter' | 'memo-pen' | 'memo-marker';
const RACK_NAME: Record<DrawTool, string> = { pen: 'ペン', highlighter: '蛍光ペン', 'memo-pen': '暗記ペン', 'memo-marker': '暗記マーカー' };
const RACK_DEF: Record<DrawTool, RackDef> = { pen: PEN_RACK, highlighter: HIGHLIGHTER_RACK, 'memo-pen': MEMO_PEN_RACK, 'memo-marker': MEMO_MARKER_RACK };
const isMarker = (k: DrawTool) => k === 'highlighter' || k === 'memo-marker';

/** 太さを、ボタンの中の印の大きさ（px）に */
const dotSize = (size: number) => Math.round(5 + size * 2.4);
const hlSize = (size: number) => Math.round(4 + size * 0.6);
const sizeLabel = (size: number) => `${size.toFixed(2).replace(/\.?0+$/, '')}`;

export interface Toolbar {
  el: HTMLElement;
  state: ToolState;
  setHistory(canUndo: boolean, canRedo: boolean): void;
  setTitle(title: string): void;
  /** 消しゴム⇔直前のペン（または蛍光ペン）を切り替える。切り替え後の道具を返す */
  toggleEraser(): Tool;
  /** 赤シートを切り替える */
  setSheet(on: boolean): void;
  /** 道具を選ぶ */
  select(t: Tool): void;
}

function iconButton(name: IconName, title: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = button('', title, onClick, 'tb-icon ' + cls);
  b.append(icon(name));
  return b;
}

function button(label: string, title: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tb-btn ' + cls;
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

export function createToolbar(opts: {
  title: string;
  onBack(): void;
  onUndo(): void;
  onRedo(): void;
  onAddPage(): void;
  onImportPdf(file: File): void;
  /** 題名をタップしたとき（ノートの名前を変える） */
  onRename?(): void;
  /** 赤シートのオン・オフ、全部めくる・全部隠す */
  onSheet?(on: boolean): void;
  onRevealAll?(): void;
  onHideAll?(): void;
  /** 道具が変わったとき */
  onToolChange?(tool: Tool): void;
  /** 画像：コピーした画像を貼る / ファイルを選んだ */
  onPasteImage?(): void;
  onPickImage?(file: File): void;
}): Toolbar {
  // ペン立てと蛍光ペン立て。中身・選択中・ボタンの並びをそれぞれ持つ
  interface Rack { def: RackDef; list: Pen[]; id: string; el: HTMLElement; add: HTMLButtonElement; }
  const makeRack = (kind: DrawTool): Rack => {
    const def = RACK_DEF[kind];
    const list = loadPens(def);
    const saved = loadPenId(def);
    const el = document.createElement('span');
    el.className = 'tb-pens';
    const add = iconButton('plus', `${RACK_NAME[kind]}を増やす`, () => {
      const r = racks[kind];
      r.list = addPen(r.list, currentOf(kind), r.def);
      savePens(r.list, r.def);
      choose(kind, r.list[r.list.length - 1].id);
      openPanel(kind);
    }, 'tb-add');
    return { def, list, id: list.some(p => p.id === saved) ? saved! : list[0].id, el, add };
  };
  const racks: Record<DrawTool, Rack> = {
    pen: makeRack('pen'), highlighter: makeRack('highlighter'), 'memo-pen': makeRack('memo-pen'), 'memo-marker': makeRack('memo-marker'),
  };
  const currentOf = (kind: DrawTool): Pen => racks[kind].list.find(p => p.id === racks[kind].id) ?? racks[kind].list[0];

  const state: ToolState = {
    tool: 'pen',
    penColor: currentOf('pen').color, penSize: currentOf('pen').size,
    hlColor: currentOf('highlighter').color, hlSize: currentOf('highlighter').size,
    memoPenSize: currentOf('memo-pen').size, memoMarkerSize: currentOf('memo-marker').size,
    eraserMode: loadEraserMode(),
    sheet: false,
  };
  const el = document.createElement('div');
  el.className = 'toolbar glass';

  const back = iconButton('back', '本棚に戻る', opts.onBack, 'tb-back');
  const title = button(opts.title, 'ノートの名前を変える', () => opts.onRename?.(), 'tb-title');

  function renderRack(kind: DrawTool) {
    const r = racks[kind];
    r.el.replaceChildren(...r.list.map((p, i) => {
      const name = r.def.max === 1 ? RACK_NAME[kind] : `${RACK_NAME[kind]}${i + 1}`;
      const b = button('', `${name}：太さ${sizeLabel(p.size)}`, () => {
        // 選んでいるものをもう一度タップしたら調整パネル
        if (state.tool === kind && p.id === r.id) {
          if (panel.hidden || panelKind !== kind) openPanel(kind); else closePanel();
          return;
        }
        choose(kind, p.id);
      }, isMarker(kind) ? 'tb-pen tb-hl' : 'tb-pen');
      b.style.setProperty('--swatch', p.color);
      b.style.setProperty('--dot', `${isMarker(kind) ? hlSize(p.size) : dotSize(p.size)}px`);
      b.dataset.id = p.id;
      b.classList.toggle('is-on', state.tool === kind && p.id === r.id);
      return b;
    }), r.add);
    r.add.hidden = r.list.length >= r.def.max;
    if (r.def.max === 1) r.add.remove();
  }
  function choose(kind: DrawTool, id: string) {
    racks[kind].id = id;
    savePenId(id, racks[kind].def);
    closePanel();
    select(kind);
  }

  // ---- 調整パネル（ペンと蛍光ペンで共用） ----
  let panelKind: DrawTool = 'pen';
  const panel = document.createElement('div');
  panel.className = 'pen-panel glass';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');

  const preview = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  preview.setAttribute('viewBox', '0 0 240 48');
  preview.classList.add('pen-preview');
  const previewPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  previewPath.setAttribute('d', 'M12 30 C 50 6, 80 6, 110 24 S 170 44, 228 18');
  previewPath.setAttribute('fill', 'none');
  previewPath.setAttribute('stroke-linecap', 'round');
  preview.append(previewPath);

  const swatches = document.createElement('div');
  swatches.className = 'pen-swatches';
  let swatchBtns: HTMLButtonElement[] = [];
  const custom = document.createElement('label');
  custom.className = 'tb-btn pen-custom';
  const customInput = document.createElement('input');
  customInput.type = 'color';
  customInput.setAttribute('aria-label', 'その他の色');
  customInput.addEventListener('input', () => change({ color: customInput.value.toUpperCase() }));
  custom.append(customInput, document.createTextNode('その他'));
  function buildSwatches() {
    swatchBtns = racks[panelKind].def.palette.map(c => {
      const b = button('', `色：${c.name}`, () => change({ color: c.value }), 'tb-swatch');
      b.style.setProperty('--swatch', c.value);
      b.dataset.value = c.value;
      return b;
    });
    swatches.replaceChildren(...swatchBtns, custom);
  }

  const sizeRow = document.createElement('label');
  sizeRow.className = 'pen-size';
  const sizeText = document.createElement('span');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.setAttribute('aria-label', '太さ');
  slider.addEventListener('input', () => change({ size: Number(slider.value) }));
  sizeRow.append(document.createTextNode('太さ'), slider, sizeText);

  const panelActions = document.createElement('div');
  panelActions.className = 'pen-actions';
  const delBtn = button('このペンを削除', 'このペンを削除', () => {
    const r = racks[panelKind];
    const i = r.list.findIndex(p => p.id === r.id);
    r.list = removePen(r.list, r.id);
    savePens(r.list, r.def);
    choose(panelKind, r.list[Math.max(0, i - 1)].id);
  }, 'pen-delete');
  panelActions.append(delBtn, button('閉じる', '閉じる', () => closePanel()));
  panel.append(preview, swatches, sizeRow, panelActions);

  function change(c: Partial<Omit<Pen, 'id'>>) {
    const r = racks[panelKind];
    r.list = updatePen(r.list, r.id, c, r.def);
    savePens(r.list, r.def);
    refresh();
  }
  const outside = (e: PointerEvent) => {
    if (!el.contains(e.target as Node)) closePanel();
  };
  function openPanel(kind: DrawTool) {
    panelKind = kind;
    const def = racks[kind].def;
    panel.setAttribute('aria-label', `${RACK_NAME[kind]}の調整`);
    slider.min = String(def.sizeMin); slider.max = String(def.sizeMax); slider.step = String(def.sizeStep);
    swatches.hidden = !!def.fixedColor;
    delBtn.hidden = !!def.fixedColor;
    delBtn.textContent = `この${RACK_NAME[kind]}を削除`;
    delBtn.title = delBtn.textContent;
    delBtn.setAttribute('aria-label', delBtn.textContent);
    buildSwatches();
    panel.hidden = false;
    refresh();
    document.addEventListener('pointerdown', outside, true);
  }
  function closePanel() {
    panel.hidden = true;
    document.removeEventListener('pointerdown', outside, true);
  }

  const eraserBtn = button('消', '消しゴム（もう一度押すとペンに戻る）', () => toggleEraser());
  const textBtn = iconButton('text', '文字と画像（ページをタップして打つ・画像を貼る）', () => select('text'), 'tb-text');
  // 「文字と画像」を選んでいる間だけ、Tの下に画像の入れ方を浮かべて出す
  const imageMenu = document.createElement('div');
  imageMenu.className = 'erase-modes image-menu glass';
  const imageInput = document.createElement('input');
  imageInput.type = 'file';
  imageInput.accept = 'image/*';
  imageInput.hidden = true;
  imageInput.addEventListener('change', () => {
    const f = imageInput.files?.[0];
    imageInput.value = '';
    if (f) opts.onPickImage?.(f);
  });
  imageMenu.append(
    button('画像を貼る', 'コピーした画像を貼る', () => opts.onPasteImage?.()),
    button('写真・ファイルから', '写真・ファイルから画像を選ぶ', () => imageInput.click()),
    imageInput,
  );

  // ---- 暗記用と赤シート ----
  const memoLabel = document.createElement('span');
  memoLabel.className = 'tb-label';
  memoLabel.textContent = '暗記';
  memoLabel.setAttribute('aria-hidden', 'true');
  const sheetBtn = button('赤シート', '赤シート（暗記用の線を隠す）', () => setSheet(!state.sheet), 'tb-sheet');
  const revealAll = button('全部めくる', '全部めくる', () => opts.onRevealAll?.());
  const hideAll = button('全部隠す', '全部隠す', () => opts.onHideAll?.());
  function setSheet(on: boolean) {
    if (state.sheet === on) return;
    state.sheet = on;
    if (on) closePanel();
    refresh();
    opts.onSheet?.(on);
  }
  // 消しゴムの種類は、消しゴムを選んでいる間だけ「消」の下に浮かべて出す（道具バーの高さを変えない）
  const eraseModes = document.createElement('div');
  eraseModes.className = 'erase-modes glass';
  const eraserBtns = ERASER_MODES.map(m => {
    const b = button(m.name, m.title, () => {
      state.eraserMode = m.value; saveEraserMode(m.value); select('eraser');
    }, 'tb-size');
    b.dataset.value = m.value;
    return b;
  });

  eraseModes.append(...eraserBtns);

  const undo = iconButton('undo', '元に戻す', opts.onUndo);
  const redo = iconButton('redo', 'やり直す', opts.onRedo);
  const addPage = iconButton('page-add', 'ページを足す', opts.onAddPage);

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'application/pdf';
  fileInput.hidden = true;
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (f) opts.onImportPdf(f);
  });
  const importPdf = iconButton('pdf', 'PDFを取り込む', () => fileInput.click());

  const sep = () => { const s = document.createElement('span'); s.className = 'tb-sep'; return s; };
  // tb-draw：書く道具。赤シートの間は隠れる
  const draw = <T extends HTMLElement>(e: T) => { e.classList.add('tb-draw'); return e; };
  el.append(back, title, draw(sep()), draw(racks.pen.el), draw(sep()), draw(racks.highlighter.el), draw(sep()),
    draw(memoLabel), draw(racks['memo-pen'].el), draw(racks['memo-marker'].el), draw(sep()), draw(textBtn), draw(eraserBtn),
    eraseModes, imageMenu, sep(), undo, redo, sep(), addPage, importPdf, sep(),
    sheetBtn, revealAll, hideAll, fileInput, panel);

  function refresh() {
    const pen = currentOf('pen'), hl = currentOf('highlighter');
    state.penColor = pen.color; state.penSize = pen.size;
    state.hlColor = hl.color; state.hlSize = hl.size;
    state.memoPenSize = currentOf('memo-pen').size;
    state.memoMarkerSize = currentOf('memo-marker').size;
    for (const k of Object.keys(racks) as DrawTool[]) renderRack(k);
    el.classList.toggle('is-sheet', state.sheet);
    sheetBtn.classList.toggle('is-on', state.sheet);
    revealAll.hidden = hideAll.hidden = !state.sheet;
    eraserBtn.classList.toggle('is-on', state.tool === 'eraser');
    textBtn.classList.toggle('is-on', state.tool === 'text');
    for (const b of eraserBtns) b.classList.toggle('is-on', state.tool === 'eraser' && b.dataset.value === state.eraserMode);
    eraseModes.hidden = state.tool !== 'eraser' || state.sheet;
    if (!eraseModes.hidden) eraseModes.style.left = `${eraserBtn.offsetLeft}px`;
    imageMenu.hidden = state.tool !== 'text' || state.sheet;
    if (!imageMenu.hidden) imageMenu.style.left = `${textBtn.offsetLeft}px`;
    // パネル
    const cur = currentOf(panelKind);
    const palette = racks[panelKind].def.palette;
    const isHl = isMarker(panelKind);
    previewPath.setAttribute('stroke', cur.color);
    previewPath.setAttribute('stroke-width', String(cur.size * (isHl ? 1 : 2)));
    previewPath.setAttribute('stroke-opacity', String(isHl ? HIGHLIGHTER_ALPHA : 1));
    previewPath.setAttribute('stroke-linecap', isHl ? 'butt' : 'round');
    for (const b of swatchBtns) b.classList.toggle('is-on', b.dataset.value === cur.color);
    custom.classList.toggle('is-on', !palette.some(c => c.value === cur.color));
    customInput.value = cur.color.toLowerCase();
    slider.value = String(cur.size);
    sizeText.textContent = sizeLabel(cur.size);
    delBtn.disabled = racks[panelKind].list.length <= 1;
  }
  // 消しゴムから戻る先
  let lastDrawTool: Exclude<Tool, 'eraser'> = 'pen';
  function toggleEraser(): Tool {
    select(state.tool === 'eraser' ? lastDrawTool : 'eraser');
    return state.tool;
  }
  function select(t: Tool) {
    // 書く道具を選んだら、赤シートは自動でオフにする（オンの間は書けないため）
    if (state.sheet) setSheet(false);
    if (t !== 'eraser') lastDrawTool = t;
    state.tool = t;
    if (t !== panelKind) closePanel();
    refresh();
    opts.onToolChange?.(t);
  }
  refresh();

  return {
    el, state,
    setHistory(canUndo, canRedo) { undo.disabled = !canUndo; redo.disabled = !canRedo; },
    toggleEraser,
    setSheet,
    select,
    setTitle(t) { title.textContent = t; },
  };
}
