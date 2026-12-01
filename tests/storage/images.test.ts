import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { openDB } from 'idb';
import {
  putImage, putImageWithId, getImage, saveNote, deleteNote, getNote, listNotebooks, _resetForTests,
} from '../../src/storage/db';
import type { Note } from '../../src/model/types';

const png = () => new Blob([new Uint8Array([137, 80, 78, 71, 1, 2])], { type: 'image/png' });

beforeEach(async () => { await _resetForTests(); });

describe('images in the database', () => {
  it('saves and reads an image with its type', async () => {
    const id = await putImage(png());
    const b = await getImage(id);
    expect(b?.type).toBe('image/png');
    expect(new Uint8Array(await b!.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71, 1, 2]));
    await putImageWithId('fixed', png());
    expect(await getImage('fixed')).toBeDefined();
  });

  it('deleting a note deletes the images placed on it', async () => {
    const a = await putImage(png()), b = await putImage(png()), keep = await putImage(png());
    const note: Note = {
      id: 'n', sectionId: 's', title: 't', background: 'plain', updatedAt: 1,
      pages: [
        { id: 'p1', source: { type: 'blank' }, width: 595, height: 842, strokes: [], images: [{ id: 'i1', imageId: a, x: 0, y: 0, w: 100, h: 50 }] },
        { id: 'p2', source: { type: 'blank' }, width: 595, height: 842, strokes: [], images: [{ id: 'i2', imageId: b, x: 0, y: 0, w: 100, h: 50 }] },
      ],
    };
    await saveNote(note);
    await deleteNote('n');
    expect(await getNote('n')).toBeUndefined();
    expect(await getImage(a)).toBeUndefined();
    expect(await getImage(b)).toBeUndefined();
    expect(await getImage(keep)).toBeDefined();
  });

  it('upgrades a database made by the earlier version without losing data', async () => {
    await _resetForTests();
    const old = await openDB('handnote', 1, {
      upgrade(d) {
        d.createObjectStore('notebooks', { keyPath: 'id' });
        d.createObjectStore('sections', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        d.createObjectStore('notes', { keyPath: 'id' }).createIndex('sectionId', 'sectionId');
        d.createObjectStore('pdfs', { keyPath: 'id' });
      },
    });
    await old.put('notebooks', { id: 'nb', title: '前からある', color: '#2E4B8A', kind: 'lecture', createdAt: 1 });
    old.close();
    expect((await listNotebooks()).map(n => n.title)).toEqual(['前からある']);
    expect(await getImage(await putImage(png()))).toBeDefined();
  });
});
