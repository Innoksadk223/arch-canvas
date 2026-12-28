import React from 'react';
import { parseBlocks, parseInline, hasRichMarkdown } from '../utils/cardMarkdown.js';

/**
 * 卡片正文 / 要点的轻量 Markdown 渲染组件。
 * - 纯单行无标记文本直接返回原始字符串，保持最轻量 DOM 与既有字符偏移定位；
 * - 富文本解析成安全 AST 后渲染为 React 节点，绝不使用 dangerouslySetInnerHTML；
 * - 链接只允许 http/https（解析器已校验），点击阻止冒泡避免误入卡片编辑。
 */
function stop(e) {
  e.stopPropagation();
}

function renderInline(tokens) {
  return tokens.map((token, index) => {
    switch (token.type) {
      case 'strong':
        return (
          <strong key={index} className="md-strong">
            {renderInline(token.children)}
          </strong>
        );
      case 'em':
        return (
          <em key={index} className="md-em">
            {renderInline(token.children)}
          </em>
        );
      case 'del':
        return (
          <del key={index} className="md-del">
            {renderInline(token.children)}
          </del>
        );
      case 'code':
        return (
          <code key={index} className="md-code">
            {token.value}
          </code>
        );
      case 'mark':
        return (
          <mark key={index} className="md-mark">
            {renderInline(token.children)}
          </mark>
        );
      case 'link':
        return (
          <a
            key={index}
            className="md-link"
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={stop}
            onDoubleClick={stop}
            onMouseDown={stop}
            onPointerDown={stop}
          >
            {renderInline(token.children)}
          </a>
        );
      case 'text':
      default:
        return <React.Fragment key={index}>{token.value}</React.Fragment>;
    }
  });
}

function renderLines(lines) {
  const out = [];
  lines.forEach((line, index) => {
    if (index > 0) out.push(<br key={`br-${index}`} />);
    out.push(<React.Fragment key={`line-${index}`}>{renderInline(parseInline(line))}</React.Fragment>);
  });
  return out;
}

export default function CardRichText({ text, className = '' }) {
  const source = String(text ?? '');
  if (!hasRichMarkdown(source)) return <>{source}</>;
  const blocks = parseBlocks(source);
  return (
    <div className={`card-md ${className}`.trim()} data-card-md="rich">
      {blocks.map((block, blockIndex) => {
        if (block.type === 'heading') {
          return (
            <div
              key={blockIndex}
              className={`card-md-heading md-h${block.level}`}
              role="heading"
              aria-level={block.level}
            >
              {renderLines([block.text])}
            </div>
          );
        }
        if (block.type === 'hr') return <hr key={blockIndex} className="card-md-hr" />;
        if (block.type === 'quote') {
          return (
            <blockquote key={blockIndex} className="card-md-quote">
              {renderLines(block.lines)}
            </blockquote>
          );
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={blockIndex}
              className={`card-md-list ${block.ordered ? 'is-ordered' : 'is-unordered'}`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="card-md-li">
                  {item.task ? (
                    <span
                      className={`card-md-check ${item.checked ? 'is-checked' : ''}`.trim()}
                      aria-hidden="true"
                    >
                      {item.checked ? '✓' : ''}
                    </span>
                  ) : (
                    <span className="card-md-mark" aria-hidden="true">
                      {block.ordered ? `${itemIndex + 1}.` : '•'}
                    </span>
                  )}
                  <span className="card-md-li-body">{renderLines([item.text])}</span>
                </li>
              ))}
            </ListTag>
          );
        }
        return (
          <div key={blockIndex} className="card-md-p">
            {renderLines(block.lines)}
          </div>
        );
      })}
    </div>
  );
}
