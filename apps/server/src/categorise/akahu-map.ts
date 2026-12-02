// Fallback mapping from Akahu's enrichment (NZFCC category name + personal_finance group)
// to our seeded categories, by their stable system keys. Rules always win over this.

/** Checked first, against Akahu's specific category name. */
const BY_NAME: Array<[RegExp, string]> = [
  [/supermarket|grocer/i, 'food.groceries'],
  [/cafe|coffee/i, 'food.coffee'],
  [/takeaway|fast food/i, 'food.takeaways'],
  [/restaurant|bars?\b|pub/i, 'food.eating_out'],
  [/liquor|bottle/i, 'food.alcohol'],
  [/fuel|service station|petrol/i, 'transport.fuel'],
  [/parking|toll/i, 'transport.parking'],
  [/taxi|rideshare|ride share/i, 'transport.rideshare'],
  [/public transport|bus|rail|ferr/i, 'transport.public'],
  [/pharmac|chemist/i, 'health.pharmacy'],
  [/dentist|dental|optom/i, 'health.dental'],
  [/doctor|medical|gp\b|hospital/i, 'health.doctor'],
  [/gym|fitness/i, 'health.fitness'],
  [/electricity|power|gas/i, 'utilities.power'],
  [/internet|broadband/i, 'utilities.internet'],
  [/mobile|telecom/i, 'utilities.mobile'],
  [/clothing|apparel|shoe/i, 'shopping.clothing'],
  [/electronic|computer/i, 'shopping.electronics'],
  [/hardware|home improvement|furniture/i, 'shopping.household'],
  [/stream|subscription/i, 'lifestyle.subscriptions'],
  [/airline|accommodation|hotel|travel/i, 'lifestyle.travel'],
  [/hair|beauty|barber/i, 'lifestyle.personal_care'],
  [/vet|pet/i, 'family.pets'],
  [/child ?care|early childhood/i, 'family.childcare'],
];

/** Then Akahu's broad personal_finance group. */
const BY_GROUP: Record<string, string> = {
  food: 'food',
  transport: 'transport',
  health: 'health',
  utilities: 'utilities',
  housing: 'housing',
  household: 'shopping.household',
  appearance: 'lifestyle.personal_care',
  education: 'family.education',
  lifestyle: 'lifestyle',
  'professional services': 'financial.professional',
};

export function akahuSystemKey(category: string | null, group: string | null): string | null {
  if (category) {
    for (const [re, key] of BY_NAME) if (re.test(category)) return key;
  }
  if (group) return BY_GROUP[group.trim().toLowerCase()] ?? null;
  return null;
}
