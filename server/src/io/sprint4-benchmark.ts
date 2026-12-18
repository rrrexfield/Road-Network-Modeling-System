/** #83一次性真实子集验收；命令与测量边界见docs/sprint4-wuhan-benchmark.md。 */
import { readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { deepStrictEqual } from 'node:assert';
import {
  importOsmXml,
  importCustomNetwork,
  exportCustomNetwork,
  importGeoJson,
  exportGeoJson,
  rebuildNetworkTopology,
  type NetworkDocument,
  type LoadedWay,
  type OsmRelation,
} from './index.js';

const file = resolve(process.argv[2] ?? 'data/derived/wuhan-sprint2.json');
const limit = Number(process.argv[3] ?? 5000);
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('道路数量须为正整数');
const hash = createHash('sha256');
for await (const chunk of createReadStream(file)) hash.update(chunk);
const sourceHash = hash.digest('hex');
function subset(): NetworkDocument {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as {
    nodes: [number, number, number][];
    ways: LoadedWay[];
    nodeTags: [number, { k: string; v: string }[]][];
    relations: OsmRelation[];
  };
  const ways = raw.ways.slice(0, limit);
  const wanted = new Set(ways.flatMap((w) => w.nds));
  const wayIds = new Set(ways.map((w) => w.id));
  const nodes = new Map(
    raw.nodes
      .filter(([id]) => wanted.has(id))
      .map(([id, lat, lon]) => [id, [lat, lon] as [number, number]]),
  );
  const relations = raw.relations.filter((r) =>
    r.members.every((m) =>
      m.type === 'node' ? nodes.has(m.ref) : m.type === 'way' && wayIds.has(m.ref),
    ),
  );
  return {
    nodes,
    ways,
    nodeTags: new Map(raw.nodeTags.filter(([id]) => nodes.has(id))),
    relations,
  };
}
let network = subset();
const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;
gc?.();
const baseline = process.memoryUsage();
const samples: {
  stage: string;
  ms: number;
  rssMiB: number;
  heapMiB: number;
  cumulativeMaxRssMiB: number;
}[] = [];
async function measure<T>(stage: string, run: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await run();
  const memory = process.memoryUsage();
  samples.push({
    stage,
    ms: +(performance.now() - start).toFixed(2),
    rssMiB: +(memory.rss / 2 ** 20).toFixed(2),
    heapMiB: +(memory.heapUsed / 2 ** 20).toFixed(2),
    cumulativeMaxRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
  });
  return result;
}
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
const tags = (values: { k: string; v: string }[]) =>
  values.map(({ k, v }) => `<tag k="${escape(k)}" v="${escape(v)}"/>`).join('');
async function* xml() {
  let text = '<osm version="0.6">';
  function* elements() {
    for (const [id, [lat, lon]] of network.nodes)
      yield `<node id="${id}" lat="${lat}" lon="${lon}">${tags(network.nodeTags.get(id) ?? [])}</node>`;
    for (const w of network.ways) {
      const values = {
        ...w.tags,
        highway: w.highway,
        ...(w.name === undefined ? {} : { name: w.name }),
      };
      yield `<way id="${w.id}">${w.nds.map((ref) => `<nd ref="${ref}"/>`).join('')}${tags(Object.entries(values).map(([k, v]) => ({ k, v })))}</way>`;
    }
    for (const r of network.relations)
      yield `<relation id="${r.id}">${r.members.map((m) => `<member type="${m.type}" ref="${m.ref}" role="${escape(m.role)}"/>`).join('')}${tags(r.tags)}</relation>`;
  }
  for (const element of elements()) {
    text += element;
    if (text.length >= 65536) {
      yield Buffer.from(text);
      text = '';
    }
  }
  yield Buffer.from(text + '</osm>');
}
const parsed = await measure('encode-real-subset-and-import-xml', () => importOsmXml(xml()));
deepStrictEqual(parsed.network.nodes, network.nodes);
deepStrictEqual(
  parsed.network.ways.map((w) => [w.id, w.nds]),
  network.ways.map((w) => [w.id, w.nds]),
);
network = parsed.network;
const custom = await measure('custom-json-export-parse-import', () =>
  importCustomNetwork(JSON.parse(JSON.stringify(exportCustomNetwork(network)))),
);
deepStrictEqual(custom.network, network);
const geo = await measure('geojson-extension-export-parse-import', () =>
  importGeoJson(JSON.parse(JSON.stringify(exportGeoJson(network, { includeTopology: true })))),
);
deepStrictEqual(geo.network, network);
const rebuilt = await measure('rebuild-base-and-car', () =>
  rebuildNetworkTopology(network, { modes: ['car'] }),
);
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      source: file,
      sourceHash,
      selection: `first ${limit} ways, referenced nodes, nodeTags and fully-contained relations`,
      nodes: network.nodes.size,
      ways: network.ways.length,
      nodeTags: network.nodeTags.size,
      relations: network.relations.length,
      xmlBytes: parsed.progress.bytesRead,
      xmlDiagnostics: parsed.diagnosticCount,
      baseEdges: rebuilt.base.edges.length,
      carEdges: rebuilt.modal.car!.topology.edges.length,
      baseIssues: rebuilt.base.issues.length,
      carIssues: rebuilt.modal.car!.topology.issues.length,
      carOsmIssues: rebuilt.turns.car!.importReport.issues.length,
      baselineRssMiB: +(baseline.rss / 2 ** 20).toFixed(2),
      samples,
      note: 'single run; XML is re-encoded from real derived subset; cumulative maxRSS includes source preparation and earlier stages; not isolated per-stage peak',
    },
    null,
    2,
  ),
);
