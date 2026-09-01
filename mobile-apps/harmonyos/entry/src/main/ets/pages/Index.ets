import webview from '@ohos.web.webview';

@Entry
@Component
struct Index {
  // 由 EntryAbility 注入：本地服务地址，失败回退 rawfile
  @StorageProp('localUrl') localUrl: string = 'resource://rawfile/www/index.html';
  private controller: webview.WebviewController = new webview.WebviewController();

  build() {
    Column() {
      Web({ src: this.localUrl, controller: this.controller })
        .javaScriptAccess(true)                 // 允许 H5 执行 JS（指引/算法依赖）
        .domStorageAccess(true)                 // 允许 localStorage / DOM Storage
        .fileAccess(true)                        // 允许访问应用内文件
        .imageAccess(true)
        .mixedMode(MixedMode.All)               // 允许 http/https 混合（本地服务为 http）
        .cacheMode(CacheMode.Default)
        .width('100%')
        .height('100%')
        // 授权 H5 内的 getUserMedia 相机/麦克风请求
        .onPermissionRequest((event) => {
          if (event && event.request) {
            event.request.grant(event.request.getAccessibleResource());
          }
        })
    }
    .width('100%')
    .height('100%')
  }
}
