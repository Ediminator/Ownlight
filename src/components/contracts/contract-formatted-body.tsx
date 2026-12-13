import * as React from 'react';
import { parseContractBodyBlocks, parseInlineBoldSegments } from './public-contract-helpers';

export interface ContractFormattedBodyProps {
  text: string;
  compact?: boolean;
}

function renderInlineBold(text: string): React.ReactNode {
  const segments = parseInlineBoldSegments(text);
  return segments.map((seg, idx) =>
    seg.bold ? (
      <strong key={`seg-${String(idx)}`}>{seg.text}</strong>
    ) : (
      <React.Fragment key={`seg-${String(idx)}`}>{seg.text}</React.Fragment>
    ),
  );
}

/**
 * Safely renders contract clause blocks (headings, lists, paragraphs) and single-line **bold**
 * spans using pure React nodes with zero HTML parsing or dangerouslySetInnerHTML.
 */
export function ContractFormattedBody({ text, compact = false }: ContractFormattedBodyProps) {
  const blocks = parseContractBodyBlocks(text);
  const h1Class = compact
    ? 'text-sm font-bold text-foreground pt-1 break-words [overflow-wrap:anywhere] hyphens-auto'
    : 'text-lg font-bold text-foreground pt-2 break-words [overflow-wrap:anywhere] hyphens-auto';
  const h2Class = compact
    ? 'text-xs font-semibold text-foreground pt-0.5 break-words [overflow-wrap:anywhere] hyphens-auto'
    : 'text-base font-semibold text-foreground pt-1 break-words [overflow-wrap:anywhere] hyphens-auto';
  const listClass = compact
    ? 'list-disc pl-4 space-y-0.5 text-foreground'
    : 'list-disc pl-5 space-y-1 text-foreground';
  const wrapperClass = compact ? 'space-y-2.5' : 'space-y-4';

  return (
    <div className={wrapperClass}>
      {blocks.map((block, idx) => {
        if (block.kind === 'h1') {
          return (
            <h3 key={`blk-${String(idx)}`} className={h1Class}>
              {renderInlineBold(block.text)}
            </h3>
          );
        }
        if (block.kind === 'h2') {
          return (
            <h4 key={`blk-${String(idx)}`} className={h2Class}>
              {renderInlineBold(block.text)}
            </h4>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={`blk-${String(idx)}`} className={listClass}>
              {block.items.map((item, itemIdx) => (
                <li
                  key={`item-${String(itemIdx)}`}
                  className="break-words [overflow-wrap:anywhere]"
                >
                  {renderInlineBold(item)}
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p
            key={`blk-${String(idx)}`}
            className="whitespace-pre-line text-foreground break-words [overflow-wrap:anywhere]"
          >
            {renderInlineBold(block.text)}
          </p>
        );
      })}
    </div>
  );
}
