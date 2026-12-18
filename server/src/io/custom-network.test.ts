import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  exportCustomNetwork,
  importCustomNetwork,
  PersistentTurnService,
  type NetworkDocument,
} from './index.js';
import { buildTopology } from '../topology/index.js';

function document(): NetworkDocument {
  return {
    nodes: new Map([
      [1, [30, 114]],
      [2, [30.1, 114.1]],
      [3, [30.2, 114.2]],
    ]),
    ways: [
      { id: 10, highway: 'residential', tags: { oneway: 'yes', maxspeed: '30' }, nds: [1, 2] },
      { id: 20, highway: 'residential', tags: { oneway: 'yes', access: 'yes' }, nds: [2, 3] },
    ],
    nodeTags: new Map([[2, [{ k: 'name', v: '中文节点' }]]]),
    relations: [
      {
        id: 99,
        tags: [{ k: 'type', v: 'restriction' }],
        members: [{ type: 'node', ref: 2, role: 'via' }],
      },
    ],
    transferPoints: {
      points: [{ id: 4, kind: 'bus', position: [114.1, 30.1], name: '公交站' }],
      sources: [
        {
          pointId: 4,
          sourceType: 'node',
          sourceId: 2,
          modes: ['walk', 'bus'],
          positionMethod: 'osm-node',
        },
      ],
      issues: [],
    },
    dataWarnings: ['测试来源说明'],
  };
}
describe('自定义格式与稳定禁转导出', () => {
  it('JSON往返保留节点、标签、方向、关系和人工规则，不保存edgeId', () => {
    const d = document();
    const dir = mkdtempSync(join(tmpdir(), 'gisalgo-custom-'));
    try {
      const service = new PersistentTurnService(buildTopology(d.nodes, d.ways), {
        databasePath: join(dir, 'turns.sqlite'),
        dataset: 'test',
        mode: 'car',
      });
      expect(service.getStableSnapshot()).toMatchObject({ saved: false, records: [] });
      service.setTurns(2, { forbidden: [{ fromEdge: 0, toEdge: 1 }] });
      const { mode, ...snapshot } = service.getStableSnapshot();
      d.turns = { [mode]: snapshot };
      const encoded = exportCustomNetwork(d);
      const json = JSON.stringify(encoded);
      expect(json).not.toContain('fromEdge');
      const restored = importCustomNetwork(JSON.parse(json)).network;
      expect(restored).toEqual(d);
      encoded.ways[0]!.tags.maxspeed = '99';
      expect(d.ways[0]!.tags.maxspeed).toBe('30');
      service.setTurns(2, { forbidden: [] });
      const cleared = service.getStableSnapshot();
      expect(cleared).toMatchObject({ saved: true, records: [] });
      expect(
        new PersistentTurnService(buildTopology(d.nodes, d.ways), {
          databasePath: join(dir, 'turns.sqlite'),
          dataset: 'test',
        }).getStableSnapshot(),
      ).toMatchObject({ saved: true, records: [] });
    } finally {
      if (!resolve(dir).startsWith(resolve(tmpdir()) + sep)) throw Error('路径越界');
      rmSync(dir, { recursive: true });
    }
  });
  it.each(['version', 'coordinate', 'duplicate', 'turns', 'facility'])(
    '拒绝损坏输入：%s',
    (kind) => {
      const encoded = exportCustomNetwork(document());
      if (kind === 'version') (encoded as { version: number }).version = 2;
      if (kind === 'coordinate') encoded.nodes[0]![1] = NaN;
      if (kind === 'duplicate') encoded.nodes.push(encoded.nodes[0]!);
      if (kind === 'turns') encoded.turns = { car: { saved: true, records: [{} as never] } };
      if (kind === 'facility') encoded.transferPoints!.points[0]!.position[0] = Infinity;
      expect(() => importCustomNetwork(encoded)).toThrow();
    },
  );
});
