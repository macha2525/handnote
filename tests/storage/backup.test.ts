import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveNotebook, saveSection, saveNote, putPdf, getPdf, listNotebooks, listSections, listNotes, getNote, _resetForTests,
} from '../../src/storage/db';
import { exportNotebooks, readBackup, importNotebook, backupFileName, BackupError } from '../../src/storage/backup';
import { putImage, getImage } from '../../src/storage/db';
import type { Note } from '../../src/model/types';

async function seed() {
  await saveNotebook({ id: 'nb1', title: '統計学入門', color: '#2E4B8A', kind: 'lecture', createdAt: 1 });
  await saveNotebook({ id: 'nb2', title: '研究法', color: '#3F6E70', kind: 'lecture', createdAt: 2 });
  await saveSection({ id: 's1', notebookId: 'nb1', order: 1, label: '第1回' });
  await saveSection({ id: 's2', notebookId: 'nb2', order: 1, label: '第1回' });
  const pdfId = await putPdf(new Blob([new Uint8Array([37, 80, 68, 70, 1, 2, 3])], { type: 'application/pdf' }));
  const note: Note = {
    id: 'n1', sectionId: 's1', title: 'スライド', background: 'plain', pdfId, updatedAt: 5,
    pages: [{ id: 'p1', source: { type: 'pdf', pdfPage: 1 }, width: 595, height: 842,
      strokes: [{ id: 'k1', tool: 'pen', color: '#1F2330', size: 2, points: [{ x: 1, y: 2, p: 0.5 }, { x: 3, y: 4, p: 0.6 }] }] }],
  };
  await saveNote(note);
  await saveNote({ id: 'n2', sectionId: 's2', title: '白紙', background: 'ruled', updatedAt: 6,
    pages: [{ id: 'p2', source: { type: 'blank' }, width: 595, height: 842, strokes: [] }] });
  return { pdfId };
}

beforeEach(async () => { await _resetForTests(); });

describe('backup', () => {
  it('round-trips everything: export all, wipe, import', async () => {
    const { pdfId } = await seed();
    const blob = await exportNotebooks();
    await _resetForTests();
    const b = await readBackup(blob);
    expect(b.entries.map(e => e.notebook.title)).toEqual(['統計学入門', '研究法']);
    for (const e of b.entries) await importNotebook(b, e, 'replace');
    expect((await listNotebooks()).map(n => n.id)).toEqual(['nb1', 'nb2']);
    expect((await listSections('nb1')).map(s => s.label)).toEqual(['第1回']);
    const n1 = await getNote('n1');
    expect(n1?.pages[0].strokes[0].points[1]).toEqual({ x: 3, y: 4, p: 0.6 });
    const pdf = await getPdf(pdfId);
    expect(new Uint8Array(await pdf!.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70, 1, 2, 3]));
  });

  it('exports only the chosen notebook', async () => {
    await seed();
    const b = await readBackup(await exportNotebooks(['nb2']));
    expect(b.entries.map(e => e.notebook.id)).toEqual(['nb2']);
    expect(Object.keys(b.pdfs)).toEqual([]);
  });

  it('replace overwrites the existing notebook and drops what the file does not have', async () => {
    await seed();
    const b = await readBackup(await exportNotebooks(['nb1']));
    await saveSection({ id: 's9', notebookId: 'nb1', order: 2, label: '第2回' });
    await saveNote({ id: 'n9', sectionId: 's1', title: '後から', background: 'plain', updatedAt: 9, pages: [] });
    await importNotebook(b, b.entries[0], 'replace');
    expect((await listSections('nb1')).map(s => s.id)).toEqual(['s1']);
    expect((await listNotes('s1')).map(n => n.id)).toEqual(['n1']);
  });

  it('copy keeps the existing notebook and adds a renamed one with new ids and its own pdf', async () => {
    const { pdfId } = await seed();
    const b = await readBackup(await exportNotebooks(['nb1']));
    const newId = await importNotebook(b, b.entries[0], 'copy');
    const all = await listNotebooks();
    expect(all).toHaveLength(3);
    const copy = all.find(n => n.id === newId)!;
    expect(copy.title).toBe('統計学入門（読み込み）');
    const secs = await listSections(newId);
    expect(secs).toHaveLength(1);
    expect(secs[0].id).not.toBe('s1');
    const notes = await listNotes(secs[0].id);
    expect(notes[0].id).not.toBe('n1');
    expect(notes[0].pdfId).not.toBe(pdfId);
    expect(await getPdf(notes[0].pdfId!)).toBeDefined();
    expect(await getNote('n1')).toBeDefined(); // 元のノートはそのまま
  });

  it('rejects a file that is not a handnote backup without changing anything', async () => {
    await seed();
    await expect(readBackup(new Blob(['hello']))).rejects.toBeInstanceOf(BackupError);
    const { zipSync, strToU8 } = await import('fflate');
    const other = new Blob([zipSync({ 'handnote.json': strToU8(JSON.stringify({ format: 'other', version: 1 })) })]);
    await expect(readBackup(other)).rejects.toBeInstanceOf(BackupError);
    const future = new Blob([zipSync({ 'handnote.json': strToU8(JSON.stringify({ format: 'handnote', version: 99, notebooks: [] })) })]);
    await expect(readBackup(future)).rejects.toThrow(/新しい/);
    expect(await listNotebooks()).toHaveLength(2);
  });

  it('names files with the date and a safe notebook name', () => {
    const d = new Date(2026, 11, 1);
    expect(backupFileName(null, d)).toBe('handnote_全部_2026-12-01.zip');
    expect(backupFileName('統計/学:入門?', d)).toBe('handnote_統計_学_入門__2026-12-01.zip');
  });

  it('carries pasted images, and gives a copied notebook its own images', async () => {
    await seed();
    const imgId = await putImage(new Blob([new Uint8Array([9, 9, 9])], { type: 'image/jpeg' }));
    const n = (await getNote('n2'))!;
    n.pages[0].images = [{ id: 'pi', imageId: imgId, x: 10, y: 10, w: 200, h: 100 }];
    await saveNote(n);
    const blob = await exportNotebooks(['nb2']);
    await _resetForTests();
    const b = await readBackup(blob);
    await importNotebook(b, b.entries[0], 'replace');
    const back = await getImage(imgId);
    expect(back?.type).toBe('image/jpeg');
    expect(new Uint8Array(await back!.arrayBuffer())).toEqual(new Uint8Array([9, 9, 9]));
    const copyId = await importNotebook(b, b.entries[0], 'copy');
    const secs = await listSections(copyId);
    const copied = (await listNotes(secs[0].id))[0];
    const newImg = copied.pages[0].images![0].imageId;
    expect(newImg).not.toBe(imgId);
    expect(await getImage(newImg)).toBeDefined();
  });
});
