import React from 'react';

/**
 * 统一线条图标集（参考 neaticons 风格：24×24 几何网格、1.75px 等宽描边、圆头圆折、继承 currentColor）。
 * 严禁使用 emoji 或第三方图标库。
 */
function Svg({ size = 16, children, className = '', strokeWidth = 1.75, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`icon ${className}`.trim()}
      {...rest}
    >
      {children}
    </svg>
  );
}

export function LogoIcon({ size = 20, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.7}>
      <rect x="3.2" y="4.2" width="7" height="5.8" rx="1.8" />
      <rect x="13.8" y="14" width="7" height="5.8" rx="1.8" />
      <path d="M10.2 7.1h3.1a2.4 2.4 0 0 1 2.4 2.4V14" />
      <path d="M6.7 10v4.5a2.4 2.4 0 0 0 2.4 2.4h4.7" />
      <circle cx="15.7" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function PlusIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M12 5.25v13.5M5.25 12h13.5" />
    </Svg>
  );
}

export function MinusIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M5.5 12h13" />
    </Svg>
  );
}

export function CopyIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="8.2" y="8.2" width="11.8" height="11.8" rx="2.4" />
      <path d="M15.8 8.2V6.4a2.4 2.4 0 0 0-2.4-2.4H6.4a2.4 2.4 0 0 0-2.4 2.4v7a2.4 2.4 0 0 0 2.4 2.4h1.8" />
    </Svg>
  );
}

export function EditIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.2 19.8h3.8L18.8 9a2 2 0 0 0 0-2.8l-1-1a2 2 0 0 0-2.8 0L4.2 16v3.8Z" />
      <path d="m13.6 6.6 3.8 3.8" />
    </Svg>
  );
}

export function TrashIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.2 7h15.6" />
      <path d="M9.4 7V5a1.2 1.2 0 0 1 1.2-1.2h2.8A1.2 1.2 0 0 1 14.6 5v2" />
      <path d="M6.6 7l.8 11.4a1.6 1.6 0 0 0 1.6 1.4h6a1.6 1.6 0 0 0 1.6-1.4L17.4 7" />
      <path d="M10.2 11.2v4.8M13.8 11.2v4.8" />
    </Svg>
  );
}

export function CodeIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m8.4 7.8-3.9 4.2 3.9 4.2M15.6 7.8l3.9 4.2-3.9 4.2M13.1 5.4l-2.2 13.2" />
    </Svg>
  );
}

export function UndoIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M8.2 5.4 4.2 9.2l4 3.8" />
      <path d="M4.5 9.2h9.8a4.6 4.6 0 0 1 0 9.2H10" />
    </Svg>
  );
}

export function RedoIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m15.8 5.4 4 3.8-4 3.8" />
      <path d="M19.5 9.2H9.7a4.6 4.6 0 0 0 0 9.2H14" />
    </Svg>
  );
}

export function LayoutLRIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3" y="9" width="5.4" height="6" rx="1.5" />
      <rect x="15.6" y="4.4" width="5.4" height="5.2" rx="1.5" />
      <rect x="15.6" y="14.4" width="5.4" height="5.2" rx="1.5" />
      <path d="M8.4 12h3.4M11.8 12V7h3.8M11.8 12v5h3.8" />
    </Svg>
  );
}

export function LayoutTBIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="9" y="3" width="6" height="5.4" rx="1.5" />
      <rect x="4.4" y="15.6" width="5.2" height="5.4" rx="1.5" />
      <rect x="14.4" y="15.6" width="5.2" height="5.4" rx="1.5" />
      <path d="M12 8.4v3.4M12 11.8H7v3.8M12 11.8h5v3.8" />
    </Svg>
  );
}

export function TidyIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.6 19.4 13.6 10.4" />
      <path d="m12.1 8.9 3 3" />
      <path d="M17.6 4v3.2M16 5.6h3.2" />
      <path d="M8.2 4.3v2.4M7 5.5h2.4" />
      <path d="M19.4 13.1v2.4M18.2 14.3h2.4" />
    </Svg>
  );
}

export function FitIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.2 9V6a1.8 1.8 0 0 1 1.8-1.8h3M15 4.2h3A1.8 1.8 0 0 1 19.8 6v3M19.8 15v3a1.8 1.8 0 0 1-1.8 1.8h-3M9 19.8H6A1.8 1.8 0 0 1 4.2 18v-3" />
      <rect x="9.2" y="9.2" width="5.6" height="5.6" rx="1.4" />
    </Svg>
  );
}

export function CloseIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />
    </Svg>
  );
}

export function CheckIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m5.2 12.6 4.2 4.2L18.8 7.2" />
    </Svg>
  );
}

export function WarnIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M10.7 4.7a1.5 1.5 0 0 1 2.6 0l6.9 12a1.5 1.5 0 0 1-1.3 2.2H5.1a1.5 1.5 0 0 1-1.3-2.2l6.9-12Z" />
      <path d="M12 9.8v4" />
      <circle cx="12" cy="16.4" r="0.85" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function InfoIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 11.2v5" />
      <circle cx="12" cy="8.1" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function SyncIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M19 8.6a7.8 7.8 0 0 0-13.4-2.2L4.2 7.8M5 15.4a7.8 7.8 0 0 0 13.4 2.2l1.4-1.4" />
      <path d="M4.2 4.3v3.5h3.5M19.8 19.7v-3.5h-3.5" />
    </Svg>
  );
}

/** 电源图标：圆头线条电源符号，用于「关闭服务」入口 */
export function PowerIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M12 3.4v7.4" />
      <path d="M16.9 6.3a7.4 7.4 0 1 1-9.8 0" />
    </Svg>
  );
}

export function FolderIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M3.4 7.2a2 2 0 0 1 2-2h4l1.8 2h7.4a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2Z" />
      <path d="M3.6 9.8h16.8" />
    </Svg>
  );
}

export function SourceIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M6.2 4h7.8L18.6 8.6v11.2a1 1 0 0 1-1 1H7.2a1 1 0 0 1-1-1V4Z" />
      <path d="M13.8 4.2v4.6h4.6M9.2 12.6h5.6M9.2 16h3.8" />
    </Svg>
  );
}

export function ChevronLeftIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m14.5 6.2-5.8 5.8 5.8 5.8" />
    </Svg>
  );
}

export function BranchDownIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.85}>
      <path d="M5 12h13M13.5 7.5 18 12l-4.5 4.5" />
    </Svg>
  );
}

export function SiblingIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.85}>
      <path d="M6 6v12M6 12h11.5M13.5 8.5 17.5 12l-4 3.5" />
    </Svg>
  );
}

/** 更多操作图标：横向三点 */
export function MoreIcon({ size = 14, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <circle cx="5.2" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="18.8" cy="12" r="1.35" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** 自动形态图标：四向微芒，表示按内容自动判定 */
export function AutoFormIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M12 4.6v3.1M12 16.3v3.1M4.6 12h3.1M16.3 12h3.1" />
      <path d="M6.9 6.9 9 9M15 15l2.1 2.1M17.1 6.9 15 9M9 15l-2.1 2.1" />
      <circle cx="12" cy="12" r="1.7" />
    </Svg>
  );
}

/** 属性面板图标：矩形面板 + 右侧栏分隔线（表示打开属性抽屉） */
export function InspectorIcon({ size = 12, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.85}>
      <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.6" />
      <path d="M14.3 4.9v14.2" />
    </Svg>
  );
}

export function DetailListIcon({ size = 12, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.85}>
      <path d="M8.5 7h10M8.5 12h10M8.5 17h7" />
      <circle cx="5" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="5" cy="17" r="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function DownloadIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M12 4.2v10.2" />
      <path d="m7.9 10.5 4.1 4.1 4.1-4.1" />
      <path d="M4.8 18.9h14.4" />
    </Svg>
  );
}

export function ImageIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3.8" y="4.8" width="16.4" height="14.4" rx="2.4" />
      <circle cx="8.6" cy="9.4" r="1.35" />
      <path d="m4.4 16.2 4.4-4.1 3.5 3.2 3-2.7 4.3 4" />
    </Svg>
  );
}

export function VectorIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M5.2 18.8C5.2 11.4 11.4 5.2 18.8 5.2" />
      <rect x="3" y="16.6" width="4.4" height="4.4" rx="1" />
      <rect x="16.6" y="3" width="4.4" height="4.4" rx="1" />
      <circle cx="5.2" cy="18.8" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}


/** 选取模式：精致箭头光标线条图标 */
export function PointerIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M5.4 3.6v15.9l4.3-4.1 2.7 5.8 2.7-1.2-2.7-5.7h5.6L5.4 3.6Z" />
    </Svg>
  );
}

/** 移动模式：手掌抓手线条图标 */
export function HandIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M17.2 11.2V6.4a1.55 1.55 0 0 0-3.1 0v4.6" />
      <path d="M14.1 10.2V5a1.55 1.55 0 0 0-3.1 0v1.6" />
      <path d="M11 10.6V6.6a1.55 1.55 0 0 0-3.1 0v6.6" />
      <path d="M17.2 8.6a1.55 1.55 0 0 1 3.1 0v5.6a7.6 7.6 0 0 1-7.6 7.6h-1.6c-2.2 0-3.5-.7-4.7-1.8l-2.9-2.9a1.55 1.55 0 0 1 2.2-2.2l2.6 2.5" />
    </Svg>
  );
}

/** 框选模式：虚线选框图标 */
export function MarqueeIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3.8" y="4.8" width="16.4" height="14.4" rx="2.8" strokeDasharray="3 2.4" />
      <path d="M8.2 10.2h2.4M8.2 13.8h4.4" />
    </Svg>
  );
}

/** 左对齐：竖向基准线 + 两条左齐横条 */
export function AlignLeftIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M5 4.4v15.2" />
      <path d="M8.2 8.2h9.6M8.2 15.8h6.2" />
    </Svg>
  );
}

/** 顶对齐：横向基准线 + 两条顶端对齐竖条 */
export function AlignTopIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.4 5h15.2" />
      <path d="M8.2 8.2v9.6M15.8 8.2v6.2" />
    </Svg>
  );
}

/** 均匀整理：三等分均匀分布 */
export function DistributeIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.4 12h15.2" />
      <path d="M6.6 7.6v8.8M12 6.4v11.2M17.4 7.6v8.8" />
    </Svg>
  );
}

/** 通用卡形态图标：安静纸卡（标题 + 简介两行） */
export function GeneralCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.6" />
      <path d="M7.2 9.2h8.6" />
      <path d="M7.2 13.2h10.4" />
    </Svg>
  );
}

/** 任务卡形态图标：方形勾选框 + 勾线 + 清单行 */
export function TaskCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="4" y="4.6" width="5.6" height="5.6" rx="1.5" />
      <path d="m5.4 7.4 1.4 1.4 2.1-2.5" />
      <path d="M13 7.4h7" />
      <path d="M4 14.2h16" />
      <path d="M4 17.6h10" />
    </Svg>
  );
}

/** 想法卡形态图标：星芒/灯丝线条印记 */
export function IdeaCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M12 4.2 13.8 9.1 18.8 11 13.8 12.9 12 17.8 10.2 12.9 5.2 11 10.2 9.1Z" />
      <path d="M18.4 4v2.4M17.2 5.2h2.4" />
    </Svg>
  );
}

/** 问题卡形态图标：圆圈问号印记 */
export function QuestionCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M9.5 9.3a2.55 2.55 0 1 1 3.9 2.2c-.9.6-1.4 1.1-1.4 2.2" />
      <circle cx="12" cy="16.6" r="0.95" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** 列表卡形态图标：有序圆点清单 */
export function ListCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M8.6 7.2h10.2M8.6 12h10.2M8.6 16.8h10.2" />
      <circle cx="4.8" cy="7.2" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="4.8" cy="12" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="4.8" cy="16.8" r="0.95" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** 对照卡形态图标：双栏与中缝分隔线 */
export function CompareCardIcon({ size = 13, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.6" />
      <path d="M12 5.4v13.2" />
      <path d="M6.4 8.8h3M6.4 12.2h3M14.6 8.8h3M14.6 12.2h3" />
    </Svg>
  );
}

/** 任务勾选框图标（已完成 / 未完成由样式与描边决定） */
export function CheckSquareIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="4" y="4" width="16" height="16" rx="4.2" />
      <path d="m8.2 12.3 2.5 2.5 5.1-5.4" />
    </Svg>
  );
}

/** 对照卡互换左右栏图标：双向交换箭头 */
export function SwapIcon({ size = 14, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="M5.2 8.4h13.2M15.2 4.8l3.6 3.6-3.6 3.6" />
      <path d="M18.8 15.6H5.6M8.8 12l-3.6 3.6L8.8 19.2" />
    </Svg>
  );
}

export function SpinnerIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className} strokeWidth={1.9}>
      <path d="M12 3.8a8.2 8.2 0 1 1-7.4 4.7" />
    </Svg>
  );
}

/** 下拉箭头：方案切换触发按钮展开/收起 */
export function ChevronDownIcon({ size = 14, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <path d="m6.5 9.4 5.5 5.4 5.5-5.4" />
    </Svg>
  );
}

/** 搜索放大镜：方案切换器搜索框 */
export function SearchIcon({ size = 14, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10.8" cy="10.8" r="6.2" />
      <path d="m15.4 15.4 4.1 4.1" />
    </Svg>
  );
}

export function BackgroundIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="4" y="4" width="16" height="16" rx="3.2" />
      <path d="M9.1 8.2h.01M14.9 8.2h.01M9.1 12h.01M14.9 12h.01M9.1 15.8h.01M14.9 15.8h.01" strokeWidth="2.6" />
    </Svg>
  );
}

/** 局部聚焦：中心圆点 + 四向取景框角，表示沿上下游探索 */
export function FocusIcon({ size = 15, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 3.6v4.1M12 16.3v4.1M3.6 12h4.1M16.3 12h4.1" />
      <path d="M5.1 8.2V5.1h3.1M15.8 5.1h3.1v3.1M18.9 15.8v3.1h-3.1M8.2 18.9H5.1v-3.1" strokeWidth="1.55" />
    </Svg>
  );
}

/** 缩略导航：画布外框 + 视口小框 */
export function MiniMapIcon({ size = 16, className = '' }) {
  return (
    <Svg size={size} className={className}>
      <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.6" />
      <rect x="6.2" y="7.4" width="4.6" height="3.1" rx="0.9" />
      <rect x="12.4" y="9.2" width="5" height="3.4" rx="0.9" />
      <rect x="7" y="13.2" width="6.2" height="3.1" rx="0.9" />
    </Svg>
  );
}
