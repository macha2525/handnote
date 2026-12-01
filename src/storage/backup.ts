// 書き出しと読み込み：ノートブックを1つの .zip にまとめ、OneDrive などに置いて戻せるようにする
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Note, Notebook, Section } from '../model/types';
import { newId } from '../model/ids';
import {
  deleteNotebook, getImage, getNotebook, getPdf, listNotebooks, listNotes, listSections, putImageWithId, putPdfWithId,
  saveNote, saveNotebook, saveSection,
} from './db';

const FORMAT = 'handnote';
const VERSION = 1;
const JSON_NAME = 'handnote.json';

export interface BackupEntry { notebook: Notebook; sections: Section[]; notes: Note[]; }
export interface Backup {
  exportedAt: number; entries: BackupEntry[]; pdfs: Record<string, Uint8Array>;
  /** 貼り付けた画像。id → 中身と種類 */
  images: Record<string, { data: Uint8Array; type: string }>;
}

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
    const seen = new Set<string>();
    for (const n of notes) for (const p of n.pages) for (const im of p.images ?? []) {
      if (seen.has(im.imageId)) continue;
      seen.add(im.imageId);
      const img = await getImage(im.imageId);
      // 画像も、もともと圧縮されているのでそのまま入れる
      if (img) files[`images/${im.imageId}.${extOf(img.type)}`] = [await bytes(img), { level: 0 }];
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
  const images: Backup['images'] = {};
  for (const [name, data] of Object.entries(unzipped)) {
    const m = /^pdfs\/(.+)\.pdf$/.exec(name);
    if (m) pdfs[m[1]] = data;
    const im = /^images\/(.+)\.(png|jpg|gif|webp)$/.exec(name);
    if (im) images[im[1]] = { data, type: im[2] === 'jpg' ? 'image/jpeg' : `image/${im[2]}` };
  }
  return { exportedAt: typeof doc.exportedAt === 'number' ? doc.exportedAt : 0, entries, pdfs, images };
}

/**
 * 1冊を取り込む。replace：同じ id のノートブックを消して入れ替える。copy：id を振り直し、別の1冊として足す。
 * 取り込んだノートブックの id を返す
 */
export async function importNotebook(b: Backup, e: BackupEntry, mode: 'replace' | 'copy'): Promise<string> {
  const pdfBlob = (id: string) => new Blob([b.pdfs[id] as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
  const imgBlob = (id: string) => new Blob([b.images[id].data as Uint8Array<ArrayBuffer>], { type: b.images[id].type });
  const placed = (n: Note) => n.pages.flatMap(p => p.images ?? []);
  if (mode === 'replace') {
    await deleteNotebook(e.notebook.id);
    for (const n of e.notes) if (n.pdfId && b.pdfs[n.pdfId]) await putPdfWithId(n.pdfId, pdfBlob(n.pdfId));
    for (const n of e.notes) for (const im of placed(n)) if (b.images[im.imageId]) await putImageWithId(im.imageId, imgBlob(im.imageId));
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
  const imageIds = new Map<string, string>();
  for (const n of e.notes) for (const im of placed(n)) {
    if (!b.images[im.imageId] || imageIds.has(im.imageId)) continue;
    const id = newId();
    await putImageWithId(id, imgBlob(im.imageId));
    imageIds.set(im.imageId, id);
  }
  await saveNotebook({ ...e.notebook, id: nbId, title: `${e.notebook.title}（読み込み）`, createdAt: Date.now() });
  for (const s of e.sections) await saveSection({ ...s, id: sectionIds.get(s.id)!, notebookId: nbId });
  for (const n of e.notes) {
    const sectionId = sectionIds.get(n.sectionId);
    if (!sectionId) continue;
    const pages = n.pages.map(p => (p.images ? {
      ...p, images: p.images.map(im => ({ ...im, imageId: imageIds.get(im.imageId) ?? im.imageId })),
    } : p));
    await saveNote({ ...n, id: newId(), sectionId, pages, pdfId: n.pdfId ? pdfIds.get(n.pdfId) : undefined });
  }
  return nbId;
}

function extOf(type: string): string {
  return type === 'image/jpeg' ? 'jpg' : type === 'image/gif' ? 'gif' : type === 'image/webp' ? 'webp' : 'png';
}

/** 書き出すファイルの名前。notebookTitle が null なら全部 */
export function backupFileName(notebookTitle: string | null, now = new Date()): string {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const name = notebookTitle === null ? '全部' : notebookTitle.replace(/[\\/:*?"<>|\s]/g, '_');
  return `handnote_${name}_${day}.zip`;
}
