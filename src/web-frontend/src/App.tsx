// 应用入口
import { useState, useEffect, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { I18nProvider, useLanguage, useTranslation } from './i18n';
import { App as AntdApp } from 'antd';
import { fetchNavMenus } from './services/templateService';
import type { NavMenuItem, PageContext } from './types/template';
import { LegacyPage } from './core/template/LegacyPage';
import { readMenuEngine } from './core/template/resolveViewer';
import { TemplateRenderer } from './core/template/TemplateRenderer';
import { findLabPage } from './labs/registry';
import './App.css';

// 搭建器编辑器 - 懒加载（代码量大，独立路由入口）
const LazyHomePage = lazy(() => import('./pages/Home').then((m) => ({ default: m.HomePage })));
const LazyGalleryPage = lazy(() => import('./pages/Gallery').then((m) => ({ default: m.GalleryPage })));
const LazyUploadPage = lazy(() => import('./pages/Upload').then((m) => ({ default: m.UploadPage })));
const LazyAdminEntry = lazy(() => import('./admin').then((m) => ({ default: m.AdminEntry })));
const LazySparkEditor = lazy(() => import('./pages/Editor/SparkEditor').then((m) => ({ default: m.SparkEditor })));
const LazyAnnotationEditorApp = lazy(() => import('./components/3d/annotations/editor/AnnotationEditorApp').then((m) => ({ default: m.AnnotationEditorApp })));
const LazyParkOverviewStudioPage = lazy(() => import('./pages/ParkOverviewStudioPage'));
const LazyPublishedViewerPage = lazy(() => import('./pages/PublishedViewerPage').then((m) => ({ default: m.PublishedViewerPage })));
const LazyWeek2ComponentsTest = lazy(() => import('./pages/Test').then((m) => ({ default: m.Week2ComponentsTest })));
const LazyAnnotationEditorDemo = lazy(() => import('./pages/Test').then((m) => ({ default: m.AnnotationEditorDemo })));
// 4D 作品网格（复刻 SogLab 的卡片体系，内核是 4D 引擎 iframe）
const LazyWeb4DPage = lazy(() => import('./showcase/pages/Web4D'));
const LazyBookViewerPage = lazy(() => import('./pages/BookViewer').then((m) => ({ default: m.BookViewerPage })));
const LazySuperSplatGalleryPage = lazy(() => import('./pages/SuperSplat').then((m) => ({ default: m.SuperSplatGalleryPage })));

const LazyEditorApp = lazy(() =>
  import('./editor/EditorApp').then((mod) => ({ default: mod.EditorApp })),
);

// ★ Showcase 双引擎渲染 - 懒加载（独立分包，不影响首屏体积）
const LazyShowcasePage = lazy(() =>
  import('./showcase/pages/ShowcasePage').then((mod) => ({ default: mod.ShowcasePage })),
);

// ★ 3DGS 空间展厅（前台三栏消费端，E3）- 懒加载

// ★ Spark 2.x LoD 验证 Demo（独立页，零侵入主链路；验证达标后主链路才切 lod/paged 新 API）
const LazySparkLodDemo = lazy(() =>
  import('./pages/Test/SparkLodDemo').then((mod) => ({ default: mod.default })),
);

// ★ VRLab 等实验台：**不再写死路由**。统一走 `labs/registry.ts` 注册表 +
//   后台 nav_menus（route=/app/vr-lab，page_component=vr-lab）配置入口。
//   新增实验台 = 注册表加一条 + 后台加一条菜单，App.tsx 无需再改。
const LazyShowroomPage = lazy(() =>
  import('./showroom/ShowroomPage').then((mod) => ({ default: mod.ShowroomPage })),
);

// ★ 空间展厅入口（已发布场景卡片墙，官网公开页）- 懒加载
const LazySpaceHallsPage = lazy(() =>
  import('./showroom/SpaceHallsPage').then((mod) => ({ default: mod.SpaceHallsPage })),
);

// ★ 3D 空间编辑（独立路由 /spatial-editor，无后台壳）：后台菜单页用 iframe 内嵌它
const LazySpatialComposer = lazy(() =>
  import('./admin/modules/spatial-composer').then((mod) => ({ default: mod.SpatialComposerPage })),
);

// ★ 官方 SuperSplat 编辑器（带模型库）- 懒加载
const LazySplatEditorPage = lazy(() =>
  import('./admin/modules/settings/SplatEditorPage').then((mod) => ({ default: mod.default })),
);

// 语言切换组件（多语言：zh/en/ja/ko，原生 select 零依赖、可访问）
function LanguageSwitcher() {
  const { language, setLanguage, languages } = useLanguage();
  return (
    <label className="language-switcher" title={'切换语言 / Switch language'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span aria-hidden="true">🌐</span>
      <select
        value={language}
        aria-label={'切换语言 / Switch language'}
        onChange={(e) => setLanguage(e.target.value as keyof typeof languages)}
        style={{ background: 'transparent', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', outline: 'none' }}
      >
        {Object.entries(languages).map(([code, cfg]) => (
          <option key={code} value={code} style={{ color: '#000' }}>{cfg.nativeName}</option>
        ))}
      </select>
    </label>
  );
}

// 导航栏组件（支持数据驱动 + 硬编码回退）
interface PublicTenantConfig {
  tenant_id?: string | null;
  site_title?: string | null;
  logo_url?: string | null;
  favicon_url?: string | null;
}

function NavBar({ currentPage, setCurrentPage, navItems }: {
  currentPage: string;
  setCurrentPage: (page: string) => void;
  navItems?: NavMenuItem[] | null;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const [tenantConfig, setTenantConfig] = useState<PublicTenantConfig | null>(null);

  // 获取公开租户配置（站点标题 / logo），失败时静默使用默认值
  useEffect(() => {
    fetch('/api/v1/public/tenant-config')
      .then(res => (res.ok ? res.json() : null))
      .then((data: PublicTenantConfig | null) => {
        if (data?.logo_url || data?.site_title) {
          setTenantConfig(data);
        }
      })
      .catch(() => { /* 静默回退 */ });
  }, []);

  // 顶层可见菜单（无 parent_id 的根菜单）
  const visibleNavItems = navItems?.filter(item => !item.parent_id && item.is_visible) || [];
  const useDataDriven = visibleNavItems.length > 0;

  // 从 navItem 获取多语言标签（跟随当前语言切换中英文）
  const getLabel = (item: NavMenuItem): string => {
    const lang = language === 'en-US' ? 'en' : 'zh';
    const lbl = item.label;
    if (typeof lbl === 'string') return lbl;
    return lbl?.[lang] || lbl?.['zh'] || lbl?.['en'] || '';
  };

  // 规范化路径：去掉末尾斜杠，比较时使用规范化结果
  const normRoute = (r?: string) => (r || '').replace(/\/+$/, '') || '/';
  // 根据 route 匹配当前激活菜单
  const currentNavItem = useDataDriven
    ? visibleNavItems.find(item => {
        if (currentPage === 'home' && item.route === '/') return true;
        if (currentPage.startsWith('/')) return normRoute(item.route) === normRoute(currentPage);
        const pageRouteMap: Record<string, string> = {
          'home': '/', 'gallery': '/gallery', 'supersplat-gallery': '/supersplat-gallery',
          'showcase': '/showcase',
          'space-halls': '/spaces',
          // ★ 展厅详情页是「空间展厅」入口的下级页：高亮归属到空间展厅菜单
          'showroom': '/spaces',
          'upload': '/upload', 'book': '/book',
          'spark-editor': '/editor/spark',
          'splat-editor': '/app/supersplat',
          'week2-components-test': '/test/week2-components-test',
          'annotation-editor': '/annotation-editor',
          'park-overview-studio': '/studio/park-overview',
          'streamed-sog-lab': '/app/streamed-sog/',
          'web4d-gallery': '/app/web4d-gallery/',
        };
        return normRoute(item.route) === normRoute(pageRouteMap[currentPage]);
      })
    : null;

  return (
    <nav className="app-nav">
      <div className="app-nav-brand">
        {tenantConfig?.logo_url ? (
          <img
            src={tenantConfig.logo_url}
            alt="logo"
            className="app-nav-logo-img"
            onError={(e) => {
              // logo 加载失败时回退到默认文字 logo
              e.currentTarget.style.display = 'none';
            }}
          />
        ) : (
          <span className="app-nav-logo">3D</span>
        )}
        <span className="app-nav-title">{tenantConfig?.site_title || t.app.name}</span>
      </div>
      <div className="app-nav-links">
        {/* 数据驱动模式 */}
        {useDataDriven && visibleNavItems.map((item) => {
          // 找到对应的 page_component 用于导航
          const matchedPage = item.page_component || item.route;
          // ★ 外部链接导航：config.external_url 存在时整页跳转（如 /app/streamed-sog/ 静态页），
          //   不经过 React renderPage（避免"页面未找到"），也不改变 React 内部路由
          const externalUrl = (item.config as Record<string, unknown> | undefined)?.external_url as string | undefined;
          // ★ 3D-SOG 实验模式：始终内部路由到 SogLabView 网格布局（恢复官网内打开），
          //   即使后台配了 external_url 也不整页跳转全屏静态页
          const SOG_LAB_ROUTES = ['streamed-sog-lab', '/app/streamed-sog/', 'streamed-sog'];
          const isSogLab = SOG_LAB_ROUTES.includes(matchedPage) || SOG_LAB_ROUTES.includes(String(item.route));
          // ★ 官方 supersplat 编辑器：同样内部路由到 SplatEditorPage（带模型库），不整页跳转
          const SPLAT_EDITOR_ROUTES = ['splat-editor', '/app/supersplat', '/app/supersplat/'];
          const isSplatEditor = SPLAT_EDITOR_ROUTES.includes(matchedPage) || SPLAT_EDITOR_ROUTES.includes(String(item.route));
          return (
            <button
              key={item.id}
              className={`app-nav-link ${currentNavItem?.id === item.id ? 'active' : ''}`}
              onClick={() => {
                if (isSogLab) {
                  setCurrentPage('streamed-sog-lab');
                  return;
                }
                if (isSplatEditor) {
                  setCurrentPage('splat-editor');
                  return;
                }
                if (externalUrl) {
                  window.location.href = externalUrl;
                  return;
                }
                setCurrentPage(matchedPage);
              }}
            >
              {item.icon ? `${item.icon} ` : ''}{getLabel(item)}
            </button>
          );
        })}
        {/* 回退模式：硬编码导航按钮（仅在 nav-menus API 不可用时启用，保证可用） */}
        {!useDataDriven && (<>
          <button className={`app-nav-link ${currentPage === 'home' ? 'active' : ''}`} onClick={() => setCurrentPage('home')}>{t.nav.home}</button>
          <button className={`app-nav-link ${currentPage === 'gallery' ? 'active' : ''}`} onClick={() => setCurrentPage('gallery')}>{t.nav.gallery}</button>
          <button className={`app-nav-link ${currentPage === 'week2-components-test' ? 'active' : ''}`} onClick={() => setCurrentPage('week2-components-test')}>{t.nav.week2}</button>
          <button className={`app-nav-link ${currentPage === 'showcase' ? 'active' : ''}`} onClick={() => setCurrentPage('showcase')}>{t.nav.showcase}</button>
          <button className={`app-nav-link ${currentPage === 'space-halls' ? 'active' : ''}`} onClick={() => setCurrentPage('space-halls')}>{t.nav.spaceHalls}</button>
          <button className={`app-nav-link ${currentPage === 'upload' ? 'active' : ''}`} onClick={() => setCurrentPage('upload')}>{t.nav.upload}</button>
        </>)}
        {/* ★ 数据驱动模式下 Showcase 入口由 nav-menus 控制（不再写死），
            若已配置 showcase 菜单项，上面 useDataDriven 分支会渲染它 */}
        <LanguageSwitcher />
      </div>
    </nav>
  );
}

// 主应用组件
function AppContent() {
  // 从URL路径初始化页面状态
  const getPageFromPath = (navMenuItems?: NavMenuItem[] | null) => {
    // 生产部署在子路径（base=/web3D/）时，pathname 带前缀 ⇒ 先剥离再匹配路由
    const basePrefix = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
    let path = window.location.pathname;
    if (basePrefix && path.startsWith(basePrefix)) path = path.slice(basePrefix.length) || '/';
    // 优先从 navItems 中查找 route 匹配（支持动态路由）
    if (navMenuItems && navMenuItems.length > 0) {
      const match = navMenuItems.find(item => item.route === path);
      if (match) {
        return match.page_component || match.route.replace('/', '') || 'home';
      }
    }
    // 回退硬编码路径
    if (path === '/' || path === '') return 'home';
    // ★ 实验台（VRLab 等）：由 labs/registry 统一识别，新增实验台不必改这里
    const labByPath = findLabPage(path);
    if (labByPath) return labByPath.id;
    if (path === '/test/week2-components-test') return 'week2-components-test';
    if (path === '/test/annotation-editor-demo') return 'annotation-editor-demo';
    if (path === '/test/spark-lod-demo') return 'spark-lod-demo';
    if (path === '/annotation-editor') return 'annotation-editor';
    if (path === '/studio/park-overview') return 'park-overview-studio';
    if (path === '/upload') return 'upload';
    if (path === '/editor/spark') return 'spark-editor';
    if (path === '/editor/supersplat' || path === '/app/supersplat' || path === '/app/supersplat/') return 'splat-editor';
    if (path === '/book') return 'book';
    if (path === '/gallery') return 'gallery';
    if (path === '/supersplat-gallery') return 'supersplat-gallery';
    if (path === '/showcase') return 'showcase';
    if (path === '/spaces' || path === '/space-halls') return 'space-halls';
    if (path === '/showroom' || path.startsWith('/showroom')) return 'showroom';
    if (path === '/app/streamed-sog/' || path === '/app/streamed-sog') return 'streamed-sog-lab';
    if (path === '/app/web4d-gallery/' || path === '/app/web4d-gallery') return 'web4d-gallery';
    // ★ Phase 4：发布展示页 /view/:modelId（只读复现编辑器标注）
    if (path.startsWith('/view/')) return 'view-model';
    // 尝试从路径提取页面名
    const segments = path.split('/').filter(Boolean);
    return segments[0] || 'home';
  };

  const [currentPage, setCurrentPage] = useState('home');
  const { t } = useTranslation();

  // nav_menus API 数据（空 = 回退硬编码模式）
  const [navItems, setNavItems] = useState<NavMenuItem[] | null>(null);

  // 加载导航菜单数据，并初始化当前页面（支持动态路由）
  useEffect(() => {
    fetchNavMenus()
      .then(items => {
        if (items && items.length > 0) {
          setNavItems(items);
          // 根据 API 数据初始化当前页面（支持动态路由）
          setCurrentPage(getPageFromPath(items));
        } else {
          // API 返回空，使用硬编码路径初始化
          setCurrentPage(getPageFromPath());
        }
      })
      .catch(() => {
        // API 不可用，继续使用硬编码回退
        console.debug('导航菜单 API 不可用，使用硬编码回退');
        setCurrentPage(getPageFromPath());
      });
  }, []);

  // ★ 监听后台菜单保存事件 → 重新拉取 navItems，使前台页面立即应用最新引擎绑定/布局配置
  //   后台 AdminMenuManagement / NavMenuManagement 在 handleSave 成功后 dispatchEvent('navmenu:updated')
  useEffect(() => {
    const onUpdate = () => {
      fetchNavMenus()
        .then((items) => {
          if (items && items.length > 0) setNavItems(items);
        })
        .catch((e) => console.warn('[App] 监听 navmenu:updated 后重新拉菜单失败', e));
    };
    window.addEventListener('navmenu:updated', onUpdate);
    return () => window.removeEventListener('navmenu:updated', onUpdate);
  }, []);

  // 页面切换时同步URL
  const handlePageChange = (page: string) => {
    // 如果 page 是路由字符串（以 / 开头），查找对应 nav_item 并推导 page 标识
    let actualPage = page;
    if (page.startsWith('/') && navItems) {
      const navMatch = navItems.find(n => n.route === page);
      if (navMatch) {
        actualPage = navMatch.page_component || page;
      }
    }
    // 标准化：去除前导斜杠（currentPage 统一使用无斜杠格式）
    if (actualPage.startsWith('/')) {
      actualPage = actualPage.replace(/^\//, '');
    }

    setCurrentPage(actualPage as typeof currentPage);
    
    // 优先使用 navItems 中的 route，回退硬编码 pathMap
    if (navItems) {
      const navItem = navItems.find(item =>
        item.page_component === actualPage || item.route === actualPage
      );
      if (navItem) {
        window.history.pushState({}, '', navItem.route);
        return;
      }
    }
    
    const pathMap: Record<string, string> = {
      'home': '/',
      'gallery': '/gallery',
      'showcase': '/showcase',
      'space-halls': '/spaces',
      'showroom': '/showroom',
      'week2-components-test': '/test/week2-components-test',
      'annotation-editor-demo': '/test/annotation-editor-demo',
      'spark-lod-demo': '/test/spark-lod-demo',
      'annotation-editor': '/annotation-editor',
      'park-overview-studio': '/studio/park-overview',
      'upload': '/upload',
      'spark-editor': '/editor/spark',
      'splat-editor': '/app/supersplat',
      'book': '/book',
      'streamed-sog-lab': '/app/streamed-sog/',
      'web4d-gallery': '/app/web4d-gallery/',
    };
    window.history.pushState({}, '', pathMap[actualPage] || (actualPage.startsWith('/') ? actualPage : '/'));
  };

  // 根据当前路径查找对应的 nav_menu 数据
  const currentNavMenuItem = navItems?.find(item => {
    if (currentPage.startsWith('/')) {
      // 路由字符串直接匹配
      return item.route === currentPage;
    }
    const routeMap: Record<string, string> = {
      'home': '/', 'gallery': '/gallery', 'showcase': '/showcase',
      'space-halls': '/spaces',
      // ★ 展厅详情页（含后台预览 ?preview=1）同属「空间展厅」入口，高亮其菜单
      'showroom': '/spaces',
      'upload': '/upload', 'book': '/book',
      'spark-editor': '/editor/spark',
      'splat-editor': '/app/supersplat',
      'week2-components-test': '/test/week2-components-test',
      'annotation-editor-demo': '/test/annotation-editor-demo',
      'spark-lod-demo': '/test/spark-lod-demo',
      'annotation-editor': '/annotation-editor',
      'park-overview-studio': '/studio/park-overview',
      'streamed-sog-lab': '/app/streamed-sog/',
      'web4d-gallery': '/app/web4d-gallery/',
    };
    return item.route === routeMap[currentPage];
  });

  // 页面渲染：page_component(安全模式) > template_id > API不可用时硬编码回退
  const renderPage = () => {
    /**
     * ★ 标注编辑器优先拦截（第 22 轮修复 · 交付阻断级）
     * 背景：LegacyPage.tsx 已把 'annotation-editor' 从映射表移除（注释写明"改由 App.tsx 主路由直渲染"），
     *   但后台 nav_menu 里该菜单仍配着 page_component='annotation-editor'。
     *   于是命中下面第 354 行的 LegacyPage 分支 → LEGACY_PAGE_MAP 查不到 → 显示"页面未找到"，
     *   而文件末尾的硬编码兜底分支（currentPage === 'annotation-editor'）根本执行不到。
     * 修法：与 supersplat-gallery 同款——在 LegacyPage 之前优先拦截，
     *   无论后台怎么配都能渲染，不再依赖后台数据与代码同步。
     */
    if (currentPage === 'annotation-editor' || currentNavMenuItem?.page_component === 'annotation-editor') {
      return (
        <Suspense fallback={<div className="showcase-loading">Loading Annotation Editor...</div>}>
          <LazyAnnotationEditorApp
            pageConfig={(currentNavMenuItem?.config as Record<string, unknown>) || {}}
          />
        </Suspense>
      );
    }

    // supersplat-gallery 跳过组件加载层直接渲染
    if (currentPage === 'supersplat-gallery') {
      // ★ 从当前 navItem 提取 gallery_layout 传给页面
      const galleryLayoutKey = (currentNavMenuItem?.config as Record<string, unknown> | undefined)?.gallery_layout as string | undefined;
      return (
        <Suspense fallback={<div className="showcase-loading">Loading SuperSplat Gallery...</div>}>
          <LazySuperSplatGalleryPage layoutKey={galleryLayoutKey} />
        </Suspense>
      );
    }

    // ★ 3D-SOG 实验模式：内嵌 ShowcasePage 的 SOG 实验视图（不再跳转独立窗口）
    // 支持三种命中方式：
    //   1) currentPage == 'streamed-sog-lab'（resolvePageFromPath 从 /app/streamed-sog/ 解析得到）
    //   2) currentPage == '/app/streamed-sog/'（直接 URL 路径）
    //   3) currentNavMenuItem.page_component == 'streamed-sog-lab'（后台配置）
    // ★ 必须在 LegacyPage / "页面未找到" 之前拦截，否则刷新时会走错分支
    const isSogLabByPage = currentPage === 'streamed-sog-lab' || currentPage === '/app/streamed-sog/' || currentPage === 'streamed-sog';
    const isSogLabByComp = currentNavMenuItem?.page_component === 'streamed-sog-lab';
    if (isSogLabByPage || isSogLabByComp) {
      const sogConfig = (currentNavMenuItem?.config as Record<string, unknown>) || {};
      return (
        <Suspense fallback={<div className="showcase-loading">Loading 3D-SOG Lab...</div>}>
          {/* ★ 修复：透传菜单绑定引擎（readMenuEngine），否则后台在「3D-SOG 实验室」菜单绑定引擎版本不生效 */}
          <LazyShowcasePage mode="sog-lab" labConfig={sogConfig} menuEngine={readMenuEngine(sogConfig)} menuId={currentNavMenuItem?.id} />
        </Suspense>
      );
    }

    // ★ 4D 作品网格（web4d-gallery）：与 streamed-sog-lab 同款优先拦截。
    //   数据来自 /api/v1/web4d/asset-catalog；渲染走独立部署的 4D 引擎 /app/web4d/。
    const isWeb4DByPage = currentPage === 'web4d-gallery' || currentPage === '/app/web4d-gallery/';
    const isWeb4DByComp = currentNavMenuItem?.page_component === 'web4d-gallery';
    if (isWeb4DByPage || isWeb4DByComp) {
      const w4dCfg = (currentNavMenuItem?.config as Record<string, unknown>) || {};
      return (
        <Suspense fallback={<div className="showcase-loading">Loading 4D Gallery...</div>}>
          <LazyWeb4DPage
            apiBase={typeof w4dCfg.api_base === 'string' ? w4dCfg.api_base : ''}
            title={typeof w4dCfg.gallery_title === 'string' ? w4dCfg.gallery_title : undefined}
          />
        </Suspense>
      );
    }

    // ★ 3DGS 空间展厅（E3）：在 LegacyPage 之前优先拦截（与 supersplat-gallery 同款策略，
    //   不依赖后台菜单配置即可渲染）。入口 /showroom?scene=<sceneId>，编排器「前台预览」跳转至此。
    if (currentPage === 'showroom') {
      return (
        <Suspense fallback={<div className="showcase-loading">Loading Showroom...</div>}>
          <LazyShowroomPage />
        </Suspense>
      );
    }

    // ★ 空间展厅入口（已发布场景卡片墙）：同样在 LegacyPage 之前拦截。
    //   路由 /spaces（导航入口「空间展厅」由后台 nav_menus scope=website 控制）。
    if (currentPage === 'space-halls') {
      return (
        <Suspense fallback={<div className="showcase-loading">Loading Space Halls...</div>}>
          <LazySpaceHallsPage />
        </Suspense>
      );
    }

    // ★ 实验台统一拦截（VRLab 等）：后台 page_component 或 URL 命中注册表即渲染。
    //   必须在 LegacyPage / "页面未找到" 之前，否则刷新会走错分支（历史踩坑，见上方注释）。
    //   ★ 这样新增实验台 = labs/registry 加一条 + 后台加一条菜单，本文件无需再改。
    const labEntry = findLabPage(currentPage) ?? findLabPage(currentNavMenuItem?.page_component);
    if (labEntry) {
      const LabComponent = labEntry.component;
      const labConfig = (currentNavMenuItem?.config as Record<string, unknown>) || {};
      return (
        <Suspense fallback={<div className="showcase-loading">Loading {labEntry.title}...</div>}>
          <LabComponent config={labConfig} />
        </Suspense>
      );
    }

    // 安全模式：只要 nav_menu 有 page_component，优先使用 LegacyPage
    // 这样可以安全地在 admin 中绑定 template_id 而不会影响前端渲染
    // 现在传 navItem 下去，LegacyPage 会提取 config.gallery_layout
    if (currentNavMenuItem?.page_component && currentNavMenuItem.page_component !== 'supersplat-gallery') {
      return (
        <LegacyPage
          pageComponent={currentNavMenuItem.page_component}
          navItem={currentNavMenuItem}
          onNavigate={handlePageChange}
        />
      );
    }

    // 模板模式：nav_menu 只有 template_id（没有 page_component）
    if (currentNavMenuItem?.template_id) {
      const context: PageContext = {
        route: currentNavMenuItem.route,
        params: {},
        query: {},
        language: navigator.language.startsWith('zh') ? 'zh-CN' : 'en-US',
        user: null,
      };
      return <TemplateRenderer templateId={currentNavMenuItem.template_id} context={context} />;
    }

    // navItems 已加载但当前页面没有匹配的导航项 → 显示"未找到页面"（硬编码页面除外）
    const KNOWN_HARDCODED_PAGES = ['showcase', 'showroom', 'space-halls', 'supersplat-gallery', 'book', 'spark-editor', 'splat-editor', 'week2-components-test', 'annotation-editor-demo', 'spark-lod-demo', 'annotation-editor', 'park-overview-studio', 'streamed-sog-lab', 'view-model'];
    if (navItems && navItems.length > 0 && !currentNavMenuItem && !KNOWN_HARDCODED_PAGES.includes(currentPage)) {
      return (
        <div style={{ padding: '4rem', textAlign: 'center', color: 'rgba(255,255,255,0.4)' }}>
          <h2 style={{ color: 'rgba(255,255,255,0.6)' }}>{t.system.pageNotFound}</h2>
          <p>{t.system.routeNotConfigured}</p>
        </div>
      );
    }

    // 兜底安全网：仅当 navItems API 不可用时使用硬编码组件回退
    return (<>
      {currentPage === 'home' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyHomePage onNavigate={handlePageChange} />
        </Suspense>
      )}
      {currentPage === 'showcase' && (
        <Suspense fallback={<div className="showcase-loading">Loading Showcase...</div>}>
          {/* ★ 透传菜单绑定引擎（readMenuEngine），使 3D 展厅也能被后台引擎绑定控制 */}
          <LazyShowcasePage
            menuEngine={readMenuEngine((currentNavMenuItem?.config as Record<string, unknown>) || {})}
            menuId={currentNavMenuItem?.id}
            pageConfig={(currentNavMenuItem?.config as Record<string, unknown>) || {}}
          />
        </Suspense>
      )}
      {currentPage === 'spark-editor' && (
        <Suspense fallback={<div className="showcase-loading">Loading Spark Editor...</div>}>
          <LazySparkEditor />
        </Suspense>
      )}
      {currentPage === 'splat-editor' && (
        <Suspense fallback={<div className="showcase-loading">Loading SuperSplat Editor...</div>}>
          <LazySplatEditorPage />
        </Suspense>
      )}
      {currentPage === 'gallery' && (
        <Suspense fallback={<div className="showcase-loading">Loading Gallery...</div>}>
          <LazyGalleryPage
            pageConfig={(currentNavMenuItem?.config as Record<string, unknown>) || {}}
            menuEngine={readMenuEngine((currentNavMenuItem?.config as Record<string, unknown>) || {})}
          />
        </Suspense>
      )}
      {currentPage === 'supersplat-gallery' && (
        <Suspense fallback={<div className="showcase-loading">Loading SuperSplat Gallery...</div>}>
          <LazySuperSplatGalleryPage />
        </Suspense>
      )}
      {currentPage === 'week2-components-test' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyWeek2ComponentsTest />
        </Suspense>
      )}
      {currentPage === 'annotation-editor-demo' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyAnnotationEditorDemo />
        </Suspense>
      )}
      {/* ★ Spark 2.x LoD 验证 Demo：独立分包，验证「先轮廓后清晰」真实效果 */}
      {currentPage === 'spark-lod-demo' && (
        <Suspense fallback={<div style={{ padding: '4rem', textAlign: 'center' }}>LoD Demo 加载中…</div>}>
          <LazySparkLodDemo />
        </Suspense>
      )}
      {currentPage === 'annotation-editor' && (
        <Suspense fallback={<div className="showcase-loading">Loading Annotation Editor...</div>}>
          <LazyAnnotationEditorApp pageConfig={(currentNavMenuItem?.config as Record<string, unknown>) || {}} />
        </Suspense>
      )}
      {currentPage === 'park-overview-studio' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyParkOverviewStudioPage />
        </Suspense>
      )}
      {currentPage === 'view-model' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyPublishedViewerPage />
        </Suspense>
      )}
      {currentPage === 'upload' && (
        <Suspense fallback={<div className="showcase-loading">Loading...</div>}>
          <LazyUploadPage />
        </Suspense>
      )}
      {currentPage === 'book' && (
        <Suspense fallback={<div className="showcase-loading">Loading Book Viewer...</div>}>
          <LazyBookViewerPage onNavigate={() => handlePageChange('home')} />
        </Suspense>
      )}
    </>);
  };

  // ★ 4D 展厅是"沉浸式"页面，但**导航栏必须保留**：
  //   它是唯一返回入口，隐藏后用户出不去（实测反馈）。
  //   只做两件事：主区不要滚动条、页面自己去填满 app-main（高度用 100%，不能用 100vh，
  //   否则会比 .app-main 多出导航栏那 56px，底部被裁）。
  // 4D 展厅是「列表 → 点击进渲染」两级结构：
  //   列表页需要纵向滚动 → 沿用 .app-main 默认的 overflow: hidden auto，不加任何内联样式；
  //   渲染是全屏 modal（position: fixed），不受父级滚动影响。
  //   导航栏必须保留 —— 它是唯一返回入口。
  return (
    <div className="app">
      <NavBar
        currentPage={currentPage}
        setCurrentPage={handlePageChange}
        navItems={navItems}
      />

      <main className="app-main">
        {renderPage()}
      </main>
    </div>
  );
}

// 根组件
export default function App() {
  return (
    <I18nProvider>
      <BrowserRouter>
        <Routes>
          {/* Admin 后台管理系统 */}
          <Route path="/admin/*" element={
            <Suspense fallback={<div style={{ display: 'grid', placeItems: 'center', height: '100vh' }}>{'加载后台… / Loading admin…'}</div>}>
              <LazyAdminEntry />
            </Suspense>
          } />
          {/* 处理/admin 根路径 */}
          <Route path="/admin" element={
            <Suspense fallback={<div style={{ display: 'grid', placeItems: 'center', height: '100vh' }}>{'加载后台… / Loading admin…'}</div>}>
              <LazyAdminEntry />
            </Suspense>
          } />
          
          {/* 搭建器编辑器 */}
          <Route
            path="/editor/:pageId"
            element={
              <Suspense fallback={<div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>{'加载编辑器… / Loading editor…'}</div>}>
                <LazyEditorApp />
              </Suspense>
            }
          />
          
          {/* ★ 3D 空间编辑本体（后台菜单页 iframe 嵌入；也可直接访问/调试） */}
          <Route
            path="/spatial-editor"
            element={
              <Suspense fallback={<div style={{ display: 'grid', placeItems: 'center', height: '100vh' }}>{'编辑器加载中… / Loading editor…'}</div>}>
                <AntdApp>
                  <LazySpatialComposer />
                </AntdApp>
              </Suspense>
            }
          />

          {/* 前台应用（含实验台：由 labs/registry 与后台 nav_menus 共同决定，不写死路由） */}
          <Route path="/*" element={<AppContent />} />
        </Routes>
      </BrowserRouter>
    </I18nProvider>
  );
}
