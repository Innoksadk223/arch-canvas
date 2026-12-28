/**
 * 前后端共用的 .arch.md DSL 解析 / 序列化器（来自 shared/dsl.mjs）。
 * 前端在这里统一转出，避免各处直接写 alias 路径。
 */
export {
  DEFAULT_VIEWPORT,
  emptyLayout,
  makeEdgeId,
  normalizeEdgeDirection,
  EDGE_DIRECTIONS,
  sanitizeNodeId,
  sanitizeBoardId,
  normalizeNodes,
  normalizeDetailText,
  normalizeEdges,
  normalizeLayout,
  pruneLayoutToNodes,
  parseArchMd,
  serializeArchMd,
  compactEdgeLines,
  containsLayoutData,
} from '@shared/dsl.mjs';

import { serializeArchMd } from '@shared/dsl.mjs';

/** 把画布文档（title/desc/nodes/edges）序列化为精简 .arch.md 文本 */
export function serializeDoc(doc) {
  return serializeArchMd({
    title: doc?.title ?? '',
    desc: doc?.desc ?? '',
    nodes: doc?.nodes ?? [],
    edges: doc?.edges ?? [],
  });
}
