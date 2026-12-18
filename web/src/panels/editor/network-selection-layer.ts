import type { Layer } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { NetworkSelection } from './network-editor.js';

const HALO_COLOR: [number, number, number, number] = [255, 255, 255, 225];
const ACCENT_COLOR: [number, number, number, number] = [242, 198, 109, 255];
const OUTLINE_COLOR: [number, number, number, number] = [12, 16, 20, 235];

/** 地图编辑选中态：节点用白晕金点，道路用白晕金线。 */
export function createNetworkSelectionLayers(selection: NetworkSelection | null): Layer[] {
  if (selection === null) return [];
  if (selection.kind === 'node') {
    const data = [selection.position];
    return [
      new ScatterplotLayer<[number, number]>({
        id: 'network-selection-node-halo',
        data,
        getPosition: (position) => position,
        getFillColor: HALO_COLOR,
        getRadius: 10,
        radiusUnits: 'pixels',
        pickable: false,
      }),
      new ScatterplotLayer<[number, number]>({
        id: 'network-selection-node',
        data,
        getPosition: (position) => position,
        getFillColor: ACCENT_COLOR,
        getLineColor: OUTLINE_COLOR,
        getRadius: 6,
        radiusUnits: 'pixels',
        lineWidthMinPixels: 2,
        stroked: true,
        pickable: false,
      }),
    ];
  }

  if (selection.coordinates.length < 2) return [];
  const data = [selection.coordinates];
  return [
    new PathLayer<[number, number][]>({
      id: 'network-selection-way-halo',
      data,
      getPath: (path) => path,
      getColor: HALO_COLOR,
      getWidth: 10,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      pickable: false,
    }),
    new PathLayer<[number, number][]>({
      id: 'network-selection-way',
      data,
      getPath: (path) => path,
      getColor: ACCENT_COLOR,
      getWidth: 5.5,
      widthUnits: 'pixels',
      capRounded: true,
      jointRounded: true,
      pickable: false,
    }),
  ];
}
