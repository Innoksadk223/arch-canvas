#!/usr/bin/env node
/**
 * 卡片形态纯函数自测
 * 运行：node web/test-cardTypes.mjs
 *
 * 覆盖：6 种形态（general/task/question/decision/points/compare）、自动判定优先级与用户现有画板典型节点、
 *      显式形态标记（含全角冒号、永久兼容 #形态:要点 / #形态:横排）覆盖与写回、隐藏标记去重、
 *      普通标签顺序保留、任务完成态 #状态:完成 往返、对照卡双栏解析/写回/互换/增删改与栏头识别、
 *      列表横排适用条件与回退、6 种形态尺寸估算、.arch.md 往返无损。
 */
import assert from 'node:assert/strict';
import {
  isFormTag,
  parseFormTag,
  markerToForm,
  readFormMarker,
  visibleTags,
  stripFormMarkers,
  setFormMarker,
  FORM_MARKER_TAGS,
  LEGACY_FORM_MARKER_TAGS,
  CARD_FORMS,
  FORM_LABELS,
  CARD_COLOR_OPTIONS,
  isColorTag,
  parseColorTag,
  readCardColor,
  setCardColor,
  setDetailColumns,
  cardColorLabel,
  isStatusTag,
  parseStatusTag,
  readStatusMarker,
  readTaskDone,
  setTaskDone,
  checkTask,
  withTaskDetails,
  subtask,
  setSolved,
  validateTagInput,
  nonEmptyDetails,
  computeAutoForm,
  canUseHorizontal,
  resolveCard,
  estimateNodeSize,
  nodeSizesMap,
  NODE_WIDTH_STD,
  NODE_WIDTH_WIDE,
  HORIZONTAL_MAX_CHARS,
  DEFAULT_COMPARE_TITLES,
  COMPARE_MAX_TITLE_CHARS,
  parseCompareHeader,
  parseCompareColumns,
  formatCompareDetails,
  swapCompareColumns,
  addCompareItem,
  updateCompareItem,
  removeCompareItem,
  setCompareTitles,
} from './src/utils/cardTypes.js';
import { detailLayout } from './src/utils/detailLayout.js';
import { parseArchMd, serializeArchMd } from '../shared/dsl.mjs';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack.split('\n').slice(0, 5).join('\n    ') : err}`);
  }
}

function section(title) {
  console.log(`\n▶ ${title}`);
}

function node(overrides = {}) {
  return {
    id: 'n1',
    title: '标题',
    detail: '',
    details: [],
    tags: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
section('形态枚举与常量');
test('6 种形态 key 与中文名齐全且唯一', () => {
  assert.deepEqual(CARD_FORMS, ['general', 'task', 'question', 'decision', 'points', 'compare']);
  assert.deepEqual(Object.keys(FORM_LABELS), CARD_FORMS);
  assert.deepEqual(
    CARD_FORMS.map((k) => FORM_LABELS[k]),
    ['通用', '任务', '问题', '判断', '列表', '对照'],
  );
  assert.equal(NODE_WIDTH_STD, 232);
  assert.equal(NODE_WIDTH_WIDE, 372);
  assert.equal(DEFAULT_COMPARE_TITLES.left, '左栏');
  assert.equal(DEFAULT_COMPARE_TITLES.right, '右栏');
  assert.equal(COMPARE_MAX_TITLE_CHARS, 12);
});

test('FORM_MARKER_TAGS 写回 7 个标记并兼容旧想法，旧 #形态:要点 仅保留读兼容', () => {
  assert.deepEqual(FORM_MARKER_TAGS, {
    general: '形态:通用',
    task: '形态:任务',
    idea: '形态:想法',
    decision: '形态:判断',
    question: '形态:问题',
    points: '形态:列表',
    horizontal: '形态:横排',
    compare: '形态:对照',
  });
  assert.equal(LEGACY_FORM_MARKER_TAGS.points, '形态:要点');
  assert.equal(markerToForm('horizontal'), 'points');
  assert.equal(markerToForm('compare'), 'compare');
  assert.equal(markerToForm('unknown'), null);
});

// ---------------------------------------------------------------------------
section('自动判定优先级与用户现有画板典型节点');
test('有简介 → 通用卡（即使无要点 / 有多条要点）', () => {
  const single = resolveCard(node({ title: '有简介', detail: '一句话简介' }));
  assert.equal(single.autoForm, 'general');
  assert.equal(single.form, 'general');
  assert.equal(single.width, NODE_WIDTH_STD);
  assert.equal(single.layout, null);
  assert.equal(single.showDetail, true);

  const multi = resolveCard(node({ detail: '一句话简介', details: ['要点一', '要点二'] }));
  assert.equal(multi.autoForm, 'general');
  assert.equal(multi.form, 'general');
  assert.equal(multi.width, NODE_WIDTH_STD);
});

test('无简介问句 / 标题「问题」「待解问题」→ 问题卡（优先于要点数）', () => {
  assert.equal(computeAutoForm(node({ title: '这个先扫台账是每个项目写一个，还是什么？' })), 'question');
  assert.equal(computeAutoForm(node({ title: '为什么选这个方案?' })), 'question');
  assert.equal(computeAutoForm(node({ title: '问题', details: ['a', 'b'] })), 'question');
  assert.equal(computeAutoForm(node({ title: '待解问题', details: ['a'] })), 'question');
  const info = resolveCard(node({ title: '纯看提示词的执行力够吗？', details: ['追问一', '追问二', '追问三'] }));
  assert.equal(info.form, 'question');
  assert.equal(info.width, NODE_WIDTH_STD);
  assert.equal(info.layout, null);
  assert.equal(info.showDetail, false);
});

test('有简介的问句标题仍判通用卡（简介优先）', () => {
  assert.equal(computeAutoForm(node({ title: '为什么？', detail: '已有简介' })), 'general');
});

test('无简介、非空要点 ≥ 2 → 列表卡·纵列（372px）', () => {
  const info = resolveCard(node({ detail: '', details: ['要点一', '要点二', '要点三'] }));
  assert.equal(info.autoForm, 'points');
  assert.equal(info.form, 'points');
  assert.equal(info.layout, 'vertical');
  assert.equal(info.width, NODE_WIDTH_WIDE);
  assert.deepEqual(info.points, ['要点一', '要点二', '要点三']);
});

test('无简介、无要点 → 紧凑通用卡（232px）', () => {
  const info = resolveCard(node({ title: '一句能独立成立的话', detail: '', details: [] }));
  assert.equal(info.autoForm, 'general');
  assert.equal(info.form, 'general');
  assert.equal(info.width, NODE_WIDTH_STD);
  assert.equal(info.showDetail, false);
  assert.equal(info.hideDetail, false);
  assert.equal(info.compact, true);
});

test('无简介仅 1 条要点 → 通用卡（其余 general）', () => {
  const info = resolveCard(node({ detail: '', details: ['唯一一条'] }));
  assert.equal(info.autoForm, 'general');
  assert.equal(info.form, 'general');
  assert.equal(info.width, NODE_WIDTH_STD);
});

test('空白简介与空白要点不参与判定；非空要点按 2 条计', () => {
  assert.equal(computeAutoForm(node({ detail: '   ', details: ['', '  '] })), 'general');
  assert.equal(computeAutoForm(node({ detail: '  ', details: ['a', '  ', 'b'] })), 'points');
  assert.deepEqual(nonEmptyDetails(['', ' a ', '  ', 'b']), ['a', 'b']);
});

test('用户现有 prompt-translator 典型节点：保持形态且不误判', () => {
  // n1：显式任务 + 简介
  const n1 = resolveCard(
    node({ title: '输入', detail: '用户输入了自然语言的需求，且匹配了任务领域', tags: ['形态:任务', '起点', '颜色:陶红'] }),
  );
  assert.equal(n1.form, 'task');
  assert.equal(n1.color, 'clay');
  assert.deepEqual(n1.visibleTags, ['起点']);
  // n2：有简介未标形态 → 通用
  const n2 = resolveCard(node({ title: 'AI行为', detail: '使用prompt-translator从wiki库中找出符合要求的专有名词', tags: ['主流程'] }));
  assert.equal(n2.form, 'general');
  // n3：无简介无细节 → 紧凑通用
  const n3 = resolveCard(node({ title: '然后开始执行任务', tags: ['终点', '颜色:藕紫'] }));
  assert.equal(n3.form, 'general');
  // n8：标题「问题」但显式标了 #形态:想法 → 尊重显式标记
  const n8 = resolveCard(
    node({
      title: '问题',
      details: ['怎么搜索？', '就比如使用xhs的话？输入什么搜索？', '已定方向：缺口回流 + 按领域轮换，种子词只作起点即可自然延伸'],
      tags: ['形态:想法'],
    }),
  );
  assert.equal(n8.form, 'general');
  assert.equal(n8.autoForm, 'question');
  // n9：有简介未标形态 → 通用
  const n9 = resolveCard(
    node({
      title: '领域1-前端设计',
      detail: '前端设计类。UI设计的理论和指导。包含质感，色彩，材料等等。比如玻璃拟态，长虹玻璃 / 磨砂半透 / 亲肤微磨砂',
    }),
  );
  assert.equal(n9.form, 'general');
  // n13：显式任务 + 简介
  const n13 = resolveCard(node({ title: '领域4-编程', detail: '代码结构与交互控制类，比如事件防抖、节流、守卫语句等', tags: ['形态:任务'] }));
  assert.equal(n13.form, 'task');
});

test('用户现有 cleanup-flow 典型节点：带简介通用、无简介「问题」判问题卡', () => {
  const n1 = resolveCard(node({ title: '阶段收口', detail: '任务完成或一个阶段交付的瞬间', tags: ['起点', '颜色:松绿'] }));
  assert.equal(n1.form, 'general');
  assert.equal(n1.color, 'pine');
  // n2：普通标签 #问题 不算形态；有简介仍是通用
  const n2 = resolveCard(node({ title: '现状卡点', detail: '「验收后删」「只列清单」都卡在「用户已验收」', tags: ['问题', '颜色:陶红'] }));
  assert.equal(n2.form, 'general');
  assert.deepEqual(n2.visibleTags, ['问题']);
  // n13：无简介、无形态标记、标题「问题」→ 问题卡
  const n13 = resolveCard(
    node({
      title: '问题',
      details: ['这个先扫台账是每个项目写一个，还是什么？', '纯看提示词的执行力够吗？', '答一：一份全机共用的台账', '答二：不够'],
    }),
  );
  assert.equal(n13.form, 'question');
  assert.equal(n13.width, NODE_WIDTH_STD);
});

// ---------------------------------------------------------------------------
section('显式形态标记与全角冒号（永久兼容旧 #形态:要点 / #形态:横排）');
test('标记识别：半角 / 全角冒号 / 旧标记 / 未知值', () => {
  assert.equal(isFormTag('形态:任务'), true);
  assert.equal(isFormTag('#形态：想法'), true);
  assert.equal(isFormTag('#形态:对照'), true);
  assert.equal(isFormTag('形态:未知'), true);
  assert.equal(isFormTag('形态'), false);
  assert.equal(isFormTag('待确认'), false);
  assert.equal(parseFormTag('形态:通用'), 'general');
  assert.equal(parseFormTag('形态:任务'), 'task');
  assert.equal(parseFormTag('形态:想法'), 'idea');
  assert.equal(parseFormTag('形态：问题'), 'question');
  assert.equal(parseFormTag('#形态:列表'), 'points');
  assert.equal(parseFormTag('形态：要点'), 'points');
  assert.equal(parseFormTag('#形态：横排'), 'horizontal');
  assert.equal(parseFormTag('#形态：对照'), 'compare');
  assert.equal(parseFormTag('形态:未知'), null);
});

test('显式标记优先级最高：6 种形态均可显式指定', () => {
  const general = resolveCard(node({ detail: '简介', tags: ['形态:通用'] }));
  assert.equal(general.form, 'general');
  assert.equal(general.formChoice, 'general');

  const task = resolveCard(node({ detail: '简介', details: ['a', 'b'], tags: ['形态:任务'] }));
  assert.equal(task.form, 'task');
  assert.equal(task.formChoice, 'task');

  const idea = resolveCard(node({ detail: '隐藏的简介', details: ['a', 'b'], tags: ['形态:想法'] }));
  assert.equal(idea.form, 'general');
  assert.equal(idea.hideDetail, false);
  assert.equal(idea.detail, '隐藏的简介');
  assert.equal(idea.points.length, 2);
  assert.equal(idea.formChoice, 'general');
  assert.equal(idea.showDetail, true);
  assert.equal(idea.compact, false);

  const question = resolveCard(node({ title: '不是问句', detail: '', details: ['追问一'], tags: ['形态：问题'] }));
  assert.equal(question.form, 'question');
  assert.equal(question.formChoice, 'question');

  const points = resolveCard(node({ detail: '保留简介', details: ['a'], tags: ['形态:列表'] }));
  assert.equal(points.form, 'points');
  assert.equal(points.layout, 'vertical');
  assert.equal(points.showDetail, true);
  assert.equal(points.formChoice, 'points');

  const legacyPoints = resolveCard(node({ detail: '', details: ['a', 'b'], tags: ['形态:要点'] }));
  assert.equal(legacyPoints.form, 'points');
  assert.equal(legacyPoints.layout, 'vertical');
  assert.equal(legacyPoints.marker, 'points');

  const horizontal = resolveCard(node({ details: ['短句一', '短句二', '短句三'], tags: ['形态：横排'] }));
  assert.equal(horizontal.form, 'points');
  assert.equal(horizontal.marker, 'horizontal');
  assert.equal(horizontal.layout, 'horizontal');
  assert.equal(horizontal.formChoice, 'points');

  const compare = resolveCard(node({ detail: '甲 vs 乙', details: ['左: a', '右: b'], tags: ['形态:对照'] }));
  assert.equal(compare.form, 'compare');
  assert.equal(compare.formChoice, 'compare');
  assert.equal(compare.width, NODE_WIDTH_WIDE);
  assert.deepEqual(compare.visibleTags, []);
});

test('多个形态标记只认第一个可识别标记，未知标记也不算普通标签', () => {
  const tags = ['待确认', '形态：想法', '形态:任务', '#证据', '形态:未知'];
  const read = readFormMarker(tags);
  assert.equal(read.present, true);
  assert.equal(read.marker, 'idea');
  assert.deepEqual(visibleTags(tags), ['待确认', '#证据']);
  assert.deepEqual(stripFormMarkers(tags), ['待确认', '#证据']);
});

// ---------------------------------------------------------------------------
section('形态标记读写：唯一、去重、不吞普通标签');
test('写回列表用 #形态:列表；横排写 #形态:横排；其余 6 形态写对应标记', () => {
  assert.deepEqual(setFormMarker(['a'], 'general'), ['a', '形态:通用']);
  assert.deepEqual(setFormMarker(['a'], 'task'), ['a', '形态:任务']);
  assert.deepEqual(setFormMarker(['a'], 'idea'), ['a', '形态:想法']);
  assert.deepEqual(setFormMarker(['a'], 'question'), ['a', '形态:问题']);
  assert.deepEqual(setFormMarker(['a'], 'points'), ['a', '形态:列表']);
  assert.deepEqual(setFormMarker(['a'], 'horizontal'), ['a', '形态:横排']);
  assert.deepEqual(setFormMarker(['a'], 'compare'), ['a', '形态:对照']);
});

test('写回只有一个标记，普通标签顺序不变；替换保持原位置', () => {
  const tags = ['起点', '形态：想法', '待确认', '#证据'];
  const written = setFormMarker(tags, 'points');
  assert.deepEqual(written, ['起点', '形态:列表', '待确认', '#证据']);
  assert.equal(written.filter(isFormTag).length, 1);
});

test('旧 #形态:要点 原位升级为 #形态:列表；重复标记与全角冒号收敛', () => {
  const legacy = ['起点', '形态:要点', '待确认'];
  assert.deepEqual(setFormMarker(legacy, 'points'), ['起点', '形态:列表', '待确认']);
  const tags = ['a', '形态：任务', 'b', '形态:想法', 'c'];
  assert.deepEqual(setFormMarker(tags, 'horizontal'), ['a', '形态:横排', 'b', 'c']);
  assert.equal(setFormMarker(tags, 'horizontal').filter(isFormTag).length, 1);
});

test('原无标记时追加在末尾；选自动移除全部形态标记；未知 marker 不改动', () => {
  const tags = ['待确认', '证据'];
  assert.deepEqual(setFormMarker(tags, 'idea'), ['待确认', '证据', '形态:想法']);
  assert.deepEqual(setFormMarker(['待确认', '形态：横排', '证据', '形态:任务'], 'auto'), ['待确认', '证据']);
  assert.deepEqual(setFormMarker(tags, null), ['待确认', '证据']);
  assert.deepEqual(setFormMarker(tags, '不存在'), ['待确认', '证据']);
});

test('普通标签 #待确认 #证据 照常显示且顺序保留', () => {
  const info = resolveCard(node({ tags: ['待确认', '形态:列表', '证据', '起点'] }));
  assert.deepEqual(info.visibleTags, ['待确认', '证据', '起点']);
});

// ---------------------------------------------------------------------------
section('任务完成态隐藏标记 #状态:完成');
test('状态标记识别：半角 / 全角冒号 / 未知值 / 非状态标签', () => {
  assert.equal(isStatusTag('状态:完成'), true);
  assert.equal(isStatusTag('#状态：完成'), true);
  assert.equal(isStatusTag('状态:未完成'), true);
  assert.equal(isStatusTag('状态'), false);
  assert.equal(isStatusTag('状态完成'), false);
  assert.equal(isStatusTag('形态:任务'), false);
  assert.equal(parseStatusTag('状态:完成'), '完成');
  assert.equal(parseStatusTag('#状态：完成'), '完成');
  assert.equal(parseStatusTag('状态:未完成'), '未完成');
  assert.equal(parseStatusTag('待确认'), null);
});

test('readTaskDone / readStatusMarker：存在 #状态:完成 即完成', () => {
  assert.equal(readTaskDone(['状态:完成']), true);
  assert.equal(readTaskDone(['起点', '状态：完成', '待确认']), true);
  assert.equal(readTaskDone(['状态:未完成']), false);
  assert.equal(readTaskDone(['形态:任务']), false);
  assert.equal(readTaskDone(['状态:未知']), false);
  const marker = readStatusMarker(['起点', '形态:任务', '状态：完成']);
  assert.equal(marker.present, true);
  assert.equal(marker.done, true);
  assert.equal(marker.value, '完成');
  assert.equal(marker.index, 2);
});

test('setTaskDone 往返：写入唯一标记、移除即未完成、位置保持', () => {
  assert.deepEqual(setTaskDone(['起点', '待确认'], true), ['起点', '待确认', '状态:完成']);
  assert.deepEqual(setTaskDone(['起点', '状态：完成', '待确认'], true), ['起点', '状态:完成', '待确认']);
  assert.deepEqual(setTaskDone(['a', '状态:未完成', 'b', '状态:完成'], true), ['a', '状态:完成', 'b']);
  assert.deepEqual(setTaskDone(['起点', '状态:完成', '待确认'], false), ['起点', '待确认']);
  assert.deepEqual(setTaskDone(['a', '状态：未完成', 'b'], false), ['a', 'b']);
  assert.deepEqual(setTaskDone([], true), ['状态:完成']);
  assert.deepEqual(setTaskDone([], false), []);
  // 往返
  const tags = ['起点', '形态:任务', '颜色:松绿', '待确认'];
  const doneTags = setTaskDone(tags, true);
  assert.equal(readTaskDone(doneTags), true);
  const undoneTags = setTaskDone(doneTags, false);
  assert.equal(readTaskDone(undoneTags), false);
  assert.deepEqual(undoneTags, tags);
});

test('状态标记从 visibleTags 隐藏，与形态/颜色标记共存互不干扰', () => {
  const tags = ['起点', '形态:任务', '颜色:松绿', '状态:完成', '待确认'];
  assert.deepEqual(visibleTags(tags), ['起点', '待确认']);
  assert.deepEqual(stripFormMarkers(tags), ['起点', '待确认']);
  const colored = setCardColor(setTaskDone(tags, false), 'mist');
  assert.deepEqual(colored, ['起点', '形态:任务', '颜色:雾蓝', '待确认']);
  assert.equal(readTaskDone(colored), false);
  const doneAgain = setTaskDone(setFormMarker(colored, 'idea'), true);
  assert.deepEqual(doneAgain, ['起点', '形态:想法', '颜色:雾蓝', '待确认', '状态:完成']);
  assert.equal(parseFormTag(doneAgain[1]), 'idea');
  assert.equal(parseColorTag(doneAgain[2]), 'mist');
  assert.deepEqual(visibleTags(doneAgain), ['起点', '待确认']);
});

test('resolveCard 暴露 taskDone / hasStatusMarker；状态不影响形态与尺寸估算', () => {
  const plain = node({ title: '任务卡', detail: '简介', tags: ['形态:任务'] });
  const done = { ...plain, tags: ['形态:任务', '状态:完成'] };
  const info = resolveCard(done);
  assert.equal(info.form, 'task');
  assert.equal(info.taskDone, true);
  assert.equal(info.hasStatusMarker, true);
  assert.equal(info.visibleTags.length, 0);
  assert.equal(resolveCard(plain).taskDone, false);
  assert.equal(resolveCard(plain).hasStatusMarker, false);
  const unknownStatus = resolveCard(node({ title: '任务', tags: ['形态:任务', '状态:进行中'] }));
  assert.equal(unknownStatus.hasStatusMarker, true);
  assert.equal(unknownStatus.taskDone, false);
  assert.deepEqual(unknownStatus.visibleTags, []);
  assert.equal(estimateNodeSize(plain).height, estimateNodeSize(done).height);
});

// ---------------------------------------------------------------------------
section('对照卡双栏：解析 / 写回 / 互换 / 增删改 / 栏头识别');
test('显式 左:/右: 前缀（半角全角、A:/B:）分栏并去前缀', () => {
  const cols = parseCompareColumns(
    node({ details: ['左: 甲', '右：乙', '左：丙', 'B: 丁', 'A: 戊'] }),
  );
  assert.deepEqual(cols.left, ['甲', '丙', '戊']);
  assert.deepEqual(cols.right, ['乙', '丁']);
  assert.equal(cols.hasPrefixes, true);
  assert.equal(cols.legacySplit, false);
  assert.equal(cols.hasExplicitTitles, false);
  assert.equal(cols.leftTitle, '左栏');
  assert.equal(cols.rightTitle, '右栏');
  assert.equal(cols.intro, '');
});

test('无前缀对半拆分：偶数均分、奇数前半多一条', () => {
  const four = parseCompareColumns(node({ details: ['a', 'b', 'c', 'd'] }));
  assert.deepEqual(four.left, ['a', 'b']);
  assert.deepEqual(four.right, ['c', 'd']);
  assert.equal(four.legacySplit, true);
  assert.equal(four.hasPrefixes, false);

  const three = parseCompareColumns(node({ details: ['a', 'b', 'c'] }));
  assert.deepEqual(three.left, ['a', 'b']);
  assert.deepEqual(three.right, ['c']);

  const one = parseCompareColumns(node({ details: ['a'] }));
  assert.deepEqual(one.left, ['a']);
  assert.deepEqual(one.right, []);
});

test('混写时显式前缀优先，无前缀默认入左栏；空行与前缀空内容忽略', () => {
  const cols = parseCompareColumns(node({ details: ['左: 甲', '无前缀', '  ', '右: 乙', '左：', 'A: 丙'] }));
  assert.deepEqual(cols.left, ['甲', '无前缀', '丙']);
  assert.deepEqual(cols.right, ['乙']);
});

test('detail 短双栏头识别：vs / 两侧空白的斜杠 / 全角竖线 / 半角竖线', () => {
  const vs = parseCompareHeader('方案甲 vs 方案乙');
  assert.equal(vs.explicit, true);
  assert.equal(vs.leftTitle, '方案甲');
  assert.equal(vs.rightTitle, '方案乙');
  assert.equal(vs.separator, ' vs ');

  const slash = parseCompareHeader('正 / 反');
  assert.equal(slash.explicit, true);
  assert.equal(slash.leftTitle, '正');
  assert.equal(slash.rightTitle, '反');
  assert.equal(slash.separator, ' / ');

  const pipe = parseCompareHeader('此前｜此后');
  assert.equal(pipe.explicit, true);
  assert.equal(pipe.leftTitle, '此前');
  assert.equal(pipe.rightTitle, '此后');
  assert.equal(pipe.separator, '｜');

  // 全角问号/斜杠无空格不误判；普通简介
  assert.equal(parseCompareHeader('读/写性能对比').explicit, false);
  assert.equal(parseCompareHeader('这是一个普通的一句话简介').explicit, false);
  assert.equal(parseCompareHeader('').explicit, false);
});

test('栏头识别限制：任一段超过 12 字或超过 2 段时回落普通简介', () => {
  const long = `${'长'.repeat(13)} vs 短`;
  const parsed = parseCompareHeader(long);
  assert.equal(parsed.explicit, false);
  assert.equal(parsed.intro, long);
  assert.equal(parseCompareHeader('A vs B vs C').explicit, false);
  assert.equal(parseCompareHeader('A / B / C').explicit, false);
  const maxOk = parseCompareHeader(`${'长'.repeat(12)}｜${'短'.repeat(12)}`);
  assert.equal(maxOk.explicit, true);
});

test('parseCompareColumns 结合 detail 栏头与简介：识别栏头时 intro 为空，否则保留简介', () => {
  const headerNode = node({ detail: '甲 vs 乙', details: ['左: 第一条', '右: 第二条'] });
  const cols = parseCompareColumns(headerNode);
  assert.equal(cols.hasExplicitTitles, true);
  assert.equal(cols.leftTitle, '甲');
  assert.equal(cols.rightTitle, '乙');
  assert.equal(cols.intro, '');
  assert.equal(cols.rawDetail, '甲 vs 乙');

  const introNode = node({ detail: '一句普通对比简介', details: ['左: 第一条', '右: 第二条'] });
  const introCols = parseCompareColumns(introNode);
  assert.equal(introCols.hasExplicitTitles, false);
  assert.equal(introCols.intro, '一句普通对比简介');
  assert.equal(introCols.leftTitle, '左栏');
  assert.equal(introCols.rightTitle, '右栏');
});

test('formatCompareDetails 写回：先左后右、统一 左:/右:，显式栏头保持原分隔符', () => {
  const source = node({ detail: '甲 / 乙', details: ['右: 第二条', '左: 第一条'] });
  const cols = parseCompareColumns(source);
  const formatted = formatCompareDetails(cols);
  assert.equal(formatted.detail, '甲 / 乙');
  assert.deepEqual(formatted.details, ['左: 第一条', '右: 第二条']);

  const withIntro = node({ detail: '普通简介', details: ['a', 'b', 'c'] });
  const out = formatCompareDetails(withIntro);
  assert.equal(out.detail, '普通简介');
  assert.deepEqual(out.details, ['左: a', '左: b', '右: c']);
  // 写回后再解析，双栏内容与栏头完全一致
  const again = parseCompareColumns(out);
  assert.deepEqual(again.left, ['a', 'b']);
  assert.deepEqual(again.right, ['c']);
  assert.equal(again.intro, '普通简介');
});

test('往返无损：规范输入 parse → format 字节一致，且再次解析稳定', () => {
  const canonical = node({
    detail: '正 vs 反',
    details: ['左: 第一条', '左: 第二条', '右: 第三条'],
    tags: ['形态:对照', '待确认'],
  });
  const cols = parseCompareColumns(canonical);
  const formatted = formatCompareDetails(cols);
  assert.equal(formatted.detail, canonical.detail);
  assert.deepEqual(formatted.details, canonical.details);
  assert.deepEqual(formatCompareDetails(parseCompareColumns(formatted)), formatted);

  // 旧式无前缀拆分写回后内容不丢
  const legacy = node({ detail: '一句简介', details: ['甲', '乙', '丙', '丁'] });
  const legacyOut = formatCompareDetails(legacy);
  const legacyCols = parseCompareColumns(legacyOut);
  assert.deepEqual(legacyCols.left, ['甲', '乙']);
  assert.deepEqual(legacyCols.right, ['丙', '丁']);
  assert.equal(legacyCols.intro, '一句简介');
  assert.deepEqual(parseCompareColumns(node({ details: legacy.details })).left, ['甲', '乙']);
});

test('swapCompareColumns 互换左右栏与栏头；简介不变', () => {
  const withHeader = node({ detail: '甲 vs 乙', details: ['左: l1', '左: l2', '右: r1'] });
  const swapped = swapCompareColumns(withHeader);
  assert.equal(swapped.detail, '乙 vs 甲');
  assert.deepEqual(swapped.details, ['左: r1', '右: l1', '右: l2']);

  const withSlash = node({ detail: '左名 / 右名', details: ['左: a', '右: b'] });
  const swappedSlash = swapCompareColumns(withSlash);
  assert.equal(swappedSlash.detail, '右名 / 左名');
  assert.deepEqual(swappedSlash.details, ['左: b', '右: a']);

  const withIntro = node({ detail: '普通简介', details: ['左: a', '右: b', '右: c'] });
  const swappedIntro = swapCompareColumns(withIntro);
  assert.equal(swappedIntro.detail, '普通简介');
  assert.deepEqual(swappedIntro.details, ['左: b', '左: c', '右: a']);
});

test('addCompareItem 支持追加、指定位置插入与左右栏；空文本不改动', () => {
  const base = node({ detail: '甲 vs 乙', details: ['左: a', '右: b'] });
  assert.deepEqual(addCompareItem(base, 'left', 'c'), {
    detail: '甲 vs 乙',
    details: ['左: a', '左: c', '右: b'],
  });
  assert.deepEqual(addCompareItem(base, 'right', 'd', 0), {
    detail: '甲 vs 乙',
    details: ['左: a', '右: d', '右: b'],
  });
  assert.deepEqual(addCompareItem(base, '左', 'e'), {
    detail: '甲 vs 乙',
    details: ['左: a', '左: e', '右: b'],
  });
  assert.deepEqual(addCompareItem(base, 'left', '   '), {
    detail: '甲 vs 乙',
    details: ['左: a', '右: b'],
  });
  assert.deepEqual(addCompareItem(base, 'right', '第一行\n第二行'), {
    detail: '甲 vs 乙',
    details: ['左: a', '右: b', '右: 第一行\n第二行'],
  });
});

test('updateCompareItem 原地修改；空文本删除该条；越界不改动', () => {
  const base = node({ detail: '普通简介', details: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(updateCompareItem(base, 'left', 1, 'b2'), {
    detail: '普通简介',
    details: ['左: a', '左: b2', '右: c', '右: d'],
  });
  assert.deepEqual(updateCompareItem(base, 'right', 0, 'c2'), {
    detail: '普通简介',
    details: ['左: a', '左: b', '右: c2', '右: d'],
  });
  assert.deepEqual(updateCompareItem(base, 'left', 0, '  '), {
    detail: '普通简介',
    details: ['左: b', '右: c', '右: d'],
  });
  assert.deepEqual(updateCompareItem(base, 'left', 9, 'x'), {
    detail: '普通简介',
    details: ['左: a', '左: b', '右: c', '右: d'],
  });
});

test('removeCompareItem 删除指定栏条目；越界原样规范化', () => {
  const base = node({ detail: '甲｜乙', details: ['左: a', '左: b', '右: c'] });
  assert.deepEqual(removeCompareItem(base, 'left', 0), {
    detail: '甲｜乙',
    details: ['左: b', '右: c'],
  });
  assert.deepEqual(removeCompareItem(base, 'right', 0), {
    detail: '甲｜乙',
    details: ['左: a', '左: b'],
  });
  assert.deepEqual(removeCompareItem(base, 'right', 5), {
    detail: '甲｜乙',
    details: ['左: a', '左: b', '右: c'],
  });
});

test('setCompareTitles 写回显式栏头（≤12 字）；恢复默认栏头则回落简介', () => {
  const base = node({ detail: '普通简介', details: ['左: a', '右: b'] });
  const titled = setCompareTitles(base, '支持方', '反对方');
  assert.deepEqual(titled, { detail: '支持方 vs 反对方', details: ['左: a', '右: b'] });
  const cols = parseCompareColumns(titled);
  assert.equal(cols.hasExplicitTitles, true);
  assert.equal(cols.leftTitle, '支持方');
  assert.equal(cols.rightTitle, '反对方');

  const longTitle = setCompareTitles(base, '名'.repeat(20), '短');
  assert.equal(parseCompareColumns(longTitle).leftTitle, '名'.repeat(12));

  const defaulted = setCompareTitles(
    node({ detail: '甲 vs 乙', details: ['左: a', '右: b'] }),
    '左栏',
    '右栏',
  );
  assert.deepEqual(defaulted, { detail: '', details: ['左: a', '右: b'] });

  const keepIntro = setCompareTitles(
    node({ detail: '保留的简介', details: ['左: a'] }),
    '',
    '  ',
  );
  assert.deepEqual(keepIntro, { detail: '保留的简介', details: ['左: a'] });
});

test('resolveCard 对照卡：372px、compare 字段、隐藏标记、简介/栏头区分', () => {
  const headerCard = resolveCard(
    node({
      title: '双方案',
      detail: '方案甲 vs 方案乙',
      details: ['左: 成本低', '右: 扩展强'],
      tags: ['形态:对照', '待确认', '状态:完成', '颜色:松绿'],
    }),
  );
  assert.equal(headerCard.form, 'compare');
  assert.equal(headerCard.width, 372);
  assert.equal(headerCard.layout, null);
  assert.equal(headerCard.formChoice, 'compare');
  assert.equal(headerCard.showDetail, false);
  assert.equal(headerCard.compare.leftTitle, '方案甲');
  assert.equal(headerCard.compare.rightTitle, '方案乙');
  assert.deepEqual(headerCard.compare.left, ['成本低']);
  assert.deepEqual(headerCard.compare.right, ['扩展强']);
  assert.deepEqual(headerCard.visibleTags, ['待确认']);
  assert.equal(headerCard.taskDone, true);
  assert.equal(headerCard.color, 'pine');

  const introCard = resolveCard(
    node({ title: '双方案', detail: '一句话简介', details: ['左: a', '右: b'], tags: ['形态:对照'] }),
  );
  assert.equal(introCard.form, 'compare');
  assert.equal(introCard.showDetail, true);
  assert.equal(introCard.compare.intro, '一句话简介');
  assert.equal(introCard.compare.leftTitle, '左栏');
});

// ---------------------------------------------------------------------------
section('6 种形态尺寸估算');
test('宽度：标准 232（通用/任务/判断/问题），加宽 372（列表/对照）', () => {
  const cases = [
    [node({ detail: '简介' }), 'general', 232],
    [node({ detail: '简介', tags: ['形态:任务'] }), 'task', 232],
    [node({ title: '一句想法' }), 'general', 232],
    [node({ tags: ['形态:判断'] }), 'decision', 232],
    [node({ title: '这是问题吗？' }), 'question', 232],
    [node({ details: ['一', '二'] }), 'points', 372],
    [node({ details: ['左: a', '右: b'], tags: ['形态:对照'] }), 'compare', 372],
  ];
  for (const [n, form, width] of cases) {
    const s = estimateNodeSize(n);
    assert.equal(s.form, form);
    assert.equal(s.width, width);
  }
});

test('6 种形态最小高度保守（不低估）', () => {
  assert.ok(estimateNodeSize(node({ detail: '简介' })).height >= 122);
  assert.ok(estimateNodeSize(node({ detail: '简介', tags: ['形态:任务'] })).height >= 122);
  assert.ok(estimateNodeSize(node({ title: '一句想法' })).height >= 100);
  assert.ok(estimateNodeSize(node({ title: '这是问题吗？' })).height >= 110);
  assert.ok(estimateNodeSize(node({ details: ['一', '二'] })).height >= 120);
  assert.ok(estimateNodeSize(node({ details: ['左: a', '右: b'], tags: ['形态:对照'] })).height >= 150);
});

test('高度随内容增长：通用简介/细节、任务细节、想法标题与细节、问题细节', () => {
  const g1 = estimateNodeSize(node({ title: '通用', detail: '短简介' }));
  const g2 = estimateNodeSize(node({ title: '通用', detail: '这是一段明显更长的简介，需要换行并占据更多纵向空间，用来验证估算随简介行数增长。' }));
  const g3 = estimateNodeSize(node({ title: '通用', detail: '短简介', details: ['细节一', '细节二'] }));
  assert.ok(g2.height > g1.height);
  assert.ok(g3.height > g1.height);

  const t1 = estimateNodeSize(node({ title: '任务', detail: '简介', tags: ['形态:任务'] }));
  const t2 = estimateNodeSize(node({ title: '任务', detail: '简介', details: ['细节一', '细节二', '细节三'], tags: ['形态:任务'] }));
  assert.ok(t2.height > t1.height);
  assert.ok(t1.height >= 122);

  const i1 = estimateNodeSize(node({ title: '短想法' }));
  const i2 = estimateNodeSize(node({ title: '一段更长的想法句子，用来验证行数增加时高度同步增长而不是固定不变' }));
  const i3 = estimateNodeSize(node({ title: '短想法', details: ['补充一', '补充二'] }));
  assert.ok(i2.height > i1.height);
  assert.ok(i3.height > i1.height);

  const q1 = estimateNodeSize(node({ title: '为什么？' }));
  const q2 = estimateNodeSize(node({ title: '为什么？', details: ['追问一', '追问二', '追问三'] }));
  assert.ok(q2.height > q1.height);
});

test('问题卡恒定预留「补充追问」入口 34px（与列表卡 addH 同口径）', () => {
  const none = estimateNodeSize(node({ title: '为什么？' }));
  const one = estimateNodeSize(node({ title: '为什么？', details: ['追问一'] }));
  assert.ok(none.height >= 119, `无追问问题卡估算 ${none.height} 应含 34px 入口占位`);
  assert.ok(one.height >= 162, `1 条追问问题卡估算 ${one.height} 应含 34px 入口占位`);
  assert.ok(one.height - none.height >= 43);
});

test('想法卡高度按 CSS 口径 ≥72 + 标题行高 + 要点 + 标签（不再低估）', () => {
  const oneLine = estimateNodeSize(node({ title: '短想法' }));
  assert.ok(oneLine.height >= Math.ceil(72 + 17.5 * 1.46));
  assert.ok(oneLine.height >= 100);
  const twelve = '一二三四五六七八九十一二';
  assert.ok(Array.from(twelve).length >= 12);
  const twoLines = estimateNodeSize(node({ title: twelve }));
  assert.ok(twoLines.height >= Math.ceil(72 + 2 * 17.5 * 1.46));
});

test('按高度连续分栏：校样、边界、超长单条和超长列表', () => {
  const rows = [59, 59, 103, 103, 124, 103, 103];
  assert.deepEqual(detailLayout(rows, 232, 774), { starts: [0, 4], width: 454, height: 450 });
  assert.deepEqual(detailLayout(rows, 232, 774, 3).starts, [0, 3, 5]);
  assert.equal(detailLayout(rows, 232, 774, 1).width, 232);
  assert.equal(detailLayout([170, 170], 232, 464).width, 232);
  assert.equal(detailLayout([170, 170], 232, 465).width, 454);
  assert.equal(detailLayout([650, 28], 232, 770).width, 232);
  assert.equal(detailLayout([50], 232, 140, 3).width, 232);
  assert.equal(detailLayout([50, 65], 232, 200, 3).width, 454);
  assert.deepEqual(detailLayout(Array(15).fill(100), 232, 1600).starts, [0, 5, 10]);
});

test('连续分组与穷举最优值一致：最高栏优先，其次栏高差', () => {
  for (let n = 3; n <= 18; n++) {
    const a = Array.from({ length: n }, (_, i) => (i * 73 + n * 47) % 151 + 20);
    const sum = a.reduce((s, v) => s + v, 0);
    const score = (starts) => {
      const h = starts.map((i, j) => a.slice(i, starts[j + 1]).reduce((s, v) => s + v, 0));
      return Math.max(...h) * (sum + 1) - Math.min(...h);
    };
    for (const k of [2, 3]) {
      let best = Infinity;
      for (let i = 1; i < n; i++) {
        if (k === 2) best = Math.min(best, score([0, i]));
        else for (let j = i + 1; j < n; j++) best = Math.min(best, score([0, i, j]));
      }
      assert.equal(score(detailLayout(a, 232, sum + 100, k).starts), best);
    }
  }
});

test('手动栏数写回与还原，兼容普通标签、横排和对照卡', () => {
  const original = ['蓝灯', '形态:通用', '颜色:松绿', '细节分栏:示例'];
  const tags = setDetailColumns([...original, '细节分栏：单栏', '细节分栏:三栏'], 2);
  assert.deepEqual(tags, [...original, '细节分栏:双栏']);
  assert.deepEqual(visibleTags(tags), ['蓝灯', '细节分栏:示例']);
  const card = node({ details: ['A', 'B', 'C'], tags });
  const parsed = parseArchMd(serializeArchMd({ title: '校样', nodes: [card], edges: [] })).nodes[0];
  assert.equal(resolveCard(parsed).columnChoice, 2);
  assert.deepEqual(parsed.details, card.details);
  assert.equal(estimateNodeSize(parsed).width, 454);
  assert.deepEqual(setDetailColumns(parsed.tags, 0), original);
  for (const form of ['横排', '对照']) {
    const fixed = { ...card, tags: ['形态:' + form, '细节分栏:双栏'] };
    assert.equal(resolveCard(fixed).canSplit, false);
    assert.equal(estimateNodeSize(fixed).width, 372);
  }
});

test('标签区按贪婪折行估算：1 枚 28px，3 枚五字标签窄卡折两行 52px、宽卡一行 28px', () => {
  const longDetail = '这是一段足够长的简介用来把卡片撑高到超过最小高度从而能比较标签区差值的程度，再多写一些文字确保生效。';
  const base = { title: '标题', detail: longDetail };
  const noTags = estimateNodeSize(node(base));
  const oneTag = estimateNodeSize(node({ ...base, tags: ['待确认'] }));
  assert.equal(oneTag.height - noTags.height, 28);
  const threeLong = estimateNodeSize(node({ ...base, tags: ['一二三四五', '二三四五六', '三四五六七'] }));
  assert.equal(threeLong.height - noTags.height, 52);
  const threeShort = estimateNodeSize(node({ ...base, tags: ['甲', '乙', '丙'] }));
  assert.equal(threeShort.height - noTags.height, 28);
  // 四条标签显示前 3 枚 + 「+1」胶囊（30px），仍折两行 52px
  const fourLong = estimateNodeSize(node({ ...base, tags: ['一二三四五', '二三四五六', '三四五六七', '四五六七八'] }));
  assert.equal(fourLong.height - noTags.height, 52);

  // 372px 宽卡（列表/对照）同口径：3 枚五字标签一行放得下
  const wide = { detail: longDetail, details: ['要点一', '要点二'] };
  const wideNoTags = estimateNodeSize(node({ ...wide, tags: ['形态:列表'] }));
  const wideThree = estimateNodeSize(node({ ...wide, tags: ['形态:列表', '一二三四五', '二三四五六', '三四五六七'] }));
  assert.equal(wideThree.width, 372);
  assert.equal(wideThree.height - wideNoTags.height, 28);
});

test('列表卡：要点变多高度增长；横排短要点比纵列节省高度；长句/4 条按纵列', () => {
  const points2 = estimateNodeSize(node({ details: ['第一条要点', '第二条要点'] }));
  const points5 = estimateNodeSize(node({ details: ['第一条', '第二条', '第三条', '第四条', '第五条'] }));
  assert.ok(points5.height > points2.height);

  const vertical = estimateNodeSize(node({ details: ['短句一', '短句二', '短句三'] }));
  const horizontal = estimateNodeSize(node({ details: ['短句一', '短句二', '短句三'], tags: ['形态:横排'] }));
  assert.equal(vertical.layout, 'vertical');
  assert.equal(horizontal.layout, 'horizontal');
  assert.ok(horizontal.height < vertical.height);

  const four = estimateNodeSize(node({ details: ['一', '二', '三', '四'], tags: ['形态:横排'] }));
  assert.equal(four.layout, 'vertical');
  assert.ok(four.height > horizontal.height);

  const long = '这是一条明显超过十四个字的长要点用来验证回退纵列显示';
  const fallback = estimateNodeSize(node({ details: ['短句', long], tags: ['形态:横排'] }));
  assert.equal(fallback.layout, 'vertical');
});

test('对照卡：条目增多高度增长；长条目换行后高度增长', () => {
  const one = estimateNodeSize(node({ details: ['左: a'], tags: ['形态:对照'] }));
  const three = estimateNodeSize(node({ details: ['左: a', '左: b', '左: c', '右: d'], tags: ['形态:对照'] }));
  assert.ok(three.height > one.height);

  const short = estimateNodeSize(node({ details: ['左: 短', '右: 短'], tags: ['形态:对照'] }));
  const long = estimateNodeSize(
    node({
      details: [
        '左: 这是一条很长很长的对比条目，需要在左栏里换行显示，验证高度估算会跟着增加',
        '右: 另一条也很长的对比条目，同样需要在右栏里换行显示以便检查估算是否保守',
      ],
      tags: ['形态:对照'],
    }),
  );
  assert.ok(long.height > short.height);

  const withIntro = estimateNodeSize(node({ detail: '这是一句对比卡简介', details: ['左: a', '右: b'], tags: ['形态:对照'] }));
  const headerOnly = estimateNodeSize(node({ detail: '甲 vs 乙', details: ['左: a', '右: b'], tags: ['形态:对照'] }));
  assert.ok(withIntro.height > headerOnly.height);
});

test('nodeSizesMap 为 6 种形态节点都给出宽高', () => {
  const map = nodeSizesMap([
    node({ id: 'g', detail: '简介' }),
    node({ id: 't', detail: '简介', tags: ['形态:任务'] }),
    node({ id: 'i', title: '一句想法' }),
    node({ id: 'q', title: '问题？' }),
    node({ id: 'p', details: ['一', '二'], tags: ['形态:列表'] }),
    node({ id: 'c', details: ['左: a', '右: b'], tags: ['形态:对照'] }),
  ]);
  assert.equal(map.g.width, 232);
  assert.equal(map.t.width, 232);
  assert.equal(map.i.width, 232);
  assert.equal(map.q.width, 232);
  assert.equal(map.p.width, 372);
  assert.equal(map.c.width, 372);
  for (const id of ['g', 't', 'i', 'q', 'p', 'c']) assert.ok(map[id].height > 0);
  assert.equal(Object.keys(nodeSizesMap(null)).length, 0);
});

// ---------------------------------------------------------------------------
section('卡片颜色隐藏标记：识别 / 写回 / 隐藏 / 与形态/状态共存');
test('六种低饱和颜色齐全且色名唯一', () => {
  assert.equal(CARD_COLOR_OPTIONS.length, 6);
  const keys = CARD_COLOR_OPTIONS.map((c) => c.key);
  const labels = CARD_COLOR_OPTIONS.map((c) => c.label);
  assert.equal(new Set(keys).size, 6);
  assert.equal(new Set(labels).size, 6);
  for (const label of ['松绿', '雾蓝', '杏黄', '藕紫', '陶红', '青灰']) {
    assert.ok(labels.includes(label));
  }
  assert.equal(cardColorLabel('pine'), '松绿');
  assert.equal(cardColorLabel('unknown'), '');
});

test('颜色标记识别：半角 / 全角冒号 / 未知色名', () => {
  assert.equal(isColorTag('颜色:松绿'), true);
  assert.equal(isColorTag('#颜色：雾蓝'), true);
  assert.equal(isColorTag('颜色:粉红'), true);
  assert.equal(isColorTag('颜色'), false);
  assert.equal(isColorTag('颜色松绿'), false);
  assert.equal(isColorTag('已确认'), false);
  assert.equal(isColorTag('形态:任务'), false);
  assert.equal(parseColorTag('颜色:松绿'), 'pine');
  assert.equal(parseColorTag('#颜色：雾蓝'), 'mist');
  assert.equal(parseColorTag('颜色：杏黄'), 'apricot');
  assert.equal(parseColorTag('颜色:藕紫'), 'plum');
  assert.equal(parseColorTag('颜色:陶红'), 'clay');
  assert.equal(parseColorTag('颜色：青灰'), 'slate');
  assert.equal(parseColorTag('颜色:粉红'), null);
});

test('颜色标记从普通标签隐藏，且与形态/状态标记互不算普通标签', () => {
  const tags = ['待确认', '颜色:松绿', '形态：想法', '#证据', '颜色：雾蓝', '状态:完成'];
  assert.deepEqual(visibleTags(tags), ['待确认', '#证据']);
  assert.deepEqual(stripFormMarkers(tags), ['待确认', '#证据']);
  const read = readCardColor(tags);
  assert.equal(read.present, true);
  assert.equal(read.key, 'pine');
  assert.equal(read.label, '松绿');
  const info = resolveCard(node({ tags, title: '一句想法' }));
  assert.deepEqual(info.visibleTags, ['待确认', '#证据']);
  assert.equal(info.color, 'pine');
  assert.equal(info.colorLabel, '松绿');
  assert.equal(info.hasColorMarker, true);
  assert.equal(info.form, 'general');
  assert.equal(info.taskDone, true);
});

test('未知颜色标记也隐藏，解析为默认色', () => {
  const info = resolveCard(node({ tags: ['颜色:粉红', '起点'] }));
  assert.equal(info.color, null);
  assert.equal(info.colorLabel, '');
  assert.equal(info.hasColorMarker, true);
  assert.deepEqual(info.visibleTags, ['起点']);
});

test('写回唯一颜色标记：替换保持位置、去重收敛半角、默认移除、无标记追加末尾', () => {
  const base = ['起点', '形态：想法', '待确认'];
  const pine = setCardColor(base, 'pine');
  assert.deepEqual(pine, ['起点', '形态：想法', '待确认', '颜色:松绿']);
  assert.equal(pine.filter(isColorTag).length, 1);
  const mist = setCardColor(pine, 'mist');
  assert.deepEqual(mist, ['起点', '形态：想法', '待确认', '颜色:雾蓝']);
  // 形态标记与颜色标记各自独立改写
  const points = setFormMarker(mist, 'points');
  assert.deepEqual(points, ['起点', '形态:列表', '待确认', '颜色:雾蓝']);
  assert.deepEqual(setCardColor(points, 'apricot'), ['起点', '形态:列表', '待确认', '颜色:杏黄']);
  const messy = ['颜色：松绿', 'a', '形态:想法', '颜色:雾蓝', 'b', '颜色:未知'];
  assert.deepEqual(setCardColor(messy, 'clay'), ['颜色:陶红', 'a', '形态:想法', 'b']);
  assert.deepEqual(setCardColor(points, null), ['起点', '形态:列表', '待确认']);
  assert.deepEqual(setCardColor(points, 'auto'), ['起点', '形态:列表', '待确认']);
  assert.deepEqual(setCardColor(['待确认'], 'unknown'), ['待确认']);
});

test('颜色写入不改变形态、标签与尺寸估算，六种形态都带颜色', () => {
  const task = node({ title: '任务', detail: '简介', details: ['a'], tags: ['待确认', '形态:任务'] });
  const taskColored = { ...task, tags: setCardColor(task.tags, 'pine') };
  assert.equal(resolveCard(taskColored).form, 'task');
  assert.equal(resolveCard(taskColored).color, 'pine');
  assert.equal(estimateNodeSize(task).height, estimateNodeSize(taskColored).height);

  const idea = resolveCard(node({ title: '一句想法', tags: ['形态:想法', '颜色：藕紫'] }));
  assert.equal(idea.form, 'general');
  assert.equal(idea.color, 'plum');
  assert.equal(idea.colorLabel, '藕紫');

  const points = resolveCard(node({ details: ['短句一', '短句二'], tags: ['形态:横排', '颜色:陶红', '起点'] }));
  assert.equal(points.form, 'points');
  assert.equal(points.layout, 'horizontal');
  assert.equal(points.color, 'clay');
  assert.deepEqual(points.visibleTags, ['起点']);
});

// ---------------------------------------------------------------------------
section('卡面编辑与状态往返');
test('旧想法卡录入简介后保留标记与内容，清空后恢复紧凑排版', () => {
  const old = parseArchMd('# 示例\n## 节点\n- [x] 示例 #形态:想法 #颜色:松绿');
  old.nodes[0].detail = '第一行\n第二行';
  const saved = parseArchMd(serializeArchMd(old)).nodes[0];
  assert.deepEqual(saved.tags, ['形态:想法', '颜色:松绿']);
  assert.equal(resolveCard(saved).detail, '第一行\n第二行');
  assert.equal(resolveCard(saved).showDetail, true);
  assert.equal(resolveCard({ ...saved, detail: '' }).compact, true);
});
test('任务进度只统计勾选项，整卡与逐条切换不改说明', () => {
  const start = node({ tags: ['形态:任务', '说明'] });
  const mixed = withTaskDetails(start, ['[x] 一', '补充说明', '[ ] 二']);
  assert.deepEqual(resolveCard(mixed).progress, { done: 1, total: 2 });
  assert.equal(resolveCard(mixed).taskDone, false);
  const all = checkTask(mixed, true);
  assert.deepEqual(all.details, ['[x] 一', '补充说明', '[x] 二']);
  assert.deepEqual(all.tags, ['形态:任务', '说明', '状态:完成']);
  assert.deepEqual(checkTask(all, false).details, ['[ ] 一', '补充说明', '[ ] 二']);
  assert.deepEqual(withTaskDetails(all, mixed.details), mixed);
  assert.deepEqual(withTaskDetails(mixed, all.details), all);
  assert.equal(subtask('[参考] 说明'), null);
  assert.equal(subtask('说明 [x] 二'), null);
  assert.deepEqual(subtask('[X] 一\n二'), { text: '一\n二', done: true });
});
test('问题状态独立，切换、清除不丢失任务状态或标签', () => {
  const base = ['形态:问题', '状态:完成', '复核'];
  const solved = setSolved(base, true);
  assert.equal(resolveCard(node({ tags: solved })).solved, true);
  assert.deepEqual(visibleTags(solved), ['复核']);
  assert.deepEqual(setSolved(solved, false), base);
  assert.deepEqual(setTaskDone(solved, false), ['形态:问题', '复核', '状态:已解']);
});
test('判断卡三出口与任务、问题条目序列化回读', () => {
  const doc = parseArchMd('# 试验\n## 节点\n- [d] 分流 #形态：判断\n- [t] 执行 #形态:任务\n  - [ ] 待核\n  - [x] 已核\n- [q] 复核 #形态:问题 #状态:已解\n  - 结论: 通过\n- [z] 结束\n## 连线\nd -> t : 是\nd -> q : 存疑\nd -> z : 否');
  const saved = parseArchMd(serializeArchMd(doc));
  assert.equal(resolveCard(saved.nodes[0]).form, 'decision');
  assert.deepEqual(setFormMarker(['复核'], 'decision'), ['复核', '形态:判断']);
  assert.deepEqual(saved.edges.map(e => [e.target, e.label]), [['t', '是'], ['q', '存疑'], ['z', '否']]);
  assert.deepEqual(saved.nodes[1].details, ['[ ] 待核', '[x] 已核']);
  assert.deepEqual(saved.nodes[2].details, ['结论: 通过']);
  assert.equal(resolveCard(saved.nodes[2]).solved, true);
});

section('列表卡横排条件与回退');
test('2–3 条短要点可横排；4 条回退纵列', () => {
  assert.equal(canUseHorizontal(['短一', '短二']), true);
  assert.equal(canUseHorizontal(['短一', '短二', '短三']), true);
  assert.equal(canUseHorizontal(['一', '二', '三', '四']), false);
  const four = resolveCard(node({ details: ['一', '二', '三', '四'], tags: ['形态:横排'] }));
  assert.equal(four.layout, 'vertical');
  assert.equal(four.horizontalFallback, true);
  assert.equal(four.requestedLayout, 'horizontal');
});

test('长句（超过阈值）回退纵列；自动列表卡始终纵列；旧 #形态:要点 固定纵列', () => {
  const long = '这是一条明显超过十四个字的长要点用来验证回退纵列显示';
  assert.ok(Array.from(long).length > HORIZONTAL_MAX_CHARS);
  const fallback = resolveCard(node({ details: ['短句', long], tags: ['形态:横排'] }));
  assert.equal(fallback.layout, 'vertical');
  assert.equal(fallback.horizontalFallback, true);
  const auto = resolveCard(node({ details: ['短句一', '短句二'] }));
  assert.equal(auto.layout, 'vertical');
  assert.equal(auto.horizontalFallback, false);
  const legacy = resolveCard(node({ details: ['短句一', '短句二'], tags: ['形态:要点'] }));
  assert.equal(legacy.form, 'points');
  assert.equal(legacy.layout, 'vertical');
});

test('显式横排只有 1 条或 0 条时回退纵列', () => {
  const one = resolveCard(node({ details: ['仅一条'], tags: ['形态:横排'] }));
  assert.equal(one.form, 'points');
  assert.equal(one.layout, 'vertical');
  assert.equal(one.horizontalFallback, true);
  const zero = resolveCard(node({ details: [], tags: ['形态:横排'] }));
  assert.equal(zero.layout, 'vertical');
});

// ---------------------------------------------------------------------------
section('.arch.md 往返：6 形态 / 状态 / 颜色 / 对照卡标记无损');
test('序列化 → 解析 → 序列化保真，形态、状态与普通标签都在 tags 中', () => {
  const md = `# 形态往返测试
> 验证标签与形态标记不丢

## 节点
- [n1] 想法句子 #形态:想法 #待确认
- [n2] 并列要点 #形态:列表 #证据
  - 第一点
  - 第二点
- [n3] 横排要点 #形态：横排 #起点
  - 甲
  - 乙
- [n4] 普通任务 | 保留简介 #已确认
  - 细节
- [n5] 已完成任务 | 简介 #形态:任务 #状态:完成
- [n6] 待解疑问？ #形态:问题
- [n7] 通用卡 | 只是普通概念 #形态:通用
- [n8] 双方案对比 #形态:对照
  - 左：成本低
  - 右：扩展强
- [n9] 旧版要点 #形态:要点 #颜色：松绿
  - 旧一
  - 旧二

## 连线
n1 -> n2
`;
  const parsed = parseArchMd(md);
  assert.deepEqual(parsed.nodes[0].tags, ['形态:想法', '待确认']);
  assert.deepEqual(parsed.nodes[1].tags, ['形态:列表', '证据']);
  assert.deepEqual(parsed.nodes[2].tags, ['形态：横排', '起点']);
  assert.deepEqual(parsed.nodes[4].tags, ['形态:任务', '状态:完成']);
  assert.deepEqual(parsed.nodes[7].tags, ['形态:对照']);
  assert.deepEqual(parsed.nodes[8].tags, ['形态:要点', '颜色：松绿']);

  const serialized = serializeArchMd(parsed);
  assert.ok(serialized.includes(' #形态:想法'));
  assert.ok(serialized.includes(' #形态:列表'));
  assert.ok(serialized.includes(' #形态：横排'));
  assert.ok(serialized.includes(' #形态:任务 #状态:完成'));
  assert.ok(serialized.includes(' #形态:对照'));

  const reparsed = parseArchMd(serialized);
  assert.deepEqual(reparsed, parsed);
  assert.equal(serializeArchMd(reparsed), serialized);

  // 前端解析：旧标记与新显示类型分别验证
  const resolved = reparsed.nodes.map((n) => resolveCard(n));
  assert.equal(resolved[0].form, 'general');
  assert.equal(resolved[1].form, 'points');
  assert.equal(resolved[1].layout, 'vertical');
  assert.equal(resolved[2].form, 'points');
  assert.equal(resolved[2].layout, 'horizontal');
  assert.equal(resolved[3].form, 'general');
  assert.equal(resolved[4].form, 'task');
  assert.equal(resolved[4].taskDone, true);
  assert.equal(resolved[5].form, 'question');
  assert.equal(resolved[6].form, 'general');
  assert.equal(resolved[7].form, 'compare');
  assert.deepEqual(resolved[7].compare.left, ['成本低']);
  assert.deepEqual(resolved[7].compare.right, ['扩展强']);
  assert.equal(resolved[8].form, 'points');
  assert.equal(resolved[8].layout, 'vertical');
  assert.equal(resolved[8].color, 'pine');

  // 写回半角标记后再次往返仍然无损，旧 #形态:要点 升级为 #形态:列表
  const converted = reparsed.nodes.map((n) => {
    const marker = readFormMarker(n.tags).marker;
    const tags = setCardColor(setTaskDone(setFormMarker(n.tags, marker), readTaskDone(n.tags)), readCardColor(n.tags).key);
    return { ...n, tags };
  });
  const reparsed2 = parseArchMd(serializeArchMd({ ...reparsed, nodes: converted }));
  assert.deepEqual(reparsed2.nodes[2].tags, ['形态:横排', '起点']);
  assert.deepEqual(reparsed2.nodes[4].tags, ['形态:任务', '状态:完成']);
  assert.deepEqual(reparsed2.nodes[8].tags, ['形态:列表', '颜色:松绿']);
  assert.equal(reparsed2.nodes[8].tags.includes('形态:要点'), false);
});

test('对照卡写回 details/detail 经 .arch.md 往返后仍可无损解析', () => {
  const original = {
    id: 'c1',
    title: '两种路径',
    detail: '甲 vs 乙',
    details: ['左: 路径一', '左: 路径一补充', '右: 路径二'],
    tags: ['形态:对照', '待确认'],
  };
  const md = serializeArchMd({ title: '对照往返', desc: '', nodes: [original], edges: [] });
  const parsed = parseArchMd(md);
  assert.deepEqual(parsed.nodes[0], original);
  assert.equal(serializeArchMd(parsed), md);
  const cols = parseCompareColumns(parsed.nodes[0]);
  assert.equal(cols.leftTitle, '甲');
  assert.equal(cols.rightTitle, '乙');
  assert.deepEqual(cols.left, ['路径一', '路径一补充']);
  assert.deepEqual(cols.right, ['路径二']);
  const swapped = swapCompareColumns(parsed.nodes[0]);
  const md2 = serializeArchMd({
    title: '对照往返',
    desc: '',
    nodes: [{ ...parsed.nodes[0], ...swapped }],
    edges: [],
  });
  const parsed2 = parseArchMd(md2);
  assert.equal(parsed2.nodes[0].detail, '乙 vs 甲');
  assert.deepEqual(parsed2.nodes[0].details, ['左: 路径二', '右: 路径一', '右: 路径一补充']);
  assert.deepEqual(parsed2.nodes[0].tags, ['形态:对照', '待确认']);
});

test('对照卡多行条目：编辑与 .arch.md 往返无损保留换行', () => {
  const original = {
    id: 'c2',
    title: '多行对照',
    detail: '方案 A vs 方案 B',
    details: ['左: 第一行\n第二行', '左: 甲\n\n- 子项', '右: 单行'],
    tags: ['形态:对照'],
  };
  const md = serializeArchMd({ title: '多行对照往返', desc: '', nodes: [original], edges: [] });
  assert.ok(md.includes('  - 左: 第一行\n    | 第二行'), md);
  const parsed = parseArchMd(md);
  assert.deepEqual(parsed.nodes[0], original);
  assert.equal(serializeArchMd(parsed), md);
  const cols = parseCompareColumns(parsed.nodes[0]);
  assert.deepEqual(cols.left, ['第一行\n第二行', '甲\n\n- 子项']);
  assert.deepEqual(cols.right, ['单行']);
  const updated = updateCompareItem(original, 'right', 0, '右一\n右二');
  assert.deepEqual(updated.details, ['左: 第一行\n第二行', '左: 甲\n\n- 子项', '右: 右一\n右二']);
  const reloaded = parseArchMd(serializeArchMd({ title: 'T', nodes: [{ ...original, ...updated }], edges: [] }));
  const cols2 = parseCompareColumns(reloaded.nodes[0]);
  assert.deepEqual(cols2.left, ['第一行\n第二行', '甲\n\n- 子项']);
  assert.deepEqual(cols2.right, ['右一\n右二']);
});

test('手动改形态保留简介 / 要点 / 普通标签数据（切形态不丢内容）', () => {
  const original = node({
    id: 'x',
    title: '原始标题',
    detail: '原始简介',
    details: ['要点一', '要点二'],
    tags: ['起点', '待确认'],
  });
  const asIdea = { ...original, tags: setFormMarker(original.tags, 'idea') };
  const idea = resolveCard(asIdea);
  assert.equal(idea.form, 'general');
  assert.equal(idea.detail, '原始简介');
  assert.deepEqual(idea.points, ['要点一', '要点二']);
  assert.deepEqual(idea.visibleTags, ['起点', '待确认']);

  const backToTask = { ...asIdea, tags: setFormMarker(asIdea.tags, 'task') };
  const task = resolveCard(backToTask);
  assert.equal(task.form, 'task');
  assert.equal(task.detail, '原始简介');
  assert.deepEqual(backToTask.details, ['要点一', '要点二']);
  assert.deepEqual(task.visibleTags, ['起点', '待确认']);

  const asCompare = { ...original, tags: setFormMarker(original.tags, 'compare') };
  const compare = resolveCard(asCompare);
  assert.equal(compare.form, 'compare');
  assert.equal(compare.detail, '原始简介');
  assert.deepEqual(compare.compare.left, ['要点一']);
  assert.deepEqual(compare.compare.right, ['要点二']);
  const backToGeneral = { ...asCompare, tags: setFormMarker(asCompare.tags, 'auto') };
  assert.equal(resolveCard(backToGeneral).form, 'general');
  assert.deepEqual(backToGeneral.details, ['要点一', '要点二']);
});

// ---------------------------------------------------------------------------
section('标签输入校验：拒绝空白 / # / |，与行尾 #标签 语法一致');
test('合法标签规范化：去首尾空白与行首 # 前缀', () => {
  assert.deepEqual(validateTagInput('待确认'), { ok: true, tag: '待确认', error: '' });
  assert.deepEqual(validateTagInput(' 待确认 '), { ok: true, tag: '待确认', error: '' });
  assert.deepEqual(validateTagInput('#待确认'), { ok: true, tag: '待确认', error: '' });
  assert.deepEqual(validateTagInput('##关键'), { ok: true, tag: '关键', error: '' });
  assert.deepEqual(validateTagInput('颜色:松绿'), { ok: true, tag: '颜色:松绿', error: '' });
  assert.deepEqual(validateTagInput('形态：横排'), { ok: true, tag: '形态：横排', error: '' });
  assert.deepEqual(validateTagInput('状态:完成'), { ok: true, tag: '状态:完成', error: '' });
});

test('非法标签被拒绝并返回中文提示', () => {
  for (const bad of ['待 确认', 'a b', 'a\tb', 'a\nb', '# 待确认']) {
    const res = validateTagInput(bad);
    assert.equal(res.ok, false);
    assert.match(res.error, /不能/);
  }
  for (const bad of ['a#b', '#a#b', '标签#重点']) {
    const res = validateTagInput(bad);
    assert.equal(res.ok, false);
    assert.match(res.error, /#/);
  }
  for (const bad of ['a|b', '|', '要点|证据']) {
    const res = validateTagInput(bad);
    assert.equal(res.ok, false);
    assert.match(res.error, /\|/);
  }
  assert.equal(validateTagInput('').ok, false);
  assert.equal(validateTagInput('   ').ok, false);
  assert.equal(validateTagInput('###').ok, false);
});

test('校验通过的隐藏标记在 .arch.md 中可无损往返', () => {
  const tags = ['待确认', '颜色:松绿', '形态:列表', '状态:完成', '起点'];
  for (const t of tags) {
    const res = validateTagInput(t);
    assert.equal(res.ok, true);
    assert.equal(res.tag, t);
  }
  const md = serializeArchMd({
    title: '标签往返',
    desc: '',
    nodes: [{ id: 'n1', title: '节点', detail: '', details: [], tags }],
    edges: [],
  });
  const parsed = parseArchMd(md);
  assert.deepEqual(parsed.nodes[0].tags, tags);
  assert.equal(serializeArchMd(parsed), md);
});

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) process.exit(1);
