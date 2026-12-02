/** Filter values as stored in the URL (strings; '' = not set). */
export interface FilterValues {
  accountId: string;
  categoryId: string;
  from: string;
  to: string;
  direction: string;
  minAbs: string;
  maxAbs: string;
  pending: string;
  tagId: string;
}

export const FILTER_KEYS: Array<keyof FilterValues> = [
  'accountId',
  'categoryId',
  'from',
  'to',
  'direction',
  'minAbs',
  'maxAbs',
  'pending',
  'tagId',
];
