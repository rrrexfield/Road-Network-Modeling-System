/**
 * 路网图层：把 /api/network 返回的 GeoJSON 经视口裁剪与三档 LOD 渲染成 deck.gl PathLayer。
 *
 * 配色与线宽统一取自 @gisalgo/shared（前后端共用），本文件不硬编码颜色。
 */
import { PathLayer } from '@deck.gl/layers';
import { highwayWidth, type RoadFeature } from '@gisalgo/shared';
import {
  createRoadColorResolver,
  type RoadColorMode,
  type RoadColorSpeedContext,
} from './road-color-model.js';
import {
  ROAD_LOD_FULL_MIN_ZOOM,
  buildRoadRenderModel,
  queryRoadViewport,
  type RoadLodLevel,
  type RoadRenderItem,
} from './road-lod.js';

export interface RoadLayerOptions {
  colorMode?: RoadColorMode;
  speedContext?: RoadColorSpeedContext;
  /** 权重/时段变化键；变化时强制 deck.gl 重算 getColor 属性。 */
  colorUpdateKey?: string;
}

/** 以已裁剪的 Way 子集和指定 LOD 创建图层；颜色/权重变化复用同一批几何。 */
export function createRoadsLayerFromView(
  data: RoadRenderItem[],
  lod: RoadLodLevel,
  options: RoadLayerOptions = {},
): PathLayer<RoadRenderItem> {
  const getColor = createRoadColorResolver(options.colorMode ?? 'highway', options.speedContext);
  return new PathLayer<RoadRenderItem>({
    id: `roads-${options.colorMode ?? 'highway'}-${lod}`,
    data,
    getPath: (item) => item.paths[lod],
    getColor: (item) => getColor(item.feature),
    getWidth: (item) => highwayWidth(item.feature.properties.highway),
    widthUnits: 'meters',
    widthMinPixels: 1,
    capRounded: true,
    jointRounded: true,
    pickable: true,
    updateTriggers: {
      getPath: [lod],
      getColor: [options.colorMode ?? 'highway', options.colorUpdateKey ?? ''],
    },
  });
}

/** 兼容一次性创建全量图层的调用方；主界面按视口使用 build/query + createRoadsLayerFromView。 */
export function createRoadsLayer(
  data: RoadFeature[],
  options: RoadLayerOptions = {},
): PathLayer<RoadRenderItem> {
  const model = buildRoadRenderModel(data);
  const view =
    model.bounds === null
      ? null
      : queryRoadViewport(model, model.bounds, ROAD_LOD_FULL_MIN_ZOOM, { bufferRatio: 0 });
  return createRoadsLayerFromView(view?.items ?? [], view?.lod ?? 'full', options);
}
