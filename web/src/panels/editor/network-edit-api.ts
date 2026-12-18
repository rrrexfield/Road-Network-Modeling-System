import type {
  NetworkEditResponse,
  NetworkExportFormat,
  NetworkImportFormat,
  NetworkImportResponse,
  NodeUpsertRequest,
  WayUpsertRequest,
} from '@gisalgo/shared';

export type NetworkApiResult<T> =
  { ok: true; data: T } | { ok: false; status: number; message: string };

export interface NetworkExportDownload {
  blob: Blob;
  filename: string;
  generation: string | null;
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  fallback: string,
): Promise<NetworkApiResult<T>> {
  try {
    const response = await fetch(url, init);
    if (!response.ok) {
      return { ok: false, status: response.status, message: await readError(response, fallback) };
    }
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : fallback,
    };
  }
}

export function upsertNode(
  nodeId: number,
  payload: NodeUpsertRequest,
): Promise<NetworkApiResult<NetworkEditResponse>> {
  return requestJson(
    `/api/network/nodes/${nodeId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    `保存节点 ${nodeId} 失败`,
  );
}

export function deleteNode(nodeId: number): Promise<NetworkApiResult<NetworkEditResponse>> {
  return requestJson(
    `/api/network/nodes/${nodeId}`,
    { method: 'DELETE' },
    `删除节点 ${nodeId} 失败`,
  );
}

export function upsertWay(
  wayId: number,
  payload: WayUpsertRequest,
): Promise<NetworkApiResult<NetworkEditResponse>> {
  return requestJson(
    `/api/network/ways/${wayId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    `保存道路 ${wayId} 失败`,
  );
}

export function deleteWay(wayId: number): Promise<NetworkApiResult<NetworkEditResponse>> {
  return requestJson(`/api/network/ways/${wayId}`, { method: 'DELETE' }, `删除道路 ${wayId} 失败`);
}

const IMPORT_ENDPOINT: Readonly<Record<NetworkImportFormat, string>> = {
  osm: '/api/import/osm',
  geojson: '/api/import/geojson',
  'gisalgo-custom': '/api/import/custom',
};

export async function importNetwork(
  format: NetworkImportFormat,
  file: File,
): Promise<NetworkApiResult<NetworkImportResponse>> {
  try {
    const body = format === 'osm' ? file : await file.text();
    return await requestJson<NetworkImportResponse>(
      IMPORT_ENDPOINT[format],
      {
        method: 'POST',
        headers: {
          'Content-Type': format === 'osm' ? 'application/xml' : 'application/json',
        },
        body,
      },
      `导入 ${format} 失败`,
    );
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : `导入 ${format} 失败`,
    };
  }
}

export async function exportNetwork(
  format: NetworkExportFormat,
  includeTopology = false,
): Promise<NetworkApiResult<NetworkExportDownload>> {
  const query = new URLSearchParams({ format });
  if (format === 'geojson' && includeTopology) query.set('includeTopology', '1');
  try {
    const response = await fetch(`/api/export?${query.toString()}`);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: await readError(response, '导出路网失败'),
      };
    }
    return {
      ok: true,
      data: {
        blob: await response.blob(),
        filename: format === 'geojson' ? 'gisalgo-network.geojson' : 'gisalgo-network-custom.json',
        generation: response.headers.get('X-Network-Generation'),
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : '导出路网失败',
    };
  }
}

/** 触发浏览器下载；在无 DOM 的测试环境中安全跳过。 */
export function triggerDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
