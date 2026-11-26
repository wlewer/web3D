/**
 * panel-kit.js 的类型声明。
 * 内核刻意保持框架无关的纯 JS（demo 与 app 共用同一份文件，不做二次编译），
 * 所以这里只声明 TS 侧真正会碰到的表面，不追求把画布细节写全。
 */
export interface Skin {
  label: string;
  bg: string;
  bg2: string;
  fg: string;
  dim: string;
  accent: string;
  rule: string;
  frame: string;
  warn?: string;
  css: string;
}

export interface Block {
  kind: string;
  [prop: string]: any;
}

export interface TemplateDef {
  label: string;
  skin?: string;
  blocks: string[];
  kind?: string;
  fromServer?: boolean;
  [prop: string]: any;
}

export interface CardSpec {
  title?: string;
  subtitle?: string;
  text?: string;
  poster?: string | null;
  video?: string | null;
  narration?: { text?: string; audio?: string | null };
  audio?: string | null;
  chapters?: { label: string; body?: string }[];
  links?: { label: string; href?: string }[];
  template?: string;
  skin?: string;
  blocks?: string[];
  [prop: string]: any;
}

/** buildSpec 的输出：已按模板与皮肤展开、可直接交给任一出口渲染的规格 */
export interface RenderedSpec {
  /** 实际生效的模板名 */
  template: string;
  /** 已解析成具体色值的皮肤对象（不是皮肤名） */
  skin: Skin;
  /** 展开后的区块序列（顺序即布局顺序） */
  blocks: Block[];
  [prop: string]: any;
}

export interface DomOutput {
  /** 宿主 CSS 里的皮肤类名（如 'theme-glass'）——注意 DOM 出口的配色依赖宿主 CSS */
  css: string;
  media: string;
  body: string;
}

/** 画布出口返回每个区块占用的矩形（视频子网格据此精确对位） */
export type CanvasRects = Record<string, { x: number; y: number; w: number; h: number }>;

export declare const SKINS: Record<string, Skin>;
export declare const BLOCKS: Record<string, any>;
export declare const TEMPLATES: Record<string, TemplateDef>;

export declare function registerBlock(kind: string, def: any): void;

/** 区块中文名与模板自带尺寸（版式形状是设计的一部分） */
export declare const BLOCK_LABELS: Record<string, string>;
export declare function blockLabel(name: string): string;
export declare function templateSize(name: string): [number, number] | null;

/** 扁平文本 → 结构化内容（2D 与世界坐标共用同一套解析规则） */
export declare function parsePairs(s?: string): { k: string; v: string }[] | null;
export declare function parseList(s?: string): string[] | null;
export declare function parseTimeline(s?: string): { year: string; label: string }[] | null;
export declare function parseCompare(s?: string): { left: { title: string; text: string }; right: { title: string; text: string } } | null;
export declare function resolvePanel3d(ann: Record<string, any>, out?: Record<string, any>): {
  mount: string;
  normal: number[];
  offsetM: number;
  size?: [number, number];
  fallback?: boolean;
};
export declare function resolveCardContent(ann: Record<string, any>, out?: Record<string, any>): {
  meta: { k: string; v: string }[] | null;
  tags: string[] | null;
  timeline: { year: string; label: string }[] | null;
  gallery: string[] | null;
  compare: { left: { title: string; text: string }; right: { title: string; text: string } } | null;
};
export declare function listBlocks(): string[];
export declare function registerTemplate(id: string, def: TemplateDef): void;
export declare function listTemplates(): string[];

export declare function buildSpec(card: CardSpec, opts?: Record<string, any>): RenderedSpec;
export declare function renderDom(spec: RenderedSpec): DomOutput;
export declare function loadImg(url: string | null | undefined): Promise<HTMLImageElement | null>;
export declare function renderCanvas(spec: RenderedSpec, ctx: CanvasRenderingContext2D, W: number, H: number): Promise<CanvasRects>;
