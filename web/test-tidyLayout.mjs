import assert from 'node:assert/strict';
import { computeDagreLayout, computeTidyLayout, collides } from './src/utils/graph.js';
import { measureRoutes } from './src/utils/tidyLayout.js';

const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i + 1}`, title: `节点${i + 1}` }));
const pairs = [[1,4],[1,5],[2,4],[2,6],[3,5],[3,6],[4,7],[5,7],[5,8],[6,9],[7,10],[8,10],[8,11],[9,11],[10,12],[11,12],[1,8],[3,7],[2,11],[5,12]];
const edges = pairs.map(([a, b]) => ({ id: `n${a}->n${b}`, source: `n${a}`, target: `n${b}` }));
for (const direction of ['LR', 'TB']) {
  for (const height of [74, 98, null]) {
    const mixed = height === null;
    const sizes = Object.fromEntries(nodes.map(({ id }, i) => [id, {
      width: mixed ? 220 + i % 3 * 41 : 232, height: mixed ? 75 + i % 4 * 39 : height,
    }]));
    const options = { direction, sizes, edgeBends: mixed ? { 'n1->n8': { dx: 12, dy: -47 } } : {} };
    const input = { nodes, edges, layoutDir: direction, nodeSizes: sizes, edgeBends: options.edgeBends };
    const base = computeDagreLayout(nodes, edges, direction, sizes);
    const result = computeTidyLayout(nodes, edges, options);
    assert.deepEqual(computeTidyLayout(nodes, edges, options), result);
    assert.equal(result.direction, direction);
    for (const { id } of nodes) {
      assert.equal(collides(result.positions[id], result.positions, id, 24, 24, sizes, sizes[id]), false);
      const axis = direction === 'LR' ? 'x' : 'y';
      assert.equal(result.positions[id][axis], base[id][axis]);
    }
    const before = measureRoutes(input, base), after = measureRoutes(input, result.positions);
    console.log(direction, mixed ? '混排' : `等高 ${height}`, before, '→', after);
    assert.equal(after.through, 0);
    assert.ok(after.through < before.through && after.crossings < before.crossings);
    const chain = nodes.slice(0, 3);
    const links = [{ id: 'a', source: 'n1', target: 'n2' }, { id: 'b', source: 'n2', target: 'n3' }];
    assert.deepEqual(computeTidyLayout(chain, links, options).positions, computeDagreLayout(chain, links, direction, sizes));
    assert.deepEqual(computeTidyLayout(nodes, [], options).positions, computeDagreLayout(nodes, [], direction, sizes));
  }
}
