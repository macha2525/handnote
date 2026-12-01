// PC の OneDrive フォルダへの自動保存と、フォルダにある新しい版の確認
import type { Notebook } from '../model/types';
import { exportNotebooks, readBackup, type Backup, type BackupEntry } from './backup';
import { getNotebook, getSetting, listNotes, listSections, setSetting } from './db';

/** フォルダとファイルの、ここで使う部分だけ（File System Access API と同じ形） */
export interface WritableLike { write(data: Blob): Promise<void>; close(): Promise<void>; }
export interface FileLike { getFile(): Promise<File>; createWritable(): Promise<WritableLike>; }
export interface DirLike {
  values(): AsyncIterable<{ kind: 'file' | 'directory'; name: string }>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileLike>;
  removeEntry(name: string): Promise<void>;
  name?: string;
  queryPermission?(d: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(d: { mode: 'readwrite' }): Promise<PermissionState>;
}

/** ノートブックごとに、最後に書いたファイル名（名前を変えたら古いファイルを消すため） */
const NAMES_KEY = 'sync.fileNames';

export function syncFileName(nb: Pick<Notebook, 'id' | 'title'>): string {
  return `handnote_${nb.title.replace(/[\\/:*?"<>|\s]/g, '_')}_${nb.id.slice(0, 8)}.zip`;
}

/** ノートブックの更新日時：中のノートの更新日時の最大（ノートが無ければ作成日時） */
export async function notebookUpdatedAt(notebookId: string): Promise<number | null> {
  const nb = await getNotebook(notebookId);
  if (!nb) return null;
  let t = nb.createdAt;
  for (const s of await listSections(notebookId)) for (const n of await listNotes(s.id)) t = Math.max(t, n.updatedAt);
  return t;
}
const entryUpdatedAt = (e: BackupEntry) => e.notes.reduce((t, n) => Math.max(t, n.updatedAt ?? 0), e.notebook.createdAt ?? 0);

async function names(): Promise<Record<string, string>> { return (await getSetting<Record<string, string>>(NAMES_KEY)) ?? {}; }

/** 1冊をフォルダに書く（同じファイルを上書き）。名前が変わっていたら古いファイルを消す */
export async function writeNotebookFile(dir: DirLike, notebookId: string): Promise<void> {
  const nb = await getNotebook(notebookId);
  if (!nb) return;
  const name = syncFileName(nb);
  const blob = await exportNotebooks([notebookId]);
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  const map = await names();
  if (map[notebookId] && map[notebookId] !== name) await dir.removeEntry(map[notebookId]).catch(() => { /* もう無い */ });
  await setSetting(NAMES_KEY, { ...map, [notebookId]: name });
}

/** ノートブックを消したとき、フォルダのファイルも消す */
export async function removeNotebookFile(dir: DirLike, notebookId: string): Promise<void> {
  const map = await names();
  if (!map[notebookId]) return;
  await dir.removeEntry(map[notebookId]).catch(() => { /* もう無い */ });
  const { [notebookId]: _gone, ...rest } = map;
  await setSetting(NAMES_KEY, rest);
}

export interface NewerVersion {
  backup: Backup;
  entry: BackupEntry;
  /** ファイルの中のノートブックの更新日時 */
  updatedAt: number;
  /** この端末の更新日時（まだ無ければ null） */
  local: number | null;
  fileName: string;
}

/** フォルダの .zip を全部読み、この端末より新しいノートブックを返す（ノートブックごとに一番新しいもの） */
export async function scanNewer(dir: DirLike): Promise<NewerVersion[]> {
  const best = new Map<string, NewerVersion>();
  for await (const e of dir.values()) {
    if (e.kind !== 'file' || !e.name.toLowerCase().endsWith('.zip')) continue;
    let backup: Backup;
    try {
      backup = await readBackup(await (await dir.getFileHandle(e.name)).getFile());
    } catch {
      continue; // handnote のファイルでない・壊れている
    }
    for (const entry of backup.entries) {
      const updatedAt = entryUpdatedAt(entry);
      const prev = best.get(entry.notebook.id);
      if (prev && prev.updatedAt >= updatedAt) continue;
      best.set(entry.notebook.id, { backup, entry, updatedAt, local: null, fileName: e.name });
    }
  }
  const out: NewerVersion[] = [];
  for (const v of best.values()) {
    v.local = await notebookUpdatedAt(v.entry.notebook.id);
    if (v.local === null || v.updatedAt > v.local) out.push(v);
  }
  return out;
}
