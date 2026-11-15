import UIAbility from '@ohos.app.ability.UIAbility';
import type AbilityConstant from '@ohos.app.ability.AbilityConstant';
import type Want from '@ohos.app.ability.Want';
import type window from '@ohos.window';
import abilityAccessCtrl from '@ohos.abilityAccessCtrl';
import bundleManager from '@ohos.bundle.bundleManager';
import { LocalHttpServer } from '../common/LocalHttpServer';

const PERMISSIONS: Array<string> = [
  'ohos.permission.CAMERA',
  'ohos.permission.MICROPHONE',
  'ohos.permission.ACCELEROMETER',
  'ohos.permission.GYROSCOPE'
];

export default class EntryAbility extends UIAbility {
  private server: LocalHttpServer | null = null;

  async onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): Promise<void> {
    // 1) 申请相机 / 麦克风 / 传感器权限（getUserMedia 与 deviceorientation 必需）
    try {
      const atManager = abilityAccessCtrl.createAtManager();
      await atManager.requestPermissionsFromUser(this.context, PERMISSIONS);
    } catch (err) {
      console.error('[HarmonyOS] 权限申请失败:', err);
    }

    // 2) 启动本地 http 服务，以 http://localhost 提供 H5（安全上下文，getUserMedia 可用）
    this.server = new LocalHttpServer(this.context);
    try {
      const port = await this.server.start();
      AppStorage.setOrCreate('localUrl', `http://localhost:${port}/`);
      console.info(`[HarmonyOS] LocalHttpServer 已启动: ${port}`);
    } catch (err) {
      console.error('[HarmonyOS] 本地服务启动失败，回退 resource://rawfile:', err);
      AppStorage.setOrCreate('localUrl', 'resource://rawfile/www/index.html');
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err) {
        console.error('[HarmonyOS] loadContent 失败:', err);
      }
    });
  }

  onDestroy(): void {
    if (this.server) {
      this.server.stop();
    }
  }
}
