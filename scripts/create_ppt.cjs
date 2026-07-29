const pptxgen = require("pptxgenjs");
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const sharp = require("sharp");
const path = require("path");
const fs = require("fs");

(async () => {

// ==================== COLOR PALETTE (Deep Tech Dark Theme) ====================
const C = {
  BG_DARK: "0B1120",
  BG_CARD: "1A2332",
  BG_CARD_HOVER: "1E2D3D",
  CYAN: "06B6D4",
  CYAN_DARK: "0891B2",
  CYAN_DIM: "0E7490",
  PURPLE: "8B5CF6",
  PURPLE_DARK: "7C3AED",
  TEXT_PRIMARY: "F1F5F9",
  TEXT_SECONDARY: "94A3B8",
  TEXT_MUTED: "64748B",
  SUCCESS: "10B981",
  SUCCESS_DARK: "059669",
  WARNING: "F59E0B",
  WHITE: "FFFFFF",
  LINE: "1E293B",
};

// ==================== ICON HELPER ====================
const {
  FaCubes, FaBrain, FaRocket, FaMobileAlt, FaDollarSign,
  FaShieldAlt, FaRoad, FaLayerGroup, FaUsers, FaCheckCircle,
  FaChartLine, FaStar, FaGlobe, FaPaintBrush, FaCogs,
  FaArrowRight, FaPlay, FaServer, FaCloud, FaDesktop,
  FaWeixin, FaApple, FaAndroid, FaSearchDollar
} = require("react-icons/fa");

const {
  Md3dRotation, MdDevices, MdCode, MdPalette,
  MdSpeed, MdSecurity, MdCloudQueue, MdAutoFixHigh,
  MdPrecisionManufacturing, MdApi, MdInsights
} = require("react-icons/md");

const {
  HiCube, HiChip, HiLightningBolt, HiTemplate
} = require("react-icons/hi");

function renderIconSvg(IconComponent, color = "#FFFFFF", size = 256) {
  return ReactDOMServer.renderToStaticMarkup(
    React.createElement(IconComponent, { color, size: String(size) })
  );
}

async function iconToBase64Png(IconComponent, color, size = 256) {
  const svg = renderIconSvg(IconComponent, color, size);
  const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
  return "image/png;base64," + pngBuffer.toString("base64");
}

// ==================== REUSABLE HELPERS ====================
function makeShadow() {
  return { type: "outer", color: "000000", blur: 8, offset: 3, angle: 135, opacity: 0.3 };
}

async function addIconCircle(slide, x, y, size, Icon, iconColor, bgColor) {
  const iconData = await iconToBase64Png(Icon, iconColor);
  slide.addShape(slide._slideLayout ? "OVAL" : "OVAL", {
    x, y, w: size, h: size,
    fill: { color: bgColor },
    shape: pres.shapes ? "OVAL" : undefined,
  });
  const padding = size * 0.25;
  slide.addImage({ data: iconData, x: x + padding, y: y + padding, w: size - padding * 2, h: size - padding * 2 });
}

// ==================== CREATE PRESENTATION ====================
const pres = new pptxgen();
pres.layout = "LAYOUT_16x9";
pres.author = "Web3D Team";
pres.title = "Web3D - AI 3D内容生成与管理平台";

function addCard(slide, x, y, w, h, opts = {}) {
  const { fill = C.BG_CARD, shadow = true } = opts;
  slide.addShape(pres.shapes.RECTANGLE, {
    x, y, w, h,
    fill: { color: fill },
    shadow: shadow ? makeShadow() : undefined,
  });
}

// ==================== SLIDE 1: 封面 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  // Large decorative circle in background
  slide.addShape(pres.shapes.OVAL, {
    x: 5.5, y: -1.5, w: 7, h: 7,
    fill: { color: C.CYAN_DARK, transparency: 92 },
  });
  slide.addShape(pres.shapes.OVAL, {
    x: -2, y: 3, w: 5, h: 5,
    fill: { color: C.PURPLE, transparency: 90 },
  });

  // Main title
  slide.addText("Web3D", {
    x: 0.8, y: 1.2, w: 8, h: 1.2,
    fontSize: 64, fontFace: "Arial Black", color: C.CYAN,
    bold: true, margin: 0,
  });

  // Subtitle
  slide.addText("AI 3D 内容生成与管理平台", {
    x: 0.8, y: 2.4, w: 8, h: 0.7,
    fontSize: 28, fontFace: "Arial", color: C.TEXT_PRIMARY,
    margin: 0,
  });

  // Tagline
  slide.addText("一张图片 → 高精度3D模型 → 多端交互展示 → 商业变现", {
    x: 0.8, y: 3.2, w: 8, h: 0.5,
    fontSize: 16, fontFace: "Calibri", color: C.TEXT_SECONDARY,
    margin: 0,
  });

  // Divider line
  slide.addShape(pres.shapes.LINE, {
    x: 0.8, y: 3.9, w: 2.5, h: 0,
    line: { color: C.CYAN, width: 3 },
  });

  // Stats badges
  const badges = [
    { value: "6", label: "AI引擎", x: 0.8 },
    { value: "4", label: "渲染引擎", x: 2.5 },
    { value: "3", label: "端覆盖", x: 4.2 },
    { value: "98", label: "分评价", x: 5.9 },
  ];
  badges.forEach((b) => {
    slide.addText(b.value, {
      x: b.x, y: 4.3, w: 1.2, h: 0.6,
      fontSize: 32, fontFace: "Arial Black", color: C.CYAN,
      bold: true, align: "center", margin: 0,
    });
    slide.addText(b.label, {
      x: b.x, y: 4.85, w: 1.2, h: 0.35,
      fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      align: "center", margin: 0,
    });
  });

  // Bottom text
  slide.addText("商业计划书  |  2026年7月", {
    x: 0.8, y: 5.2, w: 5, h: 0.3,
    fontSize: 12, fontFace: "Calibri", color: C.TEXT_MUTED,
    margin: 0,
  });
}

// ==================== SLIDE 2: 项目定位 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  // Section number
  slide.addText("01", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("项目定位", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  // Title
  slide.addText("重新定义 3D 内容的\n创作与交付方式", {
    x: 0.5, y: 0.7, w: 9, h: 1.2,
    fontSize: 32, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, lineSpacingMultiple: 1.2, margin: 0,
  });

  // 3 value cards
  const cards = [
    {
      title: "AI 驱动生成",
      desc: "一张图片即可生成\n高精度3D模型\n6大顶级引擎一键切换",
      icon: FaBrain,
    },
    {
      title: "全平台渲染",
      desc: "Web/小程序/App三端\n统一渲染管线\n亿级点云流畅60FPS",
      icon: FaGlobe,
    },
    {
      title: "商业闭环变现",
      desc: "SaaS订阅+白标定制\n+模板市场+插件生态\n从创作到交付全链路",
      icon: FaRocket,
    },
  ];

  for (let i = 0; i < 3; i++) {
    const cx = 0.5 + i * 3.1;
    const card = cards[i];

    addCard(slide, cx, 2.2, 2.9, 2.6);

    const iconData = await iconToBase64Png(card.icon, "#06B6D4");
    slide.addImage({ data: iconData, x: cx + 0.25, y: 2.4, w: 0.45, h: 0.45 });

    slide.addText(card.title, {
      x: cx + 0.85, y: 2.4, w: 1.8, h: 0.45,
      fontSize: 18, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true,
      valign: "middle", margin: 0,
    });

    slide.addText(card.desc, {
      x: cx + 0.25, y: 3.05, w: 2.4, h: 1.6,
      fontSize: 13, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      lineSpacingMultiple: 1.6, margin: 0,
    });
  }

  // Bottom stat
  slide.addText("目标：成为国内领先的 AI 3D 内容生成与管理基础设施平台", {
    x: 0.5, y: 5.0, w: 9, h: 0.5,
    fontSize: 14, fontFace: "Calibri", color: C.CYAN,
    italic: true, margin: 0,
  });
}

// ==================== SLIDE 3: 市场痛点与机遇 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("02", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("市场痛点与机遇", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("3D 内容市场正在爆发式增长", {
    x: 0.5, y: 0.65, w: 9, h: 0.7,
    fontSize: 28, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  // Left: Pain Points
  addCard(slide, 0.5, 1.55, 4.3, 3.6);
  slide.addText("行业痛点", {
    x: 0.75, y: 1.7, w: 3.5, h: 0.45,
    fontSize: 18, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
  });

  const painPoints = [
    { title: "制作成本高", desc: "单个3D模型动辄数千元，周期数周" },
    { title: "技术门槛高", desc: "Blender/Maya等工具学习曲线陡峭" },
    { title: "展示体验差", desc: "传统2D图片无法满足交互需求" },
    { title: "多端适配难", desc: "PC/手机/小程序渲染方案割裂" },
    { title: "变现路径长", desc: "从3D资产到商业交付链路断裂" },
  ];

  painPoints.forEach((p, i) => {
    const py = 2.25 + i * 0.57;
    slide.addShape(pres.shapes.RECTANGLE, {
      x: 0.75, y: py + 0.1, w: 0.08, h: 0.35,
      fill: { color: C.PURPLE },
    });
    slide.addText(p.title, {
      x: 1.0, y: py, w: 1.5, h: 0.28,
      fontSize: 13, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
    });
    slide.addText(p.desc, {
      x: 1.0, y: py + 0.25, w: 3.5, h: 0.25,
      fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY, margin: 0,
    });
  });

  // Right: Market Opportunity
  addCard(slide, 5.2, 1.55, 4.3, 3.6);
  slide.addText("市场机遇", {
    x: 5.45, y: 1.7, w: 3.5, h: 0.45,
    fontSize: 18, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
  });

  // Market stat callouts
  const stats = [
    { value: "$57B", label: "全球3D渲染市场\n(2028年预测)", color: C.CYAN },
    { value: "35%", label: "年复合增长率\n(CAGR 2024-2028)", color: C.SUCCESS },
    { value: "200M+", label: "微信小程序月活\n潜在触达用户", color: C.PURPLE },
  ];

  stats.forEach((s, i) => {
    const sy = 2.2 + i * 1.0;
    slide.addText(s.value, {
      x: 5.45, y: sy, w: 1.8, h: 0.55,
      fontSize: 32, fontFace: "Arial Black", color: s.color,
      bold: true, margin: 0,
    });
    slide.addText(s.label, {
      x: 5.45, y: sy + 0.55, w: 3.5, h: 0.4,
      fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      lineSpacingMultiple: 1.3, margin: 0,
    });
  });
}

// ==================== SLIDE 4: 核心产品架构 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("03", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("核心产品架构", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("全栈技术架构，从生成到交付", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  // Architecture layers (top to bottom)
  const layers = [
    {
      label: "应用层",
      color: C.CYAN,
      items: ["Web 端 (React)", "微信小程序 (9页)", "Capacitor App"],
      y: 1.5,
    },
    {
      label: "AI 引擎层",
      color: C.PURPLE,
      items: ["腾讯混元3D", "TRELLIS.2", "Gamba", "通义3D", "TripoSR", "ImageToSTL"],
      y: 2.3,
    },
    {
      label: "渲染引擎层",
      color: C.SUCCESS,
      items: ["Visionary (WebGPU)", "Forge (WebGL2)", "Spark 2.0", "gsplat (兜底)"],
      y: 3.1,
    },
    {
      label: "CMS 管理层",
      color: C.WARNING,
      items: ["页面构建器", "区块编辑器", "主题引擎", "多租户白标"],
      y: 3.9,
    },
    {
      label: "基础设施层",
      color: C.TEXT_SECONDARY,
      items: ["FastAPI 后端", "PostgreSQL", "腾讯云存储", "JWT 认证"],
      y: 4.7,
    },
  ];

  layers.forEach((layer) => {
    // Layer label
    slide.addShape(pres.shapes.RECTANGLE, {
      x: 0.5, y: layer.y, w: 1.3, h: 0.55,
      fill: { color: layer.color, transparency: 20 },
    });
    slide.addText(layer.label, {
      x: 0.5, y: layer.y, w: 1.3, h: 0.55,
      fontSize: 11, fontFace: "Arial", color: layer.color,
      bold: true, align: "center", valign: "middle", margin: 0,
    });

    // Items
    const itemW = 7.4 / layer.items.length;
    layer.items.forEach((item, i) => {
      const ix = 2.1 + i * (itemW + 0.1);
      addCard(slide, ix, layer.y, itemW, 0.55, { fill: C.BG_CARD });
      slide.addText(item, {
        x: ix + 0.1, y: layer.y, w: itemW - 0.2, h: 0.55,
        fontSize: 11, fontFace: "Calibri", color: C.TEXT_PRIMARY,
        align: "center", valign: "middle", margin: 0,
      });
    });
  });

  // Arrow connectors (vertical lines)
  for (let i = 0; i < layers.length - 1; i++) {
    slide.addShape(pres.shapes.LINE, {
      x: 1.15, y: layers[i].y + 0.55, w: 0, h: 0.15,
      line: { color: C.LINE, width: 1 },
    });
  }
}

// ==================== SLIDE 5: 6大AI生成引擎 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("04", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("AI 生成引擎矩阵", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("6 大顶级 AI 引擎，一键切换", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  const engines = [
    { name: "腾讯混元 3D", mode: "云端 API", desc: "国产高精度\n标准/专业/极速版", color: C.CYAN, icon: FaCloud },
    { name: "TRELLIS.2", mode: "GPU 推理", desc: "Microsoft 结构化\n高质量网格生成", color: C.PURPLE, icon: MdPrecisionManufacturing },
    { name: "Gamba", mode: "GPU 推理", desc: "单图 → 3DGS\n高质量重建", color: C.SUCCESS, icon: Md3dRotation },
    { name: "阿里通义 3D", mode: "云端 API", desc: "多版本支持\n企业级稳定性", color: C.WARNING, icon: MdAutoFixHigh },
    { name: "TripoSR", mode: "CPU/GPU", desc: "Stability AI\n快速重建降级可用", color: C.CYAN, icon: MdSpeed },
    { name: "ImageToSTL", mode: "CPU", desc: "图片浮雕生成\n3D打印就绪", color: C.PURPLE, icon: HiCube },
  ];

  for (let i = 0; i < engines.length; i++) {
    const e = engines[i];
    const col = i % 3;
    const row = Math.floor(i / 3);
    const cx = 0.5 + col * 3.1;
    const cy = 1.5 + row * 1.95;

    addCard(slide, cx, cy, 2.9, 1.75);

    // Color accent bar at top
    slide.addShape(pres.shapes.RECTANGLE, {
      x: cx, y: cy, w: 2.9, h: 0.06,
      fill: { color: e.color },
    });

    const iconData = await iconToBase64Png(e.icon, "#" + e.color);
    slide.addImage({ data: iconData, x: cx + 0.2, y: cy + 0.25, w: 0.35, h: 0.35 });

    slide.addText(e.name, {
      x: cx + 0.65, y: cy + 0.2, w: 2.0, h: 0.3,
      fontSize: 15, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
    });

    slide.addText(e.mode, {
      x: cx + 0.65, y: cy + 0.48, w: 2.0, h: 0.2,
      fontSize: 10, fontFace: "Calibri", color: e.color, margin: 0,
    });

    slide.addText(e.desc, {
      x: cx + 0.2, y: cy + 0.85, w: 2.5, h: 0.8,
      fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      lineSpacingMultiple: 1.5, margin: 0,
    });
  }
}

// ==================== SLIDE 6: 多端覆盖 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("05", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("多端覆盖与设备分级", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("一套代码，三端覆盖，四级渲染", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  // 3 platform cards
  const platforms = [
    {
      name: "Web 端",
      desc: "React 18 + Three.js\n全功能 3D 编辑器\n后台管理系统",
      icon: FaDesktop,
      color: C.CYAN,
    },
    {
      name: "微信小程序",
      desc: "9页面已上线\n原生 Canvas WebGL\nweb-view 嵌入渲染",
      icon: FaWeixin,
      color: C.SUCCESS,
    },
    {
      name: "移动 App",
      desc: "Capacitor + WebView\n四引擎分层路由\nAndroid APK + iOS IPA",
      icon: FaMobileAlt,
      color: C.PURPLE,
    },
  ];

  for (let i = 0; i < 3; i++) {
    const cx = 0.5 + i * 3.1;
    const p = platforms[i];

    addCard(slide, cx, 1.5, 2.9, 1.5);

    const iconData = await iconToBase64Png(p.icon, "#" + p.color);
    slide.addImage({ data: iconData, x: cx + 0.2, y: 1.65, w: 0.4, h: 0.4 });

    slide.addText(p.name, {
      x: cx + 0.75, y: 1.65, w: 2.0, h: 0.4,
      fontSize: 18, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true,
      valign: "middle", margin: 0,
    });

    slide.addText(p.desc, {
      x: cx + 0.2, y: 2.2, w: 2.5, h: 0.7,
      fontSize: 12, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      lineSpacingMultiple: 1.4, margin: 0,
    });
  }

  // Device tier table
  slide.addText("设备分级渲染策略", {
    x: 0.5, y: 3.3, w: 5, h: 0.4,
    fontSize: 16, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
  });

  const tiers = [
    ["级别", "代表机型", "Splat 预算", "渲染引擎", "目标 FPS"],
    ["高端", "iPhone 16 Pro / 骁龙 8Gen3+", "300-500万", "Visionary (WebGPU)", "45-60"],
    ["中端", "iPhone 14 / 骁龙 8Gen1", "80-150万", "Forge (WebGL2)", "30-45"],
    ["低端", "iPhone 12 / 骁龙 865", "10-30万", "gsplat / WASM", "20-30"],
  ];

  const colW = [0.9, 2.9, 1.5, 2.2, 1.2];
  const tableData = tiers.map((row, ri) =>
    row.map((cell, ci) => ({
      text: cell,
      options: {
        fill: { color: ri === 0 ? C.CYAN_DIM : C.BG_CARD },
        color: ri === 0 ? C.WHITE : (ci === 0 ? C.CYAN : C.TEXT_PRIMARY),
        bold: ri === 0,
        fontSize: 11,
        fontFace: "Calibri",
        align: "center",
        valign: "middle",
        border: { pt: 0.5, color: C.LINE },
      },
    }))
  );

  slide.addTable(tableData, {
    x: 0.5, y: 3.8, w: 9, colW,
    border: { pt: 0.5, color: C.LINE },
    rowH: [0.35, 0.35, 0.35, 0.35],
  });
}

// ==================== SLIDE 7: 商业模型 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("06", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("商业模型", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("SaaS 订阅 + 多元化收入", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  // Pricing table
  const pricingCols = [
    ["", "免费版", "专业版", "企业版"],
    ["价格", "¥0/月", "¥299/月", "¥999/月"],
    ["3D存储", "1 GB", "50 GB", "500 GB"],
    ["月上传", "10 次", "500 次", "无限"],
    ["渲染次数/月", "1,000", "50,000", "无限"],
    ["页面数", "3 个", "50 个", "无限"],
    ["自定义域名", "—", "1 个", "10 个"],
    ["团队成员", "1 人", "10 人", "100 人"],
    ["SLA", "—", "99.5%", "99.9%"],
  ];

  const pColW = [2.0, 2.1, 2.1, 2.1];
  const ptData = pricingCols.map((row, ri) =>
    row.map((cell, ci) => ({
      text: cell,
      options: {
        fill: { color: ri === 0 ? C.CYAN_DIM : (ri % 2 === 0 ? C.BG_CARD : C.BG_DARK) },
        color: ri === 0 ? C.WHITE : (ci === 0 ? C.TEXT_SECONDARY : (ci === 3 ? C.CYAN : C.TEXT_PRIMARY)),
        bold: ri === 0 || ri === 1,
        fontSize: ci === 0 && ri === 1 ? 14 : 11,
        fontFace: "Calibri",
        align: ci === 0 ? "left" : "center",
        valign: "middle",
        border: { pt: 0.3, color: C.LINE },
      },
    }))
  );

  slide.addTable(ptData, {
    x: 0.5, y: 1.45, w: 8.3, colW: pColW,
    border: { pt: 0.3, color: C.LINE },
    rowH: [0.35, 0.38, 0.32, 0.32, 0.32, 0.32, 0.32, 0.32, 0.32],
  });

  // Revenue sources
  slide.addText("多元收入来源", {
    x: 0.5, y: 4.3, w: 3, h: 0.4,
    fontSize: 16, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
  });

  const revenue = [
    { title: "SaaS 订阅", desc: "按月/年付费", icon: FaDollarSign },
    { title: "超额用量", desc: "AI生成按次计费", icon: FaSearchDollar },
    { title: "白标定制", desc: "独立域名品牌", icon: FaPaintBrush },
    { title: "模板市场", desc: "付费行业模板", icon: HiTemplate },
    { title: "插件分成", desc: "第三方生态", icon: MdApi },
    { title: "技术服务", desc: "3D优化/AR集成", icon: FaCogs },
  ];

  for (let i = 0; i < revenue.length; i++) {
    const r = revenue[i];
    const col = i % 3;
    const row = Math.floor(i / 3);
    const rx = 0.5 + col * 3.1;
    const ry = 4.7 + row * 0.45;

    const iconData = await iconToBase64Png(r.icon, "#06B6D4");
    slide.addImage({ data: iconData, x: rx, y: ry + 0.02, w: 0.25, h: 0.25 });

    slide.addText(r.title, {
      x: rx + 0.35, y: ry, w: 1.2, h: 0.25,
      fontSize: 12, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
    });
    slide.addText(r.desc, {
      x: rx + 1.55, y: ry, w: 1.3, h: 0.25,
      fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY, margin: 0,
    });
  }
}

// ==================== SLIDE 8: 竞争壁垒 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("07", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("竞争壁垒", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("三维壁垒，难以复制", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  // 3 barrier columns
  const barriers = [
    {
      title: "技术壁垒",
      color: C.CYAN,
      icon: MdCode,
      items: [
        "6引擎汇聚 + 4渲染引擎",
        "3DGS全链路闭环",
        "自适应相机算法",
        "流式格式渐进加载",
        "WebGPU移动端78%覆盖",
        "100%代码跨端复用",
      ],
    },
    {
      title: "产品壁垒",
      color: C.PURPLE,
      icon: MdPalette,
      items: [
        "CMS可视化搭建",
        "设计主题Token系统",
        "用户交互控制台",
        "7大行业预设",
        "多租户白标体系",
        "产品标签标注系统",
      ],
    },
    {
      title: "生态壁垒",
      color: C.SUCCESS,
      icon: MdCloudQueue,
      items: [
        "插件市场开放",
        "模板市场预置",
        "MIT开源社区",
        "API生态集成",
        "教育/企业合作",
        "数据飞轮效应",
      ],
    },
  ];

  for (let i = 0; i < 3; i++) {
    const bx = 0.5 + i * 3.1;
    const b = barriers[i];

    addCard(slide, bx, 1.5, 2.9, 3.8);

    // Header with icon
    const iconData = await iconToBase64Png(b.icon, "#" + b.color);
    slide.addImage({ data: iconData, x: bx + 0.2, y: 1.65, w: 0.35, h: 0.35 });

    slide.addText(b.title, {
      x: bx + 0.65, y: 1.65, w: 2.0, h: 0.35,
      fontSize: 18, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true,
      valign: "middle", margin: 0,
    });

    // Divider
    slide.addShape(pres.shapes.LINE, {
      x: bx + 0.2, y: 2.15, w: 2.5, h: 0,
      line: { color: b.color, width: 1.5 },
    });

    for (let j = 0; j < b.items.length; j++) {
      const item = b.items[j];
      const iy = 2.35 + j * 0.48;
      const checkIcon = await iconToBase64Png(FaCheckCircle, "#" + b.color, 128);
      slide.addImage({ data: checkIcon, x: bx + 0.2, y: iy + 0.06, w: 0.18, h: 0.18 });
      slide.addText(item, {
        x: bx + 0.5, y: iy, w: 2.2, h: 0.35,
        fontSize: 11, fontFace: "Calibri", color: C.TEXT_SECONDARY,
        valign: "middle", margin: 0,
      });
    }
  }
}

// ==================== SLIDE 9: 开发路线图 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  slide.addText("08", {
    x: 0.5, y: 0.25, w: 0.8, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.CYAN, bold: true, margin: 0,
  });
  slide.addText("开发路线图", {
    x: 1.3, y: 0.25, w: 4, h: 0.4,
    fontSize: 14, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  slide.addText("5 阶段，从 MVP 到行业领导者", {
    x: 0.5, y: 0.65, w: 9, h: 0.6,
    fontSize: 26, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, margin: 0,
  });

  const phases = [
    { phase: "Phase 1", title: "核心完成", status: "已完成 ✓", color: C.SUCCESS, desc: "后端API / 前台网站 / 后台管理\n小程序9页面 / 6大AI引擎\n流式格式 / 模板引擎" },
    { phase: "Phase 2", title: "App 交付", status: "4 周计划", color: C.CYAN, desc: "Capacitor App / Forge+Visionary\nWeb Worker / Service Worker\n全息UI / 三主题 / AR集成" },
    { phase: "Phase 3", title: "商业 CMS", status: "19 天计划", color: C.PURPLE, desc: "主题Token系统 / 镜头预设\n可视化编辑器 / 交互控制台\n聚合渲染接口 / Admin界面" },
    { phase: "Phase 4", title: "企业扩展", status: "按需启动", color: C.WARNING, desc: "多租户 / 计费系统\n数据分析 / SEO/SSR\n插件市场 / WASM加速" },
    { phase: "Phase 5", title: "前沿探索", status: "R&D", color: C.TEXT_SECONDARY, desc: "4DGS形变渲染 / WebXR\n光线追踪 / 物理模拟\nVision Pro / Meta Quest" },
  ];

  // Timeline line
  slide.addShape(pres.shapes.LINE, {
    x: 0.8, y: 2.0, w: 8.4, h: 0,
    line: { color: C.LINE, width: 2 },
  });

  phases.forEach((p, i) => {
    const px = 0.8 + i * 1.68;
    const isLeft = i % 2 === 0;
    const cardY = isLeft ? 1.3 : 3.2;
    const dotY = 2.0;

    // Dot on timeline
    slide.addShape(pres.shapes.OVAL, {
      x: px + 0.65, y: dotY - 0.08, w: 0.16, h: 0.16,
      fill: { color: p.color },
    });

    // Connector line
    const lineY1 = isLeft ? cardY + 0.55 : dotY + 0.08;
    const lineY2 = isLeft ? dotY - 0.08 : cardY;
    slide.addShape(pres.shapes.LINE, {
      x: px + 0.73, y: Math.min(lineY1, lineY2), w: 0, h: Math.abs(lineY2 - lineY1),
      line: { color: p.color, width: 1, dashType: "dash" },
    });

    // Card
    addCard(slide, px, cardY, 1.55, 1.6);

    slide.addText(p.phase, {
      x: px + 0.1, y: cardY + 0.1, w: 1.35, h: 0.2,
      fontSize: 9, fontFace: "Arial", color: p.color, bold: true, margin: 0,
    });
    slide.addText(p.title, {
      x: px + 0.1, y: cardY + 0.3, w: 1.35, h: 0.25,
      fontSize: 13, fontFace: "Arial", color: C.TEXT_PRIMARY, bold: true, margin: 0,
    });
    slide.addText(p.status, {
      x: px + 0.1, y: cardY + 0.55, w: 1.35, h: 0.2,
      fontSize: 9, fontFace: "Calibri", color: p.color, italic: true, margin: 0,
    });
    slide.addText(p.desc, {
      x: px + 0.1, y: cardY + 0.8, w: 1.35, h: 0.7,
      fontSize: 8, fontFace: "Calibri", color: C.TEXT_SECONDARY,
      lineSpacingMultiple: 1.5, margin: 0,
    });
  });

  // Now indicator
  slide.addShape(pres.shapes.RECTANGLE, {
    x: 0.8, y: 1.87, w: 2.5, h: 0.06,
    fill: { color: C.CYAN },
  });
  slide.addText("← 当前进度", {
    x: 3.4, y: 1.78, w: 1.5, h: 0.25,
    fontSize: 10, fontFace: "Calibri", color: C.CYAN, italic: true, margin: 0,
  });
}

// ==================== SLIDE 10: 结尾 ====================
{
  const slide = pres.addSlide();
  slide.background = { color: C.BG_DARK };

  // Large decorative circles
  slide.addShape(pres.shapes.OVAL, {
    x: 6.5, y: -1, w: 6, h: 6,
    fill: { color: C.CYAN_DARK, transparency: 92 },
  });
  slide.addShape(pres.shapes.OVAL, {
    x: -1.5, y: 2.5, w: 4, h: 4,
    fill: { color: C.PURPLE, transparency: 90 },
  });

  slide.addText("让我们一起\n构建 3D 内容的未来", {
    x: 0.5, y: 1.2, w: 9, h: 1.5,
    fontSize: 36, fontFace: "Arial Black", color: C.TEXT_PRIMARY,
    bold: true, lineSpacingMultiple: 1.3, margin: 0,
  });

  // Divider
  slide.addShape(pres.shapes.LINE, {
    x: 0.5, y: 2.9, w: 2.5, h: 0,
    line: { color: C.CYAN, width: 3 },
  });

  slide.addText("Web3D — AI 3D 内容生成与管理平台", {
    x: 0.5, y: 3.3, w: 9, h: 0.5,
    fontSize: 18, fontFace: "Arial", color: C.TEXT_SECONDARY, margin: 0,
  });

  // Contact info
  const contactItems = [
    { label: "开源仓库", value: "gitee.com/kk357924266/web3D" },
    { label: "技术栈", value: "React + FastAPI + Three.js + PlayCanvas" },
    { label: "许可协议", value: "MIT License" },
  ];

  contactItems.forEach((c, i) => {
    const cy = 3.9 + i * 0.35;
    slide.addText(c.label, {
      x: 0.5, y: cy, w: 1.5, h: 0.3,
      fontSize: 12, fontFace: "Calibri", color: C.TEXT_MUTED, margin: 0,
    });
    slide.addText(c.value, {
      x: 2.2, y: cy, w: 5, h: 0.3,
      fontSize: 12, fontFace: "Calibri", color: C.TEXT_PRIMARY, margin: 0,
    });
  });

  slide.addText("谢谢！", {
    x: 7.5, y: 3.5, w: 2, h: 0.6,
    fontSize: 28, fontFace: "Arial Black", color: C.CYAN, bold: true, margin: 0,
  });
}

// ==================== SAVE ====================
const outputDir = path.join(__dirname, "..", "artifacts");
if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

const outputPath = path.join(outputDir, "Web3D_商业计划书.pptx");
await pres.writeFile({ fileName: outputPath });
console.log(`PPT saved to: ${outputPath}`);

})().catch(err => { console.error(err); process.exit(1); });
