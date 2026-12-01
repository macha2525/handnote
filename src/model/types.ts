export type NotebookKind = 'lecture' | 'qualification';
export interface Notebook { id: string; title: string; color: string; kind: NotebookKind; createdAt: number; }
/** label: "第1回" / "第1章" */
export interface Section { id: string; notebookId: string; order: number; label: string; }
export type Background = 'plain' | 'ruled' | 'grid';
/** ページ座標, 筆圧 p は 0..1 */
export interface StrokePoint { x: number; y: number; p: number; }
export type InkTool = 'pen' | 'highlighter';
/** memo：暗記ペン・暗記マーカーの線（赤シートをオンにすると隠れる） */
export interface Stroke { id: string; tool: InkTool; color: string; size: number; points: StrokePoint[]; memo?: true; }
export type PageSource = { type: 'blank' } | { type: 'pdf'; pdfPage: number };
/** 文字の箱（ページ座標, pt）。from：ページをまたいで続く場合の、前の箱の id */
export type TextSize = 's' | 'm' | 'l';
export interface TextBox {
  id: string; x: number; y: number; w: number; text: string;
  size: TextSize; color: string; bold: boolean; from?: string;
}
/** 貼り付けた画像（ページ座標, pt）。imageId は IndexedDB の images の id */
export interface PageImage { id: string; imageId: string; x: number; y: number; w: number; h: number; }
export interface Page {
  id: string; source: PageSource; width: number; height: number; strokes: Stroke[];
  texts?: TextBox[]; images?: PageImage[];
}
export interface Note { id: string; sectionId: string; title: string; background: Background; pdfId?: string; pages: Page[]; updatedAt: number; }

/** 白紙ページの大きさ（A4相当, pt） */
export const A4 = { width: 595, height: 842 } as const;
