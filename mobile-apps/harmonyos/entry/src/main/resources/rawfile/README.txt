此目录用于存放共享 H5（来自 mobile-apps/capacitor-app/www）。

构建鸿蒙包前，请先在本目录执行根目录的 sync-www.bat，
把 capacitor-app/www 下的 H5 资源同步到 rawfile/www/ 中。

LocalHttpServer 会从 rawfile/www 读取并以 http://localhost 提供。
