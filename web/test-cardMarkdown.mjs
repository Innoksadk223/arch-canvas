#!/usr/bin/env node
/**
 * 卡片轻量 Markdown 解析与选区格式 toggle 纯函数自测
 * 运行：node web/test-cardMarkdown.mjs
 */
import assert from 'node:assert/strict';

import {
  parseBlocks,
  parseInline,
  hasRichMarkdown,
  toggleInlineFormat,
  toggleLineFormat,
  getSelectionFormatState,
} from './src/utils/cardMarkdown.js';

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

// ---------------------------------------------------------------------------
section('块级解析');

test('段落：空行分段，单换行保留为 lines（渲染时 <br>）', () => {
  assert.deepEqual(parseBlocks('第一行\n第二行\n\n第二段'), [
    { type: 'paragraph', lines: ['第一行', '第二行'] },
    { type: 'paragraph', lines: ['第二段'] },
  ]);
  assert.deepEqual(parseBlocks('  只有一行  '), [{ type: 'paragraph', lines: ['只有一行'] }]);
  assert.deepEqual(parseBlocks(''), []);
  assert.deepEqual(parseBlocks(undefined), []);
});

test('小标题 # / ## / ### 与分割线 --- / ***', () => {
  assert.deepEqual(parseBlocks('# 一级\n## 二级\n### 三级\n\n---\n\n***'), [
    { type: 'heading', level: 1, text: '一级' },
    { type: 'heading', level: 2, text: '二级' },
    { type: 'heading', level: 3, text: '三级' },
    { type: 'hr' },
    { type: 'hr' },
  ]);
  // 没有空格的 #1 / ###标题 不当标题
  assert.deepEqual(parseBlocks('#1 不是标题'), [{ type: 'paragraph', lines: ['#1 不是标题'] }]);
});

test('无序列表：- * + 以及剪贴板常见的 • · 圆点', () => {
  const blocks = parseBlocks('- 甲\n* 乙\n+ 丙\n• 舞台：霓虹\n· 契约：古老');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'list');
  assert.equal(blocks[0].ordered, false);
  assert.deepEqual(
    blocks[0].items.map((i) => i.text),
    ['甲', '乙', '丙', '舞台：霓虹', '契约：古老'],
  );
  assert.deepEqual(parseBlocks('•无空格圆点'), [
    { type: 'list', ordered: false, items: [{ text: '无空格圆点', task: false, checked: false }] },
  ]);
});

test('有序列表：1. 2. 编号序列与无序列表分组切换', () => {
  const blocks = parseBlocks('1. 第一步\n2. 第二步\n- 圆点\n3. 第三步');
  assert.deepEqual(blocks, [
    {
      type: 'list',
      ordered: true,
      items: [
        { text: '第一步', task: false, checked: false },
        { text: '第二步', task: false, checked: false },
      ],
    },
    {
      type: 'list',
      ordered: false,
      items: [{ text: '圆点', task: false, checked: false }],
    },
    {
      type: 'list',
      ordered: true,
      items: [{ text: '第三步', task: false, checked: false }],
    },
  ]);
});

test('任务清单：- [ ] / - [x] 识别完成态', () => {
  const blocks = parseBlocks('- [ ] 待办\n- [x] 已完成\n- [X] 大写也行\n- 普通项');
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].items, [
    { text: '待办', task: true, checked: false },
    { text: '已完成', task: true, checked: true },
    { text: '大写也行', task: true, checked: true },
    { text: '普通项', task: false, checked: false },
  ]);
});

test('引用块：连续 > 合并成一块，其他块会结束引用', () => {
  assert.deepEqual(parseBlocks('> 引用一\n>引用二\n普通段落\n> 又一段引用'), [
    { type: 'quote', lines: ['引用一', '引用二'] },
    { type: 'paragraph', lines: ['普通段落'] },
    { type: 'quote', lines: ['又一段引用'] },
  ]);
});

// ---------------------------------------------------------------------------
section('行内解析');

test('行内格式：加粗 / 斜体 / 删除线 / 代码 / 高亮', () => {
  const tokens = parseInline('**加粗** 与 *斜体* 与 ~~删~~ 与 `代码` 与 ==高亮==');
  assert.equal(tokens[0].type, 'strong');
  assert.deepEqual(tokens[0].children, [{ type: 'text', value: '加粗' }]);
  const types = tokens.map((t) => t.type);
  assert.ok(types.includes('em'));
  assert.ok(types.includes('del'));
  assert.ok(types.includes('code'));
  assert.ok(types.includes('mark'));
  const code = tokens.find((t) => t.type === 'code');
  assert.equal(code.value, '代码');
  const mark = tokens.find((t) => t.type === 'mark');
  assert.deepEqual(mark.children, [{ type: 'text', value: '高亮' }]);
});

test('行内格式不误伤单个乘号、孤立星号与未闭合标记', () => {
  for (const src of ['3 * 4 = 12', 'a * b * c', '这是孤立 * 星号', '**未闭合', '==也没闭合', '~~只有一半']) {
    assert.deepEqual(parseInline(src), [{ type: 'text', value: src }], `不应解析：${src}`);
  }
  // 中文里的成对 *斜体* 正常识别
  const em = parseInline('这是*重点*内容');
  assert.equal(em.length, 3);
  assert.equal(em[1].type, 'em');
  assert.deepEqual(em[1].children, [{ type: 'text', value: '重点' }]);
});

test('嵌套：加粗内可含高亮、代码与链接；代码内不再解析', () => {
  const tokens = parseInline('**加粗 ==高亮== 与 `a==b==`**');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].type, 'strong');
  const children = tokens[0].children;
  assert.ok(children.some((c) => c.type === 'mark'));
  const code = children.find((c) => c.type === 'code');
  assert.equal(code.value, 'a==b==');
});

test('链接：仅 http/https，非法协议与 HTML 保持纯文本（无 innerHTML 风险）', () => {
  const ok = parseInline('[文档](https://example.com/a?b=1)');
  assert.deepEqual(ok, [
    {
      type: 'link',
      href: 'https://example.com/a?b=1',
      children: [{ type: 'text', value: '文档' }],
    },
  ]);
  const http = parseInline('看 [这里](http://example.com) 吧');
  assert.equal(http[1].type, 'link');
  for (const bad of ['[点我](javascript:alert(1))', '[数据](data:text/html,hi)', '[本地](/etc/passwd)']) {
    assert.equal(parseInline(bad).some((t) => t.type === 'link'), false, `不应生成链接：${bad}`);
  }
  assert.deepEqual(parseInline('<script>alert(1)</script>'), [{ type: 'text', value: '<script>alert(1)</script>' }]);
  assert.deepEqual(parseInline('<b>不是 HTML</b>'), [{ type: 'text', value: '<b>不是 HTML</b>' }]);
});

test('hasRichMarkdown 区分纯单行文本与富文本', () => {
  assert.equal(hasRichMarkdown('普通一句话'), false);
  assert.equal(hasRichMarkdown('3 * 4 = 12'), false);
  assert.equal(hasRichMarkdown('第一行\n第二行'), true);
  assert.equal(hasRichMarkdown('**加粗**'), true);
  assert.equal(hasRichMarkdown('• 圆点'), true);
  assert.equal(hasRichMarkdown(''), false);
});

// ---------------------------------------------------------------------------
section('编辑选区格式 toggle');

test('行内包裹：选区外包裹 → 再次点击剥除；选中含标记也可剥除', () => {
  const src = '你好世界';
  const wrapped = toggleInlineFormat(src, 2, 4, 'bold');
  assert.deepEqual(wrapped, { value: '你好**世界**', start: 4, end: 6 });
  const back = toggleInlineFormat(wrapped.value, wrapped.start, wrapped.end, 'bold');
  assert.deepEqual(back, { value: '你好世界', start: 2, end: 4 });
  // 选中范围本身包含 ** 标记
  const internal = toggleInlineFormat('你好**世界**', 2, 8, 'bold');
  assert.deepEqual(internal, { value: '你好世界', start: 2, end: 4 });
  // 选区两侧正好是标记（未包含标记）
  const outer = toggleInlineFormat('你好**世界**', 4, 6, 'bold');
  assert.deepEqual(outer, { value: '你好世界', start: 2, end: 4 });
});

test('行内嵌套：加粗上继续叠套斜体得到 ***文字***，再点各自剥除', () => {
  const bold = '**世界**';
  const italicOnBold = toggleInlineFormat(bold, 2, 4, 'italic');
  assert.deepEqual(italicOnBold, { value: '***世界***', start: 3, end: 5 });
  const state = getSelectionFormatState(italicOnBold.value, italicOnBold.start, italicOnBold.end);
  assert.equal(state.bold, true);
  assert.equal(state.italic, true);
  // 再点斜体：剥掉一层，回到 **世界**
  const noItalic = toggleInlineFormat(italicOnBold.value, italicOnBold.start, italicOnBold.end, 'italic');
  assert.deepEqual(noItalic, { value: '**世界**', start: 2, end: 4 });
  assert.equal(getSelectionFormatState(noItalic.value, noItalic.start, noItalic.end).italic, false);
  assert.equal(getSelectionFormatState(noItalic.value, noItalic.start, noItalic.end).bold, true);
  // 选中包含全部三颗星时，点加粗剥掉 ** 留 *世界*
  const stripBold = toggleInlineFormat('***世界***', 0, 8, 'bold');
  assert.deepEqual(stripBold, { value: '*世界*', start: 0, end: 4 });
  // 选中包含全部三颗星时，点斜体剥掉 * 留 **世界**
  const stripItalic = toggleInlineFormat('***世界***', 0, 8, 'italic');
  assert.deepEqual(stripItalic, { value: '**世界**', start: 0, end: 6 });
  // 选中加粗标记本身（**文字**）点斜体应包裹而非误剥
  const wrapBoldSelection = toggleInlineFormat('**世界**', 0, 6, 'italic');
  assert.deepEqual(wrapBoldSelection, { value: '***世界***', start: 1, end: 7 });
});

test('行内格式：高亮 / 删除线 / 行内代码 / 空选区插入', () => {
  const hi = toggleInlineFormat('重点', 0, 2, 'highlight');
  assert.deepEqual(hi, { value: '==重点==', start: 2, end: 4 });
  assert.deepEqual(toggleInlineFormat(hi.value, hi.start, hi.end, 'highlight'), { value: '重点', start: 0, end: 2 });
  const del = toggleInlineFormat('旧内容', 0, 3, 'strike');
  assert.equal(del.value, '~~旧内容~~');
  assert.equal(getSelectionFormatState(del.value, del.start, del.end).strike, true);
  const code = toggleInlineFormat('路径', 0, 2, 'code');
  assert.equal(code.value, '`路径`');
  assert.equal(getSelectionFormatState(code.value, code.start, code.end).code, true);
  // 空选区：插入成对标记，光标落在中间
  assert.deepEqual(toggleInlineFormat('ab', 1, 1, 'bold'), { value: 'a****b', start: 3, end: 3 });
});

test('行级格式：小标题 / 列表 / 引用 逐行开与关，替换冲突前缀', () => {
  const src = '第一行\n第二行';
  const heading = toggleLineFormat(src, 0, src.length, 'heading');
  assert.equal(heading.value, '### 第一行\n### 第二行');
  const state = getSelectionFormatState(heading.value, heading.start, heading.end);
  assert.equal(state.heading, true);
  assert.equal(state.list, false);
  assert.equal(state.quote, false);
  const back = toggleLineFormat(heading.value, heading.start, heading.end, 'heading');
  assert.equal(back.value, src);
  assert.equal(back.start, 0);
  assert.equal(back.end, src.length);

  const list = toggleLineFormat(src, 0, src.length, 'list');
  assert.equal(list.value, '- 第一行\n- 第二行');
  assert.equal(getSelectionFormatState(list.value, list.start, list.end).list, true);
  const quote = toggleLineFormat(list.value, list.start, list.end, 'quote');
  assert.equal(quote.value, '> 第一行\n> 第二行', '应用引用时替换已有列表前缀');
  assert.equal(getSelectionFormatState(quote.value, quote.start, quote.end).quote, true);
  assert.equal(getSelectionFormatState(quote.value, quote.start, quote.end).list, false);
});

test('行级格式：空行保持空白不加强制前缀；单行选区只影响所在行', () => {
  const src = '甲\n\n乙';
  const quoted = toggleLineFormat(src, 0, src.length, 'quote');
  assert.equal(quoted.value, '> 甲\n\n> 乙');
  const back = toggleLineFormat(quoted.value, quoted.start, quoted.end, 'quote');
  assert.equal(back.value, src);

  const oneLine = toggleLineFormat('甲\n乙', 0, 1, 'list');
  assert.equal(oneLine.value, '- 甲\n乙');
  assert.equal(getSelectionFormatState(oneLine.value, oneLine.start, oneLine.end).list, true);
  assert.equal(toggleLineFormat(oneLine.value, oneLine.start, oneLine.end, 'list').value, '甲\n乙');
});

test('行级格式：任务项去掉列表前缀时连同勾选框一起剥离', () => {
  const src = '- [x] 已完成任务';
  const toggled = toggleLineFormat(src, 0, src.length, 'list');
  assert.equal(toggled.value, '已完成任务');
  assert.equal(getSelectionFormatState(src, 0, src.length).list, true);
});

test('getSelectionFormatState：多种行内格式可同时激活', () => {
  const src = '**加粗** 与 ==高亮==';
  const boldRange = getSelectionFormatState(src, 2, 4);
  assert.equal(boldRange.bold, true);
  assert.equal(boldRange.highlight, false);
  const markIdx = src.indexOf('高亮');
  const markRange = getSelectionFormatState(src, markIdx, markIdx + 2);
  assert.equal(markRange.highlight, true);
  assert.equal(markRange.bold, false);
});

// ---------------------------------------------------------------------------
console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  for (const f of failures) console.error(`- ${f.name}: ${f.err?.message || f.err}`);
  process.exit(1);
}
