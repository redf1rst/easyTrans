/*
 * 轻译 — 内容脚本入口（经典脚本）
 * MV3 内容脚本不能直接使用静态 import，这里先做守卫，再动态加载 ES Module。
 */
(() => {
  if (globalThis.__QY_BOOTED__) return;
  globalThis.__QY_BOOTED__ = true;
  try {
    if (location.protocol === 'chrome-extension:' || location.protocol === 'chrome:') return;
    if (!globalThis.chrome?.runtime?.getURL) return;
    const url = chrome.runtime.getURL('src/content/content.js');
    import(url).catch((error) => {
      console.debug('[轻译] 内容模块加载失败', error?.message || error);
    });
  } catch (error) {
    console.debug('[轻译] 引导失败', error?.message || error);
  }
})();
