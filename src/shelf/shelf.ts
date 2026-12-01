import type { Notebook, NotebookKind } from '../model/types';
import { newId } from '../model/ids';
import { listNotebooks, saveNotebook } from '../storage/db';
import { NOTEBOOK_COLORS, spineTone } from './labels';
import { cleanTitle, TITLE_MAX } from './title';
import { icon } from '../ui/icons';
import { offerNewer, runExport, runImport } from './transfer';
import { connectFolder, folderSupported, linkState, newerInFolder, notebookChanged, resumePermission } from './folder-link';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function btn(label: string, onClick: () => void, cls = 'btn'): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** 鉛筆アイコンの小さなボタン（名前を変える） */
export function renameBtn(label: string, onClick: () => void): HTMLButtonElement {
  const b = btn('', onClick, 'btn btn-icon');
  b.setAttribute('aria-label', label);
  b.title = label;
  b.append(icon('pencil'));
  return b;
}

/** 名前を入力してもらう。決定したら整えた名前、やめたら null */
export function askTitle(root: HTMLElement, opts: { title: string; label: string; value: string }): Promise<string | null> {
  return new Promise(resolve => {
    const dlg = el('dialog', 'dialog glass');
    const form = el('form');
    form.method = 'dialog';
    const field = el('label', 'field');
    const input = el('input');
    input.value = opts.value;
    input.maxLength = TITLE_MAX;
    input.required = true;
    input.enterKeyHint = 'done';
    field.append(el('span', '', opts.label), input);
    const note = el('p', 'dialog-message');
    note.setAttribute('role', 'status');
    const actions = el('div', 'actions');
    const ok = el('button', 'btn btn-primary', '決定');
    ok.type = 'submit';
    actions.append(ok, btn('やめる', () => dlg.close()));
    form.append(el('h2', '', opts.title), field, note, actions);
    let result: string | null = null;
    form.addEventListener('submit', e => {
      e.preventDefault();
      const t = cleanTitle(input.value);
      if (!t) { note.textContent = '名前を入れてください'; input.focus(); return; }
      result = t;
      dlg.close();
    });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    dlg.append(form);
    root.append(dlg);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

/** 削除などの確認。「削除する」を押したら true */
export function confirmDanger(root: HTMLElement, opts: { title: string; message: string; ok: string }): Promise<boolean> {
  return new Promise(resolve => {
    const dlg = el('dialog', 'dialog glass');
    let result = false;
    dlg.append(el('h2', '', opts.title), el('p', 'dialog-message', opts.message));
    const actions = el('div', 'actions');
    const cancel = btn('やめる', () => dlg.close());
    actions.append(
      btn(opts.ok, () => { result = true; dlg.close(); }, 'btn btn-danger'),
      cancel,
    );
    dlg.append(actions);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    root.append(dlg);
    dlg.showModal();
    cancel.focus(); // 誤って決定しないよう、最初は「やめる」に合わせる
  });
}

/** 本棚：ノートブックを背表紙のように左寄せで並べる */
export async function openShelf(root: HTMLElement, nav: { openNotebook(id: string): void }, opts?: { message?: string }): Promise<void> {
  root.replaceChildren();
  root.className = 'screen shelf';
  const notebooks = await listNotebooks();

  const header = el('header', 'bar glass');
  const tools = el('div', 'bar-actions');
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.zip,application/zip';
  fileInput.hidden = true;
  tools.append(
    btn('全部書き出す', () => void exportAll(), 'btn'),
    btn('読み込む', () => fileInput.click(), 'btn'),
    btn('新しいノートブック', () => showCreate(), 'btn btn-primary'),
  );
  header.append(el('h1', 'bar-title', '本棚'), tools, fileInput);
  const status = el('div', 'status');
  status.setAttribute('role', 'status');
  root.append(header, status);
  if (opts?.message) status.textContent = opts.message;

  // ---- PC：OneDrive のフォルダとのつながり ----
  if (folderSupported()) {
    const link = btn('', () => void linkClicked(), 'btn btn-link');
    tools.prepend(link);
    const showLink = async () => {
      const st = await linkState();
      link.textContent = st.kind === 'none' ? 'OneDriveのフォルダとつなぐ'
        : st.kind === 'needs-permission' ? '自動保存を再開' : `自動保存中：${st.name}`;
      link.classList.toggle('is-ready', st.kind === 'ready');
      link.classList.toggle('btn-primary', st.kind === 'needs-permission');
      link.title = st.kind === 'ready' ? 'このフォルダに自動で保存しています。押すと別のフォルダにつなぎ直せます' : link.textContent;
      return st;
    };
    const checkNewer = async (force = false) => {
      const msg = await offerNewer(root, await newerInFolder(force));
      if (msg) await openShelf(root, nav, { message: msg });
    };
    async function linkClicked() {
      const st = await linkState();
      if (st.kind === 'needs-permission') {
        if (await resumePermission()) { status.textContent = '自動保存を再開しました'; await showLink(); await checkNewer(true); }
        return;
      }
      if (await connectFolder(notebooks.map(n => n.id))) {
        status.textContent = 'フォルダにつなぎました。これから自動で保存します';
        await showLink();
        await checkNewer(true);
      }
    }
    void showLink().then(st => { if (st.kind === 'ready') void checkNewer(); });
  }

  async function exportAll() {
    if (!notebooks.length) { status.textContent = '書き出すノートブックがありません'; return; }
    status.textContent = '書き出しています…';
    try {
      status.textContent = (await runExport(root, { title: null })) ?? '';
    } catch (e) {
      status.textContent = `書き出せませんでした（${(e as Error).message}）`;
    }
  }
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    status.textContent = '読み込んでいます…';
    let msg: string;
    try {
      msg = await runImport(root, f);
    } catch (e) {
      msg = `読み込めませんでした（${(e as Error).message}）`;
    }
    await openShelf(root, nav, { message: msg });
  });

  const body = el('main', 'shelf-body');
  root.append(body);

  if (notebooks.length === 0) {
    const empty = el('div', 'empty');
    empty.append(el('p', '', 'まだノートブックがありません。科目ごとに1冊作りましょう'),
      btn('新しいノートブック', () => showCreate(), 'btn btn-primary'));
    body.append(empty);
  } else {
    const row = el('div', 'spines');
    for (const nb of notebooks) row.append(spine(nb, () => nav.openNotebook(nb.id)));
    body.append(row);
  }

  function showCreate() {
    const dlg = el('dialog', 'dialog glass');
    const form = el('form');
    form.method = 'dialog';
    form.append(el('h2', '', '新しいノートブック'));

    const titleLabel = el('label', 'field');
    titleLabel.append(el('span', '', '科目名'));
    const title = el('input');
    title.required = true;
    title.maxLength = TITLE_MAX;
    title.placeholder = '例：統計学入門';
    titleLabel.append(title);

    const kindSet = el('fieldset', 'field');
    kindSet.append(el('legend', '', '種類'));
    let kind: NotebookKind = 'lecture';
    for (const [k, name] of [['lecture', '講義（第1回、第2回…）'], ['qualification', '資格（第1章、第2章…）']] as const) {
      const l = el('label', 'choice');
      const r = el('input');
      r.type = 'radio'; r.name = 'kind'; r.value = k; r.checked = k === kind;
      r.addEventListener('change', () => { kind = k; });
      l.append(r, document.createTextNode(name));
      kindSet.append(l);
    }

    const colorSet = el('fieldset', 'field');
    colorSet.append(el('legend', '', '色'));
    let color = NOTEBOOK_COLORS[0].bg;
    const swatches = el('div', 'swatches');
    for (const c of NOTEBOOK_COLORS) {
      const l = el('label', 'swatch');
      l.style.setProperty('--bg', c.bg);
      l.title = c.name;
      const r = el('input');
      r.type = 'radio'; r.name = 'color'; r.value = c.bg; r.checked = c.bg === color;
      r.setAttribute('aria-label', c.name);
      r.addEventListener('change', () => { color = c.bg; });
      l.append(r);
      swatches.append(l);
    }
    colorSet.append(swatches);

    const actions = el('div', 'actions');
    const cancel = btn('やめる', () => dlg.close());
    const ok = el('button', 'btn btn-primary', '作る');
    ok.type = 'submit';
    actions.append(ok, cancel);

    form.append(titleLabel, kindSet, colorSet, actions);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const t = title.value.trim();
      if (!t) { title.focus(); return; }
      const nb: Notebook = { id: newId(), title: t, color, kind, createdAt: Date.now() };
      await saveNotebook(nb);
      notebookChanged(nb.id);
      dlg.close();
      nav.openNotebook(nb.id);
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.append(form);
    root.append(dlg);
    dlg.showModal();
    title.focus();
  }
}

function spine(nb: Notebook, onOpen: () => void): HTMLButtonElement {
  const b = btn('', onOpen, 'spine');
  b.style.setProperty('--bg', spineTone(nb.color).bg);
  b.style.setProperty('--fg', spineTone(nb.color).text);
  b.setAttribute('aria-label', `${nb.title}を開く`);
  // 革装：背バンド（盛り上がった筋）、黒い枠に金の題、下に小さな飾り
  const panel = el('span', 'spine-panel');
  panel.append(el('span', 'spine-title', nb.title));
  const rib = (cls: string) => { const r = el('span', 'spine-rib ' + cls); r.setAttribute('aria-hidden', 'true'); return r; };
  const orn = el('span', 'spine-orn', '✦');
  orn.setAttribute('aria-hidden', 'true');
  b.append(rib('r1'), panel, rib('r2'), rib('r3'), orn);
  return b;
}
