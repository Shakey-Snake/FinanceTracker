import { count } from 'drizzle-orm';
import type { Db } from '../db/client';
import { categories } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';

type SeedType = 'income' | 'expense' | 'transfer';
interface SeedCategory {
  key: string;
  name: string;
  type: SeedType;
  colour: string;
  children: Array<[key: string, name: string]>;
}

/** A sensible NZ household category tree. Keys are stable; names can be renamed freely. */
export const DEFAULT_CATEGORIES: SeedCategory[] = [
  {
    key: 'income',
    name: 'Income',
    type: 'income',
    colour: '#16a34a',
    children: [
      ['income.salary', 'Salary & wages'],
      ['income.interest', 'Interest'],
      ['income.refunds', 'Refunds & reimbursements'],
      ['income.benefits', 'Government payments'],
      ['income.other', 'Other income'],
    ],
  },
  {
    key: 'housing',
    name: 'Housing',
    type: 'expense',
    colour: '#7c3aed',
    children: [
      ['housing.rent', 'Rent'],
      ['housing.mortgage', 'Mortgage'],
      ['housing.rates', 'Rates'],
      ['housing.insurance', 'Home & contents insurance'],
      ['housing.maintenance', 'Repairs & maintenance'],
    ],
  },
  {
    key: 'utilities',
    name: 'Utilities',
    type: 'expense',
    colour: '#0891b2',
    children: [
      ['utilities.power', 'Power & gas'],
      ['utilities.internet', 'Internet'],
      ['utilities.mobile', 'Mobile phone'],
      ['utilities.water', 'Water'],
    ],
  },
  {
    key: 'food',
    name: 'Food & drink',
    type: 'expense',
    colour: '#ea580c',
    children: [
      ['food.groceries', 'Groceries'],
      ['food.eating_out', 'Eating out'],
      ['food.takeaways', 'Takeaways'],
      ['food.coffee', 'Coffee'],
      ['food.alcohol', 'Alcohol'],
    ],
  },
  {
    key: 'transport',
    name: 'Transport',
    type: 'expense',
    colour: '#2563eb',
    children: [
      ['transport.fuel', 'Fuel'],
      ['transport.public', 'Public transport'],
      ['transport.parking', 'Parking & tolls'],
      ['transport.maintenance', 'Vehicle servicing & WoF'],
      ['transport.rego_insurance', 'Rego & vehicle insurance'],
      ['transport.rideshare', 'Taxis & rideshare'],
    ],
  },
  {
    key: 'health',
    name: 'Health',
    type: 'expense',
    colour: '#dc2626',
    children: [
      ['health.doctor', 'Doctor & specialists'],
      ['health.pharmacy', 'Pharmacy'],
      ['health.dental', 'Dental & optometry'],
      ['health.insurance', 'Health & life insurance'],
      ['health.fitness', 'Gym & fitness'],
    ],
  },
  {
    key: 'shopping',
    name: 'Shopping',
    type: 'expense',
    colour: '#db2777',
    children: [
      ['shopping.clothing', 'Clothing & shoes'],
      ['shopping.electronics', 'Electronics'],
      ['shopping.household', 'Household & hardware'],
      ['shopping.general', 'General & online'],
    ],
  },
  {
    key: 'lifestyle',
    name: 'Lifestyle',
    type: 'expense',
    colour: '#ca8a04',
    children: [
      ['lifestyle.subscriptions', 'Subscriptions & streaming'],
      ['lifestyle.entertainment', 'Entertainment & events'],
      ['lifestyle.hobbies', 'Hobbies & sport'],
      ['lifestyle.travel', 'Travel & holidays'],
      ['lifestyle.gifts', 'Gifts & donations'],
      ['lifestyle.personal_care', 'Hair & personal care'],
    ],
  },
  {
    key: 'family',
    name: 'Family & education',
    type: 'expense',
    colour: '#9333ea',
    children: [
      ['family.childcare', 'Childcare'],
      ['family.education', 'School & education'],
      ['family.pets', 'Pets'],
    ],
  },
  {
    key: 'financial',
    name: 'Financial',
    type: 'expense',
    colour: '#475569',
    children: [
      ['financial.fees', 'Bank fees'],
      ['financial.interest', 'Interest charges'],
      ['financial.tax', 'Tax (IRD)'],
      ['financial.professional', 'Professional services'],
    ],
  },
  {
    key: 'transfers',
    name: 'Transfers',
    type: 'transfer',
    colour: '#94a3b8',
    children: [
      ['transfers.internal', 'Between my accounts'],
      ['transfers.credit_card', 'Credit card payments'],
      ['transfers.savings', 'Savings & KiwiSaver'],
    ],
  },
];

const SEEDED_KEY = 'categories.seeded_at';

/**
 * Seeds the default tree once. Recorded in settings so deleting categories later
 * doesn't bring them back on the next start.
 */
export function seedDefaultCategories(db: Db): boolean {
  if (getSetting(db, SEEDED_KEY)) return false;
  const existing = db.select({ n: count() }).from(categories).get()?.n ?? 0;

  db.transaction((tx) => {
    if (existing === 0) {
      DEFAULT_CATEGORIES.forEach((parent, i) => {
        const row = tx
          .insert(categories)
          .values({
            name: parent.name,
            type: parent.type,
            colour: parent.colour,
            systemKey: parent.key,
            sortOrder: i * 100,
          })
          .returning({ id: categories.id })
          .get();
        parent.children.forEach(([key, name], j) => {
          tx.insert(categories)
            .values({
              name,
              type: parent.type,
              colour: parent.colour,
              parentId: row.id,
              systemKey: key,
              sortOrder: i * 100 + j + 1,
            })
            .run();
        });
      });
    }
    setSetting(tx as unknown as Db, SEEDED_KEY, new Date().toISOString());
  });
  return existing === 0;
}
