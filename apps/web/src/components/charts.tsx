import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCents, formatCompactCents, shortDate } from '@/lib/format';

// Chart conventions (see the dataviz guidance): one axis, thin 2px lines, recessive hairline
// grid, validated series colours from CSS tokens (--series-1/2, light and dark steps), a
// hover tooltip on every chart, and a table view alongside each one in the pages.

const axisTick = { fill: 'var(--chart-axis)', fontSize: 11 };

function TooltipBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-popover text-popover-foreground rounded-md border bg-white px-2.5 py-1.5 text-xs shadow-md dark:bg-neutral-900">
      {children}
    </div>
  );
}

export interface BalancePoint {
  date: string;
  cents: number;
}

/**
 * Balance over time (forecast or net worth): a single series, so no legend: the card title
 * names it. Optional dashed threshold line (dashing reads as "threshold", which it is).
 */
export function BalanceChart({
  data,
  thresholdCents,
  label,
  height = 220,
}: {
  data: BalancePoint[];
  thresholdCents?: number | null;
  label: string;
  height?: number;
}) {
  const values = data.map((d) => d.cents);
  const min = Math.min(...values, thresholdCents ?? Infinity);
  const max = Math.max(...values, thresholdCents ?? -Infinity);
  const pad = Math.max(1000, (max - min) * 0.08);
  return (
    <div role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="balance-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--series-1)" stopOpacity={0.16} />
              <stop offset="100%" stopColor="var(--series-1)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={axisTick}
            tickLine={false}
            axisLine={{ stroke: 'var(--chart-grid)' }}
            minTickGap={36}
          />
          <YAxis
            tickFormatter={formatCompactCents}
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            width={48}
            domain={[Math.floor(min - pad), Math.ceil(max + pad)]}
          />
          {thresholdCents !== undefined && thresholdCents !== null && (
            <ReferenceLine
              y={thresholdCents}
              stroke="var(--chart-critical)"
              strokeDasharray="4 4"
              strokeWidth={1.5}
              ifOverflow="extendDomain"
            />
          )}
          <Tooltip
            cursor={{ stroke: 'var(--chart-axis)', strokeWidth: 1 }}
            content={(p) =>
              p.active && p.payload?.length ? (
                <TooltipBox>
                  <p className="text-muted-foreground">{shortDate(String(p.label))}</p>
                  <p className="font-medium tabular-nums">
                    {formatCents(Number(p.payload[0]!.value))}
                  </p>
                </TooltipBox>
              ) : null
            }
          />
          <Area
            type="monotone"
            dataKey="cents"
            stroke="var(--series-1)"
            strokeWidth={2}
            fill="url(#balance-fill)"
            dot={false}
            activeDot={{ r: 4, stroke: 'var(--card)', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface TrendPoint {
  label: string;
  income: number;
  spending: number;
}

/** Income vs spending per month: two series on one dollar axis, grouped bars with a legend. */
export function TrendChart({ data, height = 220 }: { data: TrendPoint[]; height?: number }) {
  return (
    <div>
      <div className="mb-2 flex gap-4 text-xs" aria-hidden>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: 'var(--series-1)' }} />
          Income
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: 'var(--series-2)' }} />
          Spending
        </span>
      </div>
      <div role="img" aria-label="Income and spending by month" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 0, left: 0 }}
            barGap={2}
            barCategoryGap="28%"
          >
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis
              dataKey="label"
              tick={axisTick}
              tickLine={false}
              axisLine={{ stroke: 'var(--chart-grid)' }}
            />
            <YAxis
              tickFormatter={formatCompactCents}
              tick={axisTick}
              tickLine={false}
              axisLine={false}
              width={48}
            />
            <Tooltip
              cursor={{ fill: 'var(--chart-grid)', opacity: 0.5 }}
              content={(p) => {
                if (!p.active || !p.payload?.length) return null;
                const row = p.payload[0]!.payload as TrendPoint;
                return (
                  <TooltipBox>
                    <p className="text-muted-foreground mb-0.5">{row.label}</p>
                    <p className="tabular-nums">Income {formatCents(row.income)}</p>
                    <p className="tabular-nums">Spending {formatCents(row.spending)}</p>
                    <p className="font-medium tabular-nums">
                      Net {formatCents(row.income - row.spending)}
                    </p>
                  </TooltipBox>
                );
              }}
            />
            <Bar
              dataKey="income"
              fill="var(--series-1)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
            <Bar
              dataKey="spending"
              fill="var(--series-2)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
