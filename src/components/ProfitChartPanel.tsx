import React from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { formatBRL } from '../lib/formatCurrency';

interface ProfitChartPanelProps {
  data: Array<{
    name: string;
    Faturamento: number;
    Custo: number;
    Lucro: number;
  }>;
}

const ProfitChartPanel: React.FC<ProfitChartPanelProps> = React.memo(({ data }) => {
  return (
    <div className="w-full h-[290px]">
      <ResponsiveContainer width="100%" height={290}>
        <BarChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
          <XAxis
            dataKey="name"
            tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
            tickFormatter={(v) => `R$ ${v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}`}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            formatter={(value: number, name: string) => [formatBRL(value), name]}
            contentStyle={{
              backgroundColor: 'hsl(var(--card))',
              border: '1px solid hsl(var(--border))',
              borderRadius: '10px',
              color: 'hsl(var(--card-foreground))',
              fontSize: '12px',
            }}
            cursor={{ fill: 'hsl(var(--muted))', opacity: 0.35 }}
          />
          <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
          <Bar dataKey="Faturamento" fill="#38bdf8" radius={[4, 4, 0, 0]} maxBarSize={28} />
          <Bar dataKey="Custo" fill="#94a3b8" radius={[4, 4, 0, 0]} maxBarSize={28} />
          <Bar dataKey="Lucro" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

ProfitChartPanel.displayName = 'ProfitChartPanel';
export default ProfitChartPanel;
