// 書き出しと読み込み：ノートブックを1つの .zip にまとめ、OneDrive などに置いて戻せるようにする
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Note, Notebook, Section } from '../model/types';
import { newId } from '../model/ids';
import {
  deleteNotebook, getNotebook, getPdf, listNotebooks, listNotes, listSections, putPdfWithId, saveNote, saveNotebook,
  saveSection,
} from './db';

const FORMAT = 'handnote';
const VERSION = 1;
const JSON_NAME = 'handnote.json';

export interface BackupEntry { notebook: Notebook; sections: Section[]; notes: Note[]; }
export interface Backup { exportedAt: number; entries: BackupEntry[]; pdfs: Record<string, Uint8Array>; }

/** 読み込めないファイル。message はそのまま画面に出せる文言 */
export class BackupError extends Error {
  constructor(message: string) { super(message); this.name = 'BackupError'; }
}

async function bytes(b: Blob): Promise<Uint8Array> {
  if (typeof b.arrayBuffer === 'function') return new Uint8Array(await b.arrayBuffer());
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(new Uint8Array(r.result as ArrayBuffer)); r.onerror = () => rej(r.error);
    r.readAsArrayBuffer(b);
  });
}

/** ノートブックを書き出す。ids を省くと全部 */
export async function exportNotebooks(ids?: string[]): Promise<Blob> {
  const notebooks = ids
    ? (await Promise.all(ids.map(getNotebook))).filter((n): n is Notebook => !!n)
    : await listNotebooks();
  const entries: BackupEntry[] = [];
  const files: Zippable = {};
  for (const notebook of notebooks) {
    const sections = await listSections(notebook.id);
    const notes = (await Promise.all(sections.map(s => listNotes(s.id)))).flat();
    for (const n of notes) {
      if (!n.pdfId || files[`pdfs/${n.pdfId}.pdf`]) continue;
      const pdf = await getPdf(n.pdfId);
      // PDF はもともと圧縮されているので、そのまま入れる
      if (pdf) files[`pdfs/${n.pdfId}.pdf`] = [await bytes(pdf), { level: 0 }];
    }
    entries.push({ notebook, sections, notes });
  }
  const doc = { format: FORMAT, version: VERSION, exportedAt: Date.now(), notebooks: entries };
  files[JSON_NAME] = strToU8(JSON.stringify(doc));
  return new Blob([zipSync(files)], { type: 'application/zip' });
}

/** ファイルを読んで中身を確かめる。この時点では何も保存しない */
export async function readBackup(file: Blob): Promise<Backup> {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(await bytes(file));
  } catch {
    throw new BackupError('このファイルは読み込めません。handnote で書き出したファイルを選んでください');
  }
  const json = unzipped[JSON_NAME];
  if (!json) throw new BackupError('このファイルは読み込めません。handnote で書き出したファイルを選んでください');
  let doc: { format?: unknown; version?: unknown; exportedAt?: unknown; notebooks?: unknown };
  try {
    doc = JSON.parse(strFromU8(json));
  } catch {
    throw new BackupError('ファイルが壊れているため読み込めません');
  }
  if (doc.format !== FORMAT) throw new BackupError('このファイルは読み込めません。handnote で書き出したファイルを選んでください');
  if (typeof doc.version !== 'number' || doc.version > VERSION) {
    throw new BackupError('新しい版のアプリで書き出されたファイルです。アプリを開き直して更新してから読み込んでください');
  }
  if (!Array.isArray(doc.notebooks)) throw new BackupError('ファイルが壊れているため読み込めません');
  const entries = doc.notebooks.filter((e): e is BackupEntry =>
    !!e && typeof e.notebook?.id === 'string' && typeof e.notebook?.title === 'string'
    && Array.isArray(e.sections) && Array.isArray(e.notes));
  const pdfs: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(unzipped)) {
    const m = /^pdfs\/(.+)\.pdf$/.exec(name);
    if (m) pdfs[m[1]] = data;
  }
  return { exportedAt: typeof doc.exportedAt === 'number' ? doc.exportedAt : 0, entries, pdfs };
}

/**
 * 1冊を取り込む。replace：同じ id のノートブックを消して入れ替える。copy：id を振り直し、別の1冊として足す。
 * 取り込んだノートブックの id を返す
 */
export async function importNotebook(b: Backup, e: BackupEntry, mode: 'replace' | 'copy'): Promise<string> {
  const pdfBlob = (id: string) => new Blob([b.pdfs[id] as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
  if (mode === 'replace') {
    await deleteNotebook(e.notebook.id);
    for (const n of e.notes) if (n.pdfId && b.pdfs[n.pdfId]) await putPdfWithId(n.pdfId, pdfBlob(n.pdfId));
    await saveNotebook(e.notebook);
    for (const s of e.sections) await saveSection(s);
    for (const n of e.notes) await saveNote(n);
    return e.notebook.id;
  }
  const nbId = newId();
  const sectionIds = new Map(e.sections.map(s => [s.id, newId()]));
  const pdfIds = new Map<string, string>();
  for (const n of e.notes) {
    if (!n.pdfId || !b.pdfs[n.pdfId] || pdfIds.has(n.pdfId)) continue;
    const id = newId();
    await putPdfWithId(id, pdfBlob(n.pdfId));
    pdfIds.set(n.pdfId, id);
  }
  await saveNotebook({ ...e.notebook, id: nbId, title: `${e.notebook.title}（読み込み）`, createdAt: Date.now() });
  for (const s of e.sections) await saveSection({ ...s, id: sectionIds.get(s.id)!, notebookId: nbId });
  for (const n of e.notes) {
    const sectionId = sectionIds.get(n.sectionId);
    if (!sectionId) continue;
    await saveNote({ ...n, id: newId(), sectionId, pdfId: n.pdfId ? pdfIds.get(n.pdfId) : undefined });
  }
  return nbId;
}

/** 書き出すファイルの名前。notebookTitle が null なら全部 */
export function backupFileName(notebookTitle: string | null, now = new Date()): string {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const name = notebookTitle === null ? '全部' : notebookTitle.replace(/[\\/:*?"<>|\s]/g, '_');
  return `handnote_${name}_${day}.zip`;
}
