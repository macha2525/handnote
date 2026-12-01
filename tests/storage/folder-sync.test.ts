import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { saveNotebook, saveSection, saveNote, _resetForTests, getSetting, setSetting } from '../../src/storage/db';
import { exportNotebooks } from '../../src/storage/backup';
import {
  writeNotebookFile, removeNotebookFile, scanNewer, syncFileName, notebookUpdatedAt, type DirLike,
} from '../../src/storage/folder-sync';
import type { Note } from '../../src/model/types';

/** 中身をメモリに持つだけのフォルダ */
function fakeDir() {
  const files = new Map<string, Blob>();
  const dir: DirLike = {
    async *values() { for (const name of files.keys()) yield { kind: 'file' as const, name }; },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name) && !opts?.create) throw new DOMException('not found', 'NotFoundError');
      return {
        getFile: async () => new File([files.get(name) ?? new Blob()], name),
        createWritable: async () => {
          const parts: Blob[] = [];
          return { write: async (d: Blob) => { parts.push(d); }, close: async () => { files.set(name, new Blob(parts)); } };
        },
      };
    },
    async removeEntry(name: string) { files.delete(name); },
  };
  return { dir, files };
}
const note = (id: string, sectionId: string, updatedAt: number): Note =>
  ({ id, sectionId, title: id, background: 'plain', updatedAt, pages: [] });

beforeEach(async () => {
  await _resetForTests();
  await saveNotebook({ id: 'nb1abcdefgh', title: '統計学入門', color: '#2E4B8A', kind: 'lecture', createdAt: 1 });
  await saveSection({ id: 's1', notebookId: 'nb1abcdefgh', order: 1, label: '第1回' });
  await saveNote(note('n1', 's1', 100));
});

describe('folder sync', () => {
  it('names the file by notebook title and id, safely', () => {
    expect(syncFileName({ id: 'nb1abcdefgh', title: '統計/学:入門' })).toBe('handnote_統計_学_入門_nb1abcde.zip');
  });

  it('notebook time is the newest note time', async () => {
    expect(await notebookUpdatedAt('nb1abcdefgh')).toBe(100);
  });

  it('writes one file per notebook, overwrites it, and removes the old name after a rename', async () => {
    const { dir, files } = fakeDir();
    await writeNotebookFile(dir, 'nb1abcdefgh');
    await writeNotebookFile(dir, 'nb1abcdefgh');
    expect([...files.keys()]).toEqual(['handnote_統計学入門_nb1abcde.zip']);
    await saveNotebook({ id: 'nb1abcdefgh', title: '心理統計法', color: '#2E4B8A', kind: 'lecture', createdAt: 1 });
    await writeNotebookFile(dir, 'nb1abcdefgh');
    expect([...files.keys()]).toEqual(['handnote_心理統計法_nb1abcde.zip']);
    await removeNotebookFile(dir, 'nb1abcdefgh');
    expect(files.size).toBe(0);
  });

  it('does not offer its own file back, but offers a newer file (e.g. from the iPad)', async () => {
    const { dir, files } = fakeDir();
    await writeNotebookFile(dir, 'nb1abcdefgh');
    expect(await scanNewer(dir)).toEqual([]);
    // iPad で書き足して書き出したもの
    await saveNote(note('n1', 's1', 500));
    files.set('handnote_統計学入門_2026-12-03.zip', await exportNotebooks(['nb1abcdefgh']));
    await saveNote(note('n1', 's1', 100)); // PC の手元は古いまま
    const found = await scanNewer(dir);
    expect(found).toHaveLength(1);
    expect(found[0].entry.notebook.id).toBe('nb1abcdefgh');
    expect(found[0].updatedAt).toBe(500);
    expect(found[0].local).toBe(100);
  });

  it('offers notebooks that are not on this PC yet, picks the newest of several files, and skips broken files', async () => {
    const { dir, files } = fakeDir();
    await saveNotebook({ id: 'nb2', title: '研究法', color: '#3F6E70', kind: 'lecture', createdAt: 1 });
    await saveSection({ id: 's2', notebookId: 'nb2', order: 1, label: '第1回' });
    await saveNote(note('n2', 's2', 300));
    files.set('a.zip', await exportNotebooks(['nb2']));
    await saveNote(note('n2', 's2', 400));
    files.set('b.zip', await exportNotebooks(['nb2']));
    files.set('broken.zip', new Blob(['x']));
    files.set('memo.txt', new Blob(['x']));
    await _resetForTests(); // この PC にはまだ何もない
    const found = await scanNewer(dir);
    expect(found.map(f => [f.entry.notebook.id, f.updatedAt, f.local])).toEqual([['nb2', 400, null]]);
  });

  it('settings remember values', async () => {
    await setSetting('x', { a: 1 });
    expect(await getSetting('x')).toEqual({ a: 1 });
  });
});
