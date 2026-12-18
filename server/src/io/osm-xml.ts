import { TextDecoder } from 'node:util';
import { resolveRoadDirection } from '../topology/index.js';
import type { NetworkDocument } from './network-document.js';
import { extractTransferPoints } from './transfer-points.js';
import type { OsmRelation } from './osm-relations.js';

export interface OsmXmlProgress {
  bytesRead: number;
  nodesRead: number;
  waysRead: number;
  relationsRead: number;
}
export interface OsmXmlDiagnostic {
  code: string;
  elementType: 'node' | 'way' | 'relation';
  elementId?: number;
}
export interface OsmXmlImportResult {
  network: NetworkDocument;
  diagnostics: OsmXmlDiagnostic[];
  /** 明细最多100条，总数不截断。 */
  diagnosticCount: number;
  progress: OsmXmlProgress;
}

function decode(value: string): string {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/.test(value))
    throw new Error('OSM XML: 非法实体');
  return value.replace(/&([^;]+);/g, (_, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (named[entity] !== undefined) return named[entity];
    const n = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    if (!(
      n === 9 ||
      n === 10 ||
      n === 13 ||
      (n >= 32 && n <= 0xd7ff) ||
      (n >= 0xe000 && n <= 0xfffd) ||
      (n >= 0x10000 && n <= 0x10ffff)
    ))
      throw new Error('OSM XML: 非法字符实体');
    return String.fromCodePoint(n);
  });
}

function attributes(text: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  let rest = text;
  while (rest.trim()) {
    const match = /^\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(rest);
    if (!match) throw new Error('OSM XML: 非法属性');
    const name = match[1]!;
    if (Object.hasOwn(result, name)) throw new Error('OSM XML: 重复属性');
    result[name] = decode(match[2] ?? match[3]!);
    rest = rest.slice(match[0].length);
  }
  return result;
}
function integer(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}
function coordinate(value: string | undefined, limit: number): number | undefined {
  if (value === undefined || !value.trim()) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
}

/**
 * OSM 0.6快照XML的分块解析入口，供A直接传入上传请求流。
 * 保留节点、道路和关系原始标签，不构图、不写库。道路缺端点保留原nds并诊断，
 * 后续buildTopology按原始相邻段跳过缺口；方向不支持同样交给现有方向规则排除。
 * 不支持osmChange、DTD、外部实体或CDATA；语法残缺整次抛错，不返回部分成功。
 * 只保留当前token文本（上限1MiB），最终节点/道路/关系仍随输入规模占内存。
 */
export async function importOsmXml(
  chunks: AsyncIterable<Uint8Array>,
  options: { totalBytes?: number; onProgress?: (progress: OsmXmlProgress) => void } = {},
): Promise<OsmXmlImportResult> {
  const result: OsmXmlImportResult = {
    network: { nodes: new Map(), ways: [], nodeTags: new Map(), relations: [] },
    diagnostics: [],
    diagnosticCount: 0,
    progress: { bytesRead: 0, nodesRead: 0, waysRead: 0, relationsRead: 0 },
  };
  type Element = {
    type: 'node' | 'way' | 'relation';
    id?: number;
    lat?: number;
    lon?: number;
    tags: { k: string; v: string }[];
    nds: number[];
    members: OsmRelation['members'];
    invalid: boolean;
  };
  let current: Element | undefined;
  const stack: string[] = [];
  let rooted = false;
  let closed = false;
  const waysSeen = new Set<number>(),
    relationsSeen = new Set<number>();
  const transferWays: { id: number; nds: number[]; tags: { k: string; v: string }[] }[] = [];
  const report = (code: string, type: Element['type'], id?: number) => {
    result.diagnosticCount++;
    if (result.diagnostics.length < 100)
      result.diagnostics.push({
        code,
        elementType: type,
        ...(id === undefined ? {} : { elementId: id }),
      });
  };
  function finish(): void {
    const e = current!;
    current = undefined;
    if (e.invalid || e.id === undefined) return;
    const net = result.network;
    if (e.type === 'node') {
      if (net.nodes.has(e.id)) {
        report('duplicate-id', e.type, e.id);
        return;
      }
      net.nodes.set(e.id, [e.lat!, e.lon!]);
      if (e.tags.length) net.nodeTags.set(e.id, e.tags);
    } else if (e.type === 'way') {
      if (waysSeen.has(e.id)) {
        report('duplicate-id', e.type, e.id);
        return;
      }
      waysSeen.add(e.id);
      const tags = Object.fromEntries(e.tags.map((t) => [t.k, t.v]));
      if (['amenity', 'railway', 'station', 'public_transport'].some((k) => tags[k] !== undefined))
        transferWays.push({ id: e.id, nds: e.nds, tags: e.tags });
      if (tags.highway === undefined) return;
      if (e.nds.length < 2) {
        report('short-way', e.type, e.id);
        return;
      }
      if (resolveRoadDirection(tags) === 'unsupported')
        report('unsupported-direction', e.type, e.id);
      net.ways.push({
        id: e.id,
        highway: tags.highway,
        tags,
        nds: e.nds,
        ...(tags.name === undefined ? {} : { name: tags.name }),
      });
    } else {
      if (relationsSeen.has(e.id)) {
        report('duplicate-id', e.type, e.id);
        return;
      }
      relationsSeen.add(e.id);
      net.relations.push({ id: e.id, tags: e.tags, members: e.members });
    }
  }
  function token(text: string): void {
    if (text.startsWith('<!--')) return;
    if (text.startsWith('<?')) {
      if (rooted || !/^<\?xml\s[\s\S]*\?>$/.test(text)) throw new Error('OSM XML: 非法声明');
      return;
    }
    const end = /^<\/([\w:.-]+)\s*>$/.exec(text);
    if (end) {
      const name = end[1]!;
      if (stack.pop() !== name) throw new Error('OSM XML: 结束标签不匹配');
      if (current?.type === name) finish();
      if (name === 'osm') closed = true;
      return;
    }
    const start = /^<([\w:.-]+)([\s\S]*?)(\/?)>$/.exec(text);
    if (!start) throw new Error('OSM XML: 不支持的标签或声明');
    const name = start[1]!,
      attrs = attributes(start[2]!);
    const parent = stack.at(-1);
    if (closed) throw new Error('OSM XML: 根元素之后出现内容');
    if (!parent) {
      if (name !== 'osm' || rooted || (attrs.version !== undefined && attrs.version !== '0.6'))
        throw new Error('OSM XML: 需要OSM 0.6快照');
      rooted = true;
    } else if (parent === 'osm' && ['node', 'way', 'relation'].includes(name)) {
      const type = name as Element['type'];
      const id = integer(attrs.id);
      current = { type, id, tags: [], nds: [], members: [], invalid: id === undefined };
      result.progress[
        type === 'node' ? 'nodesRead' : type === 'way' ? 'waysRead' : 'relationsRead'
      ]++;
      if (id === undefined) report('invalid-id', type);
      if (type === 'node') {
        current.lat = coordinate(attrs.lat, 90);
        current.lon = coordinate(attrs.lon, 180);
        if (current.lat === undefined || current.lon === undefined) {
          current.invalid = true;
          report('invalid-coordinate', type, id);
        }
      }
    } else if (current && parent === current.type) {
      if (name === 'tag' && attrs.k !== undefined && attrs.v !== undefined)
        current.tags.push({ k: attrs.k, v: attrs.v });
      else if (name === 'nd' && current.type === 'way' && integer(attrs.ref) !== undefined)
        current.nds.push(integer(attrs.ref)!);
      else if (
        name === 'member' &&
        current.type === 'relation' &&
        ['node', 'way', 'relation'].includes(attrs.type ?? '') &&
        integer(attrs.ref) !== undefined
      )
        current.members.push({
          type: attrs.type!,
          ref: integer(attrs.ref)!,
          role: attrs.role ?? '',
        });
      else {
        current.invalid = true;
        report('invalid-child', current.type, current.id);
      }
    } else if (!(parent === 'osm' && name === 'bounds')) {
      throw new Error(`OSM XML: 不支持的嵌套元素 ${name}`);
    }
    if (start[3] === '/') {
      if (current?.type === name) finish();
      if (name === 'osm') closed = true;
    } else stack.push(name);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  function drain(): void {
    while (buffer.length) {
      buffer = buffer.trimStart();
      if (!buffer) return;
      if (!buffer.startsWith('<')) throw new Error('OSM XML: 非空文本内容');
      let end = -1;
      if (buffer.startsWith('<!--')) {
        const i = buffer.indexOf('-->', 4);
        if (i >= 0) end = i + 2;
      } else if (buffer.startsWith('<?')) {
        const i = buffer.indexOf('?>', 2);
        if (i >= 0) end = i + 1;
      } else {
        let quote = '';
        for (let i = 1; i < buffer.length; i++) {
          const c = buffer[i]!;
          if (quote) {
            if (c === quote) quote = '';
          } else if (c === '"' || c === "'") quote = c;
          else if (c === '>') {
            end = i;
            break;
          }
        }
      }
      if (end < 0) {
        if (buffer.length > 1024 * 1024) throw new Error('OSM XML: 单标签过长');
        return;
      }
      if (end > 1024 * 1024) throw new Error('OSM XML: 单标签过长');
      token(buffer.slice(0, end + 1));
      buffer = buffer.slice(end + 1);
    }
  }
  for await (const chunk of chunks) {
    result.progress.bytesRead += chunk.byteLength;
    buffer += decoder.decode(chunk, { stream: true });
    drain();
    options.onProgress?.({ ...result.progress });
  }
  buffer += decoder.decode();
  drain();
  if (buffer.trim() || stack.length || !rooted || !closed) throw new Error('OSM XML: 文件不完整');
  for (const way of result.network.ways)
    if (way.nds.some((id) => !result.network.nodes.has(id)))
      report('missing-node-reference', 'way', way.id);
  for (const relation of result.network.relations) {
    if (
      relation.members.some((m) =>
        m.type === 'node'
          ? !result.network.nodes.has(m.ref)
          : m.type === 'way'
            ? !waysSeen.has(m.ref)
            : !relationsSeen.has(m.ref),
      )
    )
      report('missing-member-reference', 'relation', relation.id);
  }
  result.network.transferPoints = extractTransferPoints({
    nodes: [...result.network.nodes].map(([id, [lat, lon]]) => ({
      id,
      lat,
      lon,
      tags: result.network.nodeTags.get(id) ?? [],
    })),
    ways: transferWays,
  });
  options.onProgress?.({ ...result.progress });
  return result;
}
