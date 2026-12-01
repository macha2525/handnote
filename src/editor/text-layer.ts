// 文字の箱の画面：ページ1枚ぶんの文字の層（PDF の層とインクの層の間に置く）
import type { Page, TextBox } from '../model/types';
import { clampWidth, newTextBox, PAGE_MARGIN, removeBox, splitToFit, TEXT_COLORS, TEXT_PT, updateBox } from './texts';

export interface TextLayer {
  el: HTMLDivElement;
  /** 位置・大きさ・中身を、今のデータと倍率に合わせる */
  render(): void;
  /** 箱に入力を始める。caret は文字の位置（省略で末尾） */
  focus(id: string, caret?: number): void;
  /** 入力中の箱を確定して外す */
  blur(): void;
  /** 箱がページからはみ出していれば、続きを次のページへ送る */
  reflow(id: string): void;
  destroy(): void;
}

export interface TextLayerOptions {
  /** このページ（消えていれば undefined） */
  page(): Page | undefined;
  scale(): number;
  /** 文字の道具を選んでいるとき true（そのときだけ箱を作ったり触ったりできる） */
  active(): boolean;
  /** 箱の配列を差し替える。record があれば「元に戻す」の1手にする */
  setTexts(next: TextBox[], record: { before: TextBox[] } | null): void;
  /** 箱がページの下端を越えた。rest を次のページへ。caretAt は続きの箱でのカーソル位置（null なら移らない） */
  overflow(box: TextBox, rest: string, caretAt: number | null): void;
}

const LINE = 1.5;
const PAD_PT = 4;
const same = (a: TextBox[], b: TextBox[]) => JSON.stringify(a) === JSON.stringify(b);

export function createTextLayer(o: TextLayerOptions): TextLayer {
  const el = document.createElement('div');
  el.className = 'layer text';
  const nodes = new Map<string, { box: HTMLDivElement; ta: HTMLTextAreaElement }>();
  const texts = () => o.page()?.texts ?? [];
  let focusedId: string | null = null;
  let focusBefore: TextBox[] = [];

  // ---- 選んだ箱の上に出る小さなバー（大きさ・色・太字・削除） ----
  const bar = document.createElement('div');
  bar.className = 'text-bar glass';
  bar.hidden = true;
  const barBtn = (label: string, title: string, fn: () => void, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tb-btn ' + cls;
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    // 押しても入力欄からフォーカスを外さない
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', fn);
    return b;
  };
  /** 入力中の文字を先に1手として確定する（「箱を作る」と「見た目を変える」を別の手にする） */
  const flushTyping = () => {
    if (!same(focusBefore, texts())) o.setTexts(texts(), { before: focusBefore });
    focusBefore = texts();
  };
  const styleChange = (c: Partial<TextBox>) => {
    if (!focusedId) return;
    flushTyping();
    o.setTexts(updateBox(texts(), focusedId, c), { before: texts() });
    focusBefore = texts();
    render();
  };
  const SIZE_NAME = { s: '小', m: '中', l: '大' } as const;
  const sizeBtns = (['s', 'm', 'l'] as const).map(sz => {
    const b = barBtn(SIZE_NAME[sz], `文字の大きさ：${SIZE_NAME[sz]}`, () => styleChange({ size: sz }));
    b.dataset.v = sz;
    return b;
  });
  const colorBtns = TEXT_COLORS.map(c => {
    const b = barBtn('', `文字の色：${c.name}`, () => styleChange({ color: c.value }), 'tb-swatch');
    b.style.setProperty('--swatch', c.value);
    b.dataset.v = c.value;
    return b;
  });
  const boldBtn = barBtn('B', '太字', () => {
    const t = texts().find(b => b.id === focusedId);
    if (t) styleChange({ bold: !t.bold });
  }, 'text-bold');
  const delBtn = barBtn('削除', 'この文字の箱を削除', () => {
    if (!focusedId) return;
    const id = focusedId;
    flushTyping();
    const before = texts();
    focusedId = null;
    o.setTexts(removeBox(texts(), id), { before });
    render();
  }, 'pen-delete');
  bar.append(...sizeBtns, ...colorBtns, boldBtn, delBtn);
  el.append(bar);

  // ---- 何もないところをタップ → 新しい箱 ----
  // 触れた瞬間に入力中だったか（このあと入力欄のフォーカスが外れるので、先に覚えておく）
  let wasEditing = false;
  el.addEventListener('pointerdown', () => { wasEditing = focusedId !== null; }, true);
  el.addEventListener('click', e => {
    if (!o.active() || e.target !== el) return;
    // 入力中に外をタップしたときは、入力の終了だけ（新しい箱は作らない）
    if (wasEditing || focusedId) { wasEditing = false; blur(); return; }
    const r = el.getBoundingClientRect();
    const s = o.scale();
    const page = o.page();
    if (!page) return;
    const b = newTextBox((e.clientX - r.left) / s, (e.clientY - r.top) / s - TEXT_PT.m * 0.75, page.width);
    o.setTexts([...texts(), b], null); // 入力を確定したときに1手として記録する
    render();
    focus(b.id);
  });

  function make(t: TextBox) {
    const box = document.createElement('div');
    box.className = 'tbox';
    box.dataset.id = t.id;
    const grip = document.createElement('div');
    grip.className = 'tbox-grip';
    grip.setAttribute('aria-hidden', 'true');
    const ta = document.createElement('textarea');
    ta.className = 'tbox-text';
    ta.rows = 1;
    ta.spellcheck = false;
    ta.setAttribute('aria-label', '文字');
    const handle = document.createElement('div');
    handle.className = 'tbox-resize';
    handle.setAttribute('aria-hidden', 'true');
    box.append(grip, ta, handle);
    el.append(box);

    ta.addEventListener('focus', () => {
      // 確定前の状態（空の新しい箱は含めない）を覚えておく
      if (focusedId !== t.id) { focusedId = t.id; focusBefore = texts().filter(b => b.text.trim() !== ''); }
      render();
    });
    ta.addEventListener('blur', () => {
      // バーのボタンを押している間はフォーカスが戻るので、少し待ってから確定する
      setTimeout(() => { if (document.activeElement !== ta && focusedId === t.id) commit(t.id); }, 0);
    });
    ta.addEventListener('input', () => {
      o.setTexts(updateBox(texts(), t.id, { text: ta.value }), null);
      fitHeight(ta);
      checkOverflow(t.id, ta);
      render(); // 箱が伸びたぶん、バーの位置も合わせる
    });
    ta.addEventListener('keydown', e => { if (e.key === 'Escape') ta.blur(); });
    drag(grip, t.id, (b, dx, dy) => ({ x: b.x + dx, y: b.y + dy }));
    drag(handle, t.id, (b, dx) => ({ w: clampWidth(b.w + dx, b.x, o.page()?.width ?? b.x + b.w + dx) }));
    const n = { box, ta };
    nodes.set(t.id, n);
    return n;
  }

  /** つまみをドラッグして動かす・幅を変える。離したときに1手 */
  function drag(handle: HTMLElement, id: string, apply: (b: TextBox, dx: number, dy: number) => Partial<TextBox>) {
    handle.addEventListener('pointerdown', e => {
      if (!o.active()) return;
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      if (focusedId === id) flushTyping();
      const before = texts();
      const start = before.find(b => b.id === id);
      if (!start) return;
      const s = o.scale();
      const x0 = e.clientX, y0 = e.clientY;
      const move = (m: PointerEvent) => {
        o.setTexts(updateBox(before, id, apply(start, (m.clientX - x0) / s, (m.clientY - y0) / s)), null);
        render();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        if (!same(before, texts())) { o.setTexts(texts(), { before }); focusBefore = texts(); }
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  function fitHeight(ta: HTMLTextAreaElement) {
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  }

  /** 箱がページの下端を越えたら、入る分だけ残して残りを次のページへ */
  function checkOverflow(id: string, ta: HTMLTextAreaElement) {
    const b = texts().find(x => x.id === id);
    const page = o.page();
    if (!b || !page) return;
    const s = o.scale();
    const limit = (page.height - PAGE_MARGIN - b.y) * s;
    if (ta.scrollHeight <= limit) return;
    const full = ta.value;
    const caret = ta.selectionStart;
    const n = splitToFit(full, str => { ta.value = str; ta.style.height = 'auto'; return ta.scrollHeight <= limit; });
    const keep = full.slice(0, n), rest = full.slice(n);
    ta.value = keep;
    fitHeight(ta);
    o.setTexts(updateBox(texts(), id, { text: keep }), null);
    if (!rest) return;
    const moved = caret > n ? caret - n : null;
    if (moved === null) ta.setSelectionRange(caret, caret);
    o.overflow({ ...b, text: keep }, rest, moved);
  }

  /** 入力を確定：空なら箱を消す。中身が変わっていれば1手として記録 */
  function commit(id: string) {
    if (focusedId !== id) return; // もう確定済み
    focusedId = null;
    const cur = texts().find(b => b.id === id);
    let next = texts();
    if (cur && cur.text.trim() === '') next = removeBox(next, id);
    if (!same(focusBefore, next)) o.setTexts(next, { before: focusBefore });
    else if (next !== texts()) o.setTexts(next, null);
    render();
  }

  function render() {
    if (!o.page()) return;
    const s = o.scale();
    el.classList.toggle('is-active', o.active());
    const list = texts();
    for (const [id, n] of nodes) if (!list.some(b => b.id === id)) { n.box.remove(); nodes.delete(id); }
    for (const t of list) {
      const n = nodes.get(t.id) ?? make(t);
      const pt = TEXT_PT[t.size] * s;
      n.box.style.left = `${t.x * s}px`;
      n.box.style.top = `${t.y * s}px`;
      n.box.style.width = `${t.w * s}px`;
      n.box.classList.toggle('is-focused', focusedId === t.id);
      Object.assign(n.ta.style, {
        fontSize: `${pt}px`, lineHeight: String(LINE), color: t.color, fontWeight: t.bold ? '700' : '400',
        padding: `${PAD_PT * s}px`,
      });
      if (document.activeElement !== n.ta && n.ta.value !== t.text) n.ta.value = t.text;
      n.ta.readOnly = !o.active();
      n.ta.tabIndex = o.active() ? 0 : -1;
      fitHeight(n.ta);
    }
    // バー：入力中の箱の上
    const f = list.find(b => b.id === focusedId);
    bar.hidden = !f || !o.active();
    if (f) {
      bar.style.left = `${f.x * s}px`;
      // ページの上端に近いと道具バーに隠れるので、右に余白があれば箱の右、なければ箱の下に出す
      const nearTop = f.y * s < 90;
      const pageW = (o.page()?.width ?? 0) * s;
      const right = (f.x + f.w) * s + 16;
      const toRight = nearTop && pageW - right >= 330;
      const h = nodes.get(f.id)?.box.offsetHeight ?? 0;
      if (toRight) bar.style.left = `${right}px`;
      bar.style.top = `${!nearTop ? f.y * s : toRight ? f.y * s : f.y * s + h + 12}px`;
      bar.classList.toggle('is-below', nearTop);
      for (const b of sizeBtns) b.classList.toggle('is-on', b.dataset.v === f.size);
      for (const b of colorBtns) b.classList.toggle('is-on', b.dataset.v === f.color);
      boldBtn.classList.toggle('is-on', f.bold);
    }
  }

  function focus(id: string, caret?: number) {
    render();
    const n = nodes.get(id);
    if (!n) return;
    n.ta.focus({ preventScroll: true });
    const at = caret ?? n.ta.value.length;
    n.ta.setSelectionRange(at, at);
  }

  function blur() {
    const id = focusedId;
    if (!id) return;
    const n = nodes.get(id);
    if (n && document.activeElement === n.ta) n.ta.blur();
    commit(id);
  }

  render();
  return {
    el, render, focus, blur,
    reflow(id: string) { render(); const n = nodes.get(id); if (n) checkOverflow(id, n.ta); },
    destroy() { blur(); el.remove(); nodes.clear(); },
  };
}
