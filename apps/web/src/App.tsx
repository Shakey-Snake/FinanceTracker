import { Route, Routes } from 'react-router';
import { AuthGate } from '@/components/AuthGate';
import { Layout } from '@/components/Layout';
import { BudgetsPage } from '@/pages/BudgetsPage';
import { CategoriesPage } from '@/pages/CategoriesPage';
import { HomePage } from '@/pages/HomePage';
import { RulesPage } from '@/pages/RulesPage';
import { TransactionsPage } from '@/pages/TransactionsPage';

export default function App() {
  return (
    <AuthGate>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="transactions" element={<TransactionsPage />} />
          <Route path="budgets" element={<BudgetsPage />} />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="rules" element={<RulesPage />} />
          <Route path="*" element={<HomePage />} />
        </Route>
      </Routes>
    </AuthGate>
  );
}
