import { createController } from './controller.mjs';
import { createAdapter } from './runtime-adapter.mjs';

let active;
let activationGeneration = 0;

export function createWorker(adapterFactory = createAdapter) {
return async function activate(orca) {
  const activation = ++activationGeneration;
  active?.dispose();
  active = undefined;
  const adapter = await adapterFactory();
  if (activation !== activationGeneration) return { dispose() {} };
  let lastStatus = '';
  let settingsRevision = 0, disposed = false;
  const controller = createController({
    ...adapter,
    onChange(snapshot) {
      orca.panels.post('updater.changed', snapshot);
      const latest = snapshot.days[0];
      const text = snapshot.busy ? 'CLI 검사 중' : latest ? `CLI ${latest.localDay.slice(5)} ${latest.status === 'success' ? '완료' : latest.status === 'running' ? '진행 중' : '확인 필요'}` : 'CLI 업데이트 대기';
      const tone = snapshot.busy ? 'accent' : latest?.status === 'success' ? 'success' : latest?.status === 'failed' ? 'warning' : 'neutral';
      const status = JSON.stringify({ text, tone });
      if (status !== lastStatus) {
        lastStatus = status;
        void orca.host.call('statusBar.update', { id: 'updater-status', text, tone, tooltip: snapshot.message }).catch(() => {});
      }
    }
  });
  orca.panels.handle('updater.snapshot', () => controller.snapshot());
  orca.panels.handle('updater.refresh', () => controller.refresh());
  orca.panels.handle('updater.run', () => controller.startManual());
  const applyAutomatic = async () => {
    const revision = ++settingsRevision;
    const enabled = await orca.settings.get('automaticEnabled');
    if (disposed || revision !== settingsRevision) return;
    if (enabled === true) controller.startAutomatic();
    else controller.stopAutomatic();
  };
  orca.panels.handle('updater.configure', async input => {
    if (!input || typeof input.automaticEnabled !== 'boolean' || Object.keys(input).some(key => key !== 'automaticEnabled')) throw new Error('자동 실행 설정 형식 오류');
    await orca.settings.set('automaticEnabled', input.automaticEnabled);
    await applyAutomatic();
    return controller.snapshot();
  });
  orca.commands.register('updater.summary', async () => {
    const snapshot = await controller.refresh();
    return snapshot.message;
  });
  orca.commands.register('updater.run', () => controller.startManual());
  const subscription = orca.settings.onDidChange(() => { void applyAutomatic().catch(() => orca.log('자동 실행 설정을 읽지 못했습니다.')); });
  const dispose = () => {
    disposed = true;
    ++settingsRevision;
    subscription.dispose();
    controller.stop();
  };
  active = { dispose };
  await controller.start();
  await applyAutomatic();
  return { dispose };
}
}

export default createWorker();

export function deactivate() {
  ++activationGeneration;
  active?.dispose();
  active = undefined;
}
