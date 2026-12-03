import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { AuthGate } from '@/components/AuthGate';
import { Layout } from '@/components/Layout';
import { BudgetsPage } from '@/pages/BudgetsPage';
import { CategoriesPage } from '@/pages/CategoriesPage';
import { HomePage } from '@/pages/HomePage';
import { RecurringPage } from '@/pages/RecurringPage';
import { RulesPage } from '@/pages/RulesPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { TransactionsPage } from '@/pages/TransactionsPage';
import { WhatIfPage } from '@/pages/WhatIfPage';

// Chart-heavy pages load on demand so the charting library stays out of the first download.
const ForecastPage = lazy(() =>
  import('@/pages/ForecastPage').then((m) => ({ default: m.ForecastPage })),
);
const ReportsPage = lazy(() =>
  import('@/pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);

function Loading() {
  return <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>;
}

export default function App() {
  return (
    <AuthGate>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="transactions" element={<TransactionsPage />} />
          <Route path="budgets" element={<BudgetsPage />} />
          <Route path="budgets/what-if" element={<WhatIfPage />} />
          <Route path="recurring" element={<RecurringPage />} />
          <Route
            path="forecast"
            element={
              <Suspense fallback={<Loading />}>
                <ForecastPage />
              </Suspense>
            }
          />
          <Route
            path="reports"
            element={
              <Suspense fallback={<Loading />}>
                <ReportsPage />
              </Suspense>
            }
          />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="rules" element={<RulesPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<HomePage />} />
        </Route>
      </Routes>
    </AuthGate>
  );
}
