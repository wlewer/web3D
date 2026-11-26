import { describe, it, expect } from 'vitest';
import { canonicalModelKey, fileContentKey } from './session';

describe('持久化模型身份', () => {
  it('URL 去 query/hash，保留 origin+path', () => {
    expect(canonicalModelKey('https://cdn.example.com/a/b.glb?token=1#x')).toBe('https://cdn.example.com/a/b.glb');
    expect(canonicalModelKey('/api/v1/models/x.glb?token=2')).toBe('http://local/api/v1/models/x.glb');
  });

  it('blob/data URL 保持原样（会话内临时资源）', () => {
    expect(canonicalModelKey('blob:http://localhost/abc')).toBe('blob:http://localhost/abc');
    expect(canonicalModelKey('data:model/gltf-binary;base64,AAA')).toBe('data:model/gltf-binary;base64,AAA');
  });

  it('本地文件按内容指纹区分：同名同大小不同内容 → 不同 key', async () => {
    const a = await fileContentKey(new TextEncoder().encode('model-a').buffer, 'same.glb', 7);
    const b = await fileContentKey(new TextEncoder().encode('model-b').buffer, 'same.glb', 7);
    expect(a).toMatch(/^file:sha256:[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('同一内容重复计算 key 稳定', async () => {
    const buf = new TextEncoder().encode('stable').buffer;
    expect(await fileContentKey(buf, 'x.glb', 6)).toBe(await fileContentKey(buf, 'x.glb', 6));
  });
});
