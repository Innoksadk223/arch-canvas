// 每条的高度包括上方 1px 分隔线。每栏第一条都不画这条线，分组时可等量抵消。
export const COLUMN_GAP = 24;
export const COLUMN_LABELS = ['自动', '单栏', '双栏', '三栏'];

// 只取连续区间。固定第一刀后，后两栏高度最接近的位置一定在余高一半的两侧。
// 第一刀右移时，第二刀只需向右扫描。先最小化最高栏，再最小化栏高差。
function balance(sum, count) {
  const n = sum.length - 1;
  const total = sum[n];
  let best = null;
  function consider(i, j) {
    const heights = j ? [sum[i], sum[j] - sum[i], total - sum[j]] : [sum[i], total - sum[i]];
    const height = Math.max(...heights);
    const spread = height - Math.min(...heights);
    if (!best || height < best.height || (height === best.height && spread < best.spread)) {
      best = { starts: j ? [0, i, j] : [0, i], height, spread };
    }
  }
  for (let i = 1, j = 2; i <= n - count + 1; i++) {
    if (count === 2) {
      consider(i);
      continue;
    }
    j = Math.max(j, i + 1);
    while (j < n - 1 && 2 * sum[j] < total + sum[i]) j++;
    consider(i, j);
    if (j > i + 1) consider(i, j - 1);
  }
  return best;
}

export function detailLayout(heights, width, singleHeight, preference = 0) {
  const sum = [0];
  for (const h of heights) sum.push(sum[sum.length - 1] + h);
  const total = sum[heights.length];
  const stride = width - 34 + COLUMN_GAP; // 每侧 16px 内边距 + 1px 边框
  const single = { starts: [0], width, height: singleHeight };
  if (heights.length < 2 || preference === 1 || (!preference && singleHeight <= 2 * width)) return single;
  function split(count) {
    const { starts, height } = balance(sum, count);
    return { starts, width: width + (count - 1) * stride, height: singleHeight - total + height };
  }
  if (preference) return split(Math.min(preference, heights.length));
  const two = split(2);
  // 简介或单条过长时，扩栏无助于降高。三栏也需有明显收益才自动采用。
  if (two.height > singleHeight * 0.85) return single;
  if (heights.length < 3 || two.height <= two.width * 1.5) return two;
  const three = split(3);
  return three.height <= two.height * 0.85 ? three : two;
}
