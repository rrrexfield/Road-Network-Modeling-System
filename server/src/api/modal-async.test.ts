import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LoadedNetwork } from '../io/loader.js';
import { createModalRuntimeRegistry } from './modal-runtime.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep))
      throw new Error('测试清理路径越界');
    rmSync(directory, { recursive: true });
  }
});

function makeModalNetwork(): LoadedNetwork {
  const nodes: [number, [number, number]][] = [
    [11, [30.5, 114.3]],
    [12, [30.5, 114.31]],
    [13, [30.5, 114.32]],
    [14, [30.51, 114.31]],
  ];
  const ways = [
    { id: 501, highway: 'primary', tags: {}, nds: [11, 12] },
    { id: 502, highway: 'secondary', tags: {}, nds: [12, 13] },
    { id: 503, highway: 'residential', tags: {}, nds: [12, 14] },
  ];
  return {
    meta: {
      source: 'test',
      generatedAt: '2026-12-30T00:00:00.000Z',
      nodeCount: nodes.length,
      wayCount: ways.length,
      segmentCount: 3,
      bbox: [114.3, 30.5, 114.32, 30.51],
    },
    nodes: new Map(nodes),
    ways,
    geojson: { type: 'FeatureCollection', features: [] },
    nodeTags: new Map(),
    relations: [],
    transferPoints: { points: [], sources: [], issues: [] },
    dataWarnings: [],
  };
}

function makeRegistry() {
  const dir = mkdtempSync(join(tmpdir(), 'gisalgo-modal-async-test-'));
  directories.push(dir);
  return createModalRuntimeRegistry(makeModalNetwork(), {
    databasePath: join(dir, 'turns.sqlite'),
    dataset: 'modal-async',
  });
}

describe('模态运行时异步构建与缓存', () => {
  it('runtimeAsync 并发去重：同一实例且与同步 runtime 等价', async () => {
    const registry = makeRegistry();
    const [a, b] = await Promise.all([
      registry.runtimeAsync('car'),
      registry.runtimeAsync('car'),
    ]);
    expect(a).toBe(b);
    expect(a).toBe(registry.runtime('car'));
    expect(a.graph.nodes().next().value).toBeDefined();
  });

  it('featuresJsonAsync 缓存且与同步 featuresJson 一致；replace 后失效重建', async () => {
    const registry = makeRegistry();
    const json1 = await registry.featuresJsonAsync('car');
    const json2 = await registry.featuresJsonAsync('car');
    expect(json1).toBe(json2);
    expect(json1).toBe(registry.featuresJson('car'));
    const parsed = JSON.parse(json1) as { features: unknown[] };
    expect(parsed.features.length).toBe(3);

    const newNet = makeModalNetwork();
    newNet.nodes.set(15, [30.49, 114.29]);
    newNet.ways.push({ id: 504, highway: 'residential', tags: {}, nds: [11, 15] });
    registry.replace(newNet);
    const json3 = await registry.featuresJsonAsync('car');
    expect(json3).not.toBe(json1);
    const parsed3 = JSON.parse(json3) as { features: { properties: { id: number } }[] };
    expect(parsed3.features.some((f) => f.properties.id === 504)).toBe(true);
  });

  it('compressedViewAsync 与同步压缩视图一致，二次调用命中缓存', async () => {
    const registry = makeRegistry();
    const runtime = await registry.runtimeAsync('car');
    const first = await runtime.compressedViewAsync();
    expect(first.fresh).toBe(true);
    const second = await runtime.compressedViewAsync();
    expect(second.fresh).toBe(false);
    expect(second.view).toBe(first.view);
    const sync = runtime.compressedView();
    expect(sync.fresh).toBe(false);
    expect(sync.view.stats).toEqual(first.view.stats);
  });

  it('初始预热状态为 idle，prewarm 完成后为 ready', async () => {
    const registry = makeRegistry();
    expect(registry.getStatus().phase).toBe('idle');
    await registry.prewarm();
    expect(registry.getStatus().phase).toBe('ready');
    expect(registry.getStatus().completed).toContain('汽车路径图');
    expect(registry.getStatus().completed).toContain('汽车路网图');
  });
});
