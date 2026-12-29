import assert from 'node:assert/strict';
import { computeEdgeGeometry, computeEdgeArrowGeometry } from './src/utils/edgeGeometry.js';
import { INK_PULSE_LEN, INK_PULSE_HALO_LEN, pulseStroke, splitCubicFromCenter } from './src/utils/inkPulse.js';

// SVG 虚线覆盖区间：[−offset, length−offset]；第一段以外的重复段不得回卷进视野。
for (const reverse of [false, true]) {
  const core = pulseStroke(INK_PULSE_LEN, reverse);
  const halo = pulseStroke(INK_PULSE_HALO_LEN, reverse);
  const centers = [];
  for (const key of ['--ink-from', '--ink-to']) {
    const center = s => s['--ink-len'] / 2 - s[key];
    assert.equal(center(core), center(halo));
    for (const s of [core, halo]) {
      assert.ok(-s[key] - s['--ink-gap'] < 0);
      assert.ok(-s[key] + s['--ink-len'] + s['--ink-gap'] > 100);
    }
    centers.push(center(core));
  }
  assert.deepEqual(centers, reverse ? [109, -9] : [-9, 109]);
}

const numbers = d => d.match(/-?\d+(?:\.\d+)?/g).map(Number);
let maxError = 0, count = 0;
for (const vertical of [false, true]) {
  for (const delta of [-600, -200, 0, 200, 600]) {
    for (const bend of [null, { dx: 35, dy: -48 }]) {
      const geom = computeEdgeGeometry({
        sourceX: 0, sourceY: 0, targetX: vertical ? delta : 66, targetY: vertical ? 66 : delta,
        sourcePosition: vertical ? 'bottom' : 'right', targetPosition: vertical ? 'top' : 'left',
        portOffsets: { sourceOffset: 5.5, targetOffset: -5.5 }, bend,
      });
      for (const dir of ['forward', 'both', 'none']) {
        const base = computeEdgeArrowGeometry(geom, dir);
        const result = computeEdgeArrowGeometry(geom, dir, { alignShaft: true });
        assert.deepEqual(result.arrows.map(a => a.tip), base.arrows.map(a => a.tip));
        if (dir === 'none') {
          assert.equal(result.trimmedPath, geom.path);
          const { left, right } = splitCubicFromCenter(geom);
          assert.deepEqual(numbers(left).slice(0, 2), numbers(right).slice(0, 2));
          assert.deepEqual(numbers(left).slice(-2), [geom.sourceX, geom.sourceY]);
          assert.deepEqual(numbers(right).slice(-2), [geom.targetX, geom.targetY]);
        }
        const line = numbers(result.trimmedPath);
        for (const arrow of result.arrows) {
          const [ax, ay, x, y, bx, by] = numbers(arrow.d);
          const [x0, y0, x1, y1] = arrow.end === 'source' ? [...line.slice(2, 4), ...line.slice(0, 2)] : line.slice(-4);
          const dx = x - (ax + bx) / 2, dy = y - (ay + by) / 2;
          const cross = dx * (y1 - y0) - dy * (x1 - x0);
          const dot = dx * (x1 - x0) + dy * (y1 - y0);
          const error = Math.abs(Math.atan2(cross, dot)) * 180 / Math.PI;
          assert.ok(error < 0.3, `箭头偏差 ${error}°`);
          maxError = Math.max(maxError, error);
          count++;
        }
      }
    }
  }
}
console.log(`脉冲方向、光晕与无向分段通过；${count} 枚箭头最大轴线偏差 ${maxError.toFixed(3)}°`);
