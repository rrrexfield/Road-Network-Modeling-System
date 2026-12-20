import { describe, expect, it } from 'vitest';
import { createNetworkSelectionLayers } from './network-selection-layer.js';

describe('地图编辑选中高亮图层', () => {
  it('空选中返回空图层，节点生成白晕与金色节点', () => {
    expect(createNetworkSelectionLayers(null)).toEqual([]);
    const layers = createNetworkSelectionLayers({
      kind: 'node',
      nodeId: 1881981626,
      position: [114.3, 30.5],
    });
    expect(layers.map((layer) => layer.id)).toEqual([
      'network-selection-node-halo',
      'network-selection-node',
    ]);
  });

  it('道路生成白晕与金色线，短折线不绘制', () => {
    const layers = createNetworkSelectionLayers({
      kind: 'way',
      wayId: 42,
      coordinates: [
        [114.3, 30.5],
        [114.31, 30.51],
      ],
    });
    expect(layers.map((layer) => layer.id)).toEqual([
      'network-selection-way-halo',
      'network-selection-way',
    ]);
    expect(
      createNetworkSelectionLayers({ kind: 'way', wayId: 42, coordinates: [[114.3, 30.5]] }),
    ).toEqual([]);
  });
});
