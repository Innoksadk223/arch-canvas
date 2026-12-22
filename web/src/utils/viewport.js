/**
 * 画布视口相关常量。
 *
 * 注意：@xyflow/system 的 parsePadding 会把 number 类型的 padding 用 Math.floor 向下取整，
 * 传入 0.18 会变成 0px，导致「适应画面」时卡片贴边甚至被裁切。
 * 因此 fitView 的留白必须使用带单位的百分比字符串（或像素值），统一从这里取值。
 */
export const FIT_PADDING = Object.freeze({
  top: '8%',
  right: '4%',
  bottom: '8%',
  left: '4%',
});
