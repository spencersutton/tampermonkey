import { costBreakdown, totalCost } from '../../shared/cost';
import * as format from '../../shared/format';

interface Props {
  /** The winning bid. */
  price: number;
  transferFee?: number | undefined;
  lotFee?: number | undefined;
  /** Element to render: a block in the popups' price row, inline elsewhere. */
  as?: 'div' | 'span';
  class?: string | undefined;
  /** Text after the amount, e.g. " total". */
  suffix?: string;
}

/** "≈ $12.34": the estimated total for a winning bid, with how it adds up on hover. */
export function CostLine({
  price,
  transferFee,
  lotFee,
  as: Tag = 'span',
  class: cls,
  suffix = '',
}: Props) {
  return (
    <Tag class={cls} title={costBreakdown(price, transferFee, lotFee)}>
      ≈ {format.money(totalCost(price, transferFee, lotFee))}
      {suffix}
    </Tag>
  );
}

/** The "Estimated total" figure in a lot popup's price row. */
export function EstimatedTotal(props: Pick<Props, 'price' | 'transferFee' | 'lotFee'>) {
  return (
    <div>
      <CostLine {...props} as="div" class="total big" />
      <div class="muted small">Estimated total</div>
    </div>
  );
}
