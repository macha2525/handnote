// ファイルを端末に保存する。iPad は共有メニュー（「"ファイル"に保存」で OneDrive を選べる）、PC はダウンロード
export type SaveResult = 'shared' | 'downloaded' | 'cancelled';

/** 必ずボタンを押した直後に呼ぶ（Safari は操作の直後でないと共有メニューを開かない） */
export async function saveFile(blob: Blob, name: string): Promise<SaveResult> {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  const nav = navigator as Navigator & { canShare?(d: ShareData): boolean };
  if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      throw e;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}
