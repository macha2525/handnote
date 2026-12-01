// PC の OneDrive フォルダとのつながり：つなぐ・許可の取り直し・自動保存の予約・新しい版の確認
import { getNote, getSection, getSetting, setSetting } from '../storage/db';
import { removeNotebookFile, scanNewer, writeNotebookFile, type DirLike, type NewerVersion } from '../storage/folder-sync';

const DIR_KEY = 'sync.dir';
/** 断った版・消したノートブック：ノートブックの id → この日時までの版はもう聞かない */
const DISMISSED_KEY = 'sync.dismissed';

async function dismissed(): Promise<Record<string, number>> { return (await getSetting<Record<string, number>>(DISMISSED_KEY)) ?? {}; }
/** この版（とそれより古い版）はもう聞かない */
export async function dismissVersion(notebookId: string, updatedAt: number): Promise<void> {
  const d = await dismissed();
  await setSetting(DISMISSED_KEY, { ...d, [notebookId]: Math.max(d[notebookId] ?? 0, updatedAt) });
}
/** 書き換えてから、フォルダに書くまで待つ時間（続けて書いている間はまとめる） */
const DELAY_MS = 5000;

type Picker = (o: { id?: string; mode: 'readwrite' }) => Promise<DirLike>;
const picker = (): Picker | undefined => (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker;

/** フォルダに直接書けるブラウザか（PC の Edge / Chrome） */
export const folderSupported = () => typeof window !== 'undefined' && typeof picker() === 'function';

export type LinkState = { kind: 'none' } | { kind: 'ready'; name: string } | { kind: 'needs-permission'; name: string };

export async function linkState(): Promise<LinkState> {
  const dir = await getSetting<DirLike>(DIR_KEY);
  if (!dir) return { kind: 'none' };
  const name = dir.name ?? 'フォルダ';
  const p = dir.queryPermission ? await dir.queryPermission({ mode: 'readwrite' }) : 'granted';
  return p === 'granted' ? { kind: 'ready', name } : { kind: 'needs-permission', name };
}

async function readyDir(): Promise<DirLike | null> {
  const dir = await getSetting<DirLike>(DIR_KEY);
  if (!dir) return null;
  const p = dir.queryPermission ? await dir.queryPermission({ mode: 'readwrite' }) : 'granted';
  return p === 'granted' ? dir : null;
}

/** フォルダを選んでつなぐ（ボタンを押した直後に呼ぶ）。つないだら全部を書く */
export async function connectFolder(allNotebookIds: string[]): Promise<boolean> {
  const pick = picker();
  if (!pick) return false;
  let dir: DirLike;
  try {
    dir = await pick({ id: 'handnote', mode: 'readwrite' });
  } catch {
    return false; // 選ぶのをやめた
  }
  await setSetting(DIR_KEY, dir);
  for (const id of allNotebookIds) await writeNotebookFile(dir, id);
  return true;
}

/** ブラウザを開き直して外れた許可を取り直す（ボタンを押した直後に呼ぶ） */
export async function resumePermission(): Promise<boolean> {
  const dir = await getSetting<DirLike>(DIR_KEY);
  if (!dir?.requestPermission) return !!dir;
  return (await dir.requestPermission({ mode: 'readwrite' })) === 'granted';
}

// ---- 自動保存の予約 ----
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const errorCbs: ((e: Error) => void)[] = [];
export function onSyncError(cb: (e: Error) => void): void { errorCbs.push(cb); }

async function writeNow(notebookId: string) {
  timers.delete(notebookId);
  const dir = await readyDir();
  if (!dir) return;
  try {
    await writeNotebookFile(dir, notebookId);
  } catch (e) {
    errorCbs.forEach(cb => cb(e instanceof Error ? e : new Error(String(e))));
  }
}

/** ノートブックが変わった。少し待ってからフォルダに書く */
export function notebookChanged(notebookId: string): void {
  clearTimeout(timers.get(notebookId));
  timers.set(notebookId, setTimeout(() => void writeNow(notebookId), DELAY_MS));
}
/** ノートを保存した → そのノートブックを書く予約 */
export async function noteChanged(noteId: string): Promise<void> {
  const n = await getNote(noteId);
  const s = n && await getSection(n.sectionId);
  if (s) notebookChanged(s.notebookId);
}
/** lastUpdatedAt：消す前のノートブックの更新日時（端末の時計がずれていても、消した版を勧め直さないため） */
export async function notebookRemoved(notebookId: string, lastUpdatedAt = 0): Promise<void> {
  clearTimeout(timers.get(notebookId));
  timers.delete(notebookId);
  // 消したノートブックを、フォルダに残った古いファイル（iPad の書き出しなど）から勧め直さない
  await dismissVersion(notebookId, Math.max(Date.now(), lastUpdatedAt));
  const dir = await readyDir();
  if (dir) await removeNotebookFile(dir, notebookId).catch(() => { /* 次の機会でよい */ });
}
/** 予約を待たずに全部書く（画面を離れるとき） */
export async function flushSync(): Promise<void> {
  await Promise.all([...timers.keys()].map(id => { clearTimeout(timers.get(id)); return writeNow(id); }));
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushSync(); });
  window.addEventListener('pagehide', () => void flushSync());
}

// ---- 新しい版の確認（起動につき1回） ----
let checked = false;
export async function newerInFolder(force = false): Promise<NewerVersion[]> {
  if (checked && !force) return [];
  const dir = await readyDir();
  if (!dir) return [];
  checked = true;
  try {
    const skip = await dismissed();
    return (await scanNewer(dir)).filter(v => v.updatedAt > (skip[v.entry.notebook.id] ?? 0));
  } catch {
    return [];
  }
}
