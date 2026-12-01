// 書き出し・読み込みの画面の流れ
import { exportNotebooks, importNotebook, readBackup, backupFileName, BackupError } from '../storage/backup';
import { getNotebook } from '../storage/db';
import { saveFile } from '../ui/save-file';
import { btn, el } from './shelf';

/** 選択肢を出して、押されたものの value を返す（閉じたら null） */
export function choose<T extends string>(root: HTMLElement, opts: {
  title: string; message: string; choices: { label: string; value: T; cls?: string }[];
}): Promise<T | null> {
  return new Promise(resolve => {
    const dlg = el('dialog', 'dialog glass');
    let result: T | null = null;
    dlg.append(el('h2', '', opts.title), el('p', 'dialog-message', opts.message));
    const actions = el('div', 'actions');
    for (const c of opts.choices) actions.append(btn(c.label, () => { result = c.value; dlg.close(); }, c.cls ?? 'btn'));
    const cancel = btn('やめる', () => dlg.close());
    actions.append(cancel);
    dlg.append(actions);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    root.append(dlg);
    dlg.showModal();
    cancel.focus();
  });
}

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`);

/** 書き出す。ids を省くと全部。結果の文言を返す（何もしなければ null） */
export async function runExport(root: HTMLElement, target: { ids?: string[]; title: string | null }): Promise<string | null> {
  const blob = await exportNotebooks(target.ids);
  const name = backupFileName(target.title);
  // ファイルができたら「保存する」を押してもらう（その操作の直後に共有メニューを開く）
  const go = await choose(root, {
    title: '書き出しの準備ができました',
    message: `${name}（${mb(blob.size)}）。「保存する」を押したら、出てきたメニューの「"ファイル"に保存」から OneDrive のフォルダを選んでください。`,
    choices: [{ label: '保存する', value: 'save', cls: 'btn btn-primary' }],
  });
  if (!go) return null;
  const r = await saveFile(blob, name);
  if (r === 'cancelled') return '保存をやめました';
  return r === 'shared' ? `${name} を保存しました` : `${name} をダウンロードしました`;
}

/** 読み込む。結果の文言を返す */
export async function runImport(root: HTMLElement, file: File): Promise<string> {
  let backup;
  try {
    backup = await readBackup(file);
  } catch (e) {
    return e instanceof BackupError ? e.message : 'このファイルは読み込めません';
  }
  if (!backup.entries.length) return 'このファイルにはノートブックが入っていません';
  let done = 0;
  for (const entry of backup.entries) {
    const existing = await getNotebook(entry.notebook.id);
    let mode: 'replace' | 'copy' = 'replace';
    if (existing) {
      const c = await choose(root, {
        title: `「${existing.title}」はもうあります`,
        message: '置き換えると、今 iPad にあるこの1冊の内容は、ファイルの内容に入れ替わります（元に戻せません）。別の1冊として読み込むと、今の1冊はそのまま残ります。',
        choices: [
          { label: '置き換える', value: 'replace', cls: 'btn btn-danger' },
          { label: '別の1冊として読み込む', value: 'copy', cls: 'btn btn-primary' },
        ],
      });
      if (!c) continue;
      mode = c;
    }
    await importNotebook(backup, entry, mode);
    done++;
  }
  return done ? `${done}冊読み込みました` : '読み込みをやめました';
}
