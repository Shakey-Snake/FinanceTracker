// A stand-in for the Akahu API with ~7 months of realistic NZ transactions, for demos and
// manual testing without real bank data. Implements just what the app uses:
// GET /v1/accounts, GET /v1/transactions (start/end + cursor), GET /v1/transactions/pending,
// POST /v1/refresh. Data is generated relative to "now", so it always looks current.
import http from 'node:http';

const PORT = Number(process.env.FAKE_AKAHU_PORT ?? 4010);
const APP_TOKEN = process.env.AKAHU_APP_TOKEN ?? 'app_demo';
const USER_TOKEN = process.env.AKAHU_USER_TOKEN ?? 'user_demo';

const groups = (name, group) => ({
  _id: `c_${name}`,
  name,
  groups: { personal_finance: { _id: `g_${group}`, name: group } },
});
const FOOD = groups('Supermarkets and grocery stores', 'Food');
const CAFE = groups('Cafes and restaurants', 'Food');
const FUEL = groups('Fuel stations', 'Transport');

/** [description, merchant, amount, akahu category, every N days, account] */
const SHAPES = [
  ['COUNTDOWN PONSONBY', 'Countdown', -87.45, FOOD, 4, 'acc_1'],
  ['NEW WORLD VICTORIA PARK', 'New World', -62.1, FOOD, 6, 'acc_1'],
  ['Z ENERGY NEWMARKET', 'Z Energy', -95.2, FUEL, 9, 'acc_1'],
  ['BP CONNECT GREENLANE', 'BP', -71.0, FUEL, 13, 'acc_1'],
  ['CAFE HANOI AUCKLAND', null, -24.5, CAFE, 5, 'acc_1'],
  ['NETFLIX.COM', null, -22.99, null, 30, 'acc_1'],
  ['SPOTIFY P1234', null, -18.99, null, 30, 'acc_1'],
  ['MERCURY ENERGY DD', null, -168.3, null, 30, 'acc_1'],
  ['AT HOP TOPUP', null, -20, null, 7, 'acc_1'],
  ['UBER *TRIP', 'Uber', -16.8, null, 11, 'acc_1'],
  ['ACME LTD SALARY', null, 3450, null, 14, 'acc_1'],
  ['TRANSFER TO 12-3456-0000001-50', null, -500, null, 14, 'acc_1'],
  ['TRANSFER FROM 12-3456-0000001-00', null, 500, null, 14, 'acc_2'],
  ['INTEREST CREDIT', null, 12.4, null, 30, 'acc_2'],
  ['RENT 12 SMITH ST AP', null, -650, null, 7, 'acc_1'],
];

const accounts = [
  {
    _id: 'acc_1',
    name: 'Everyday',
    status: 'ACTIVE',
    type: 'CHECKING',
    formatted_account: '12-3456-0000001-00',
    connection: { _id: 'conn_asb', name: 'ASB' },
    balance: { currency: 'NZD', current: 1520.33, available: 1500 },
  },
  {
    _id: 'acc_2',
    name: 'Savings',
    status: 'ACTIVE',
    type: 'SAVINGS',
    formatted_account: '12-3456-0000001-50',
    connection: { _id: 'conn_asb', name: 'ASB' },
    balance: { currency: 'NZD', current: 8000, available: 8000 },
  },
  {
    _id: 'acc_cc',
    name: 'Visa Light',
    status: 'ACTIVE',
    type: 'CREDITCARD',
    formatted_account: '4835-****-****-1234',
    connection: { _id: 'conn_asb', name: 'ASB' },
    balance: { currency: 'NZD', current: -642.18, available: 3357.82, limit: 4000 },
  },
  {
    _id: 'acc_ks',
    name: 'KiwiSaver Growth',
    status: 'ACTIVE',
    type: 'KIWISAVER',
    formatted_account: null,
    connection: { _id: 'conn_asb', name: 'ASB' },
    balance: { currency: 'NZD', current: 31250.4 },
  },
];

function buildTransactions(now = Date.now()) {
  const out = [];
  SHAPES.forEach(([description, merchant, amount, category, every, account], s) => {
    for (let day = s % every; day < 210; day += every) {
      // Small deterministic variation so amounts don't all look identical.
      const jitter = amount < 0 && Math.abs(amount) > 30 ? ((day * 37) % 13) - 6 : 0;
      const date = new Date(now - day * 864e5 - ((s * 53) % 600) * 60e3).toISOString();
      const t = {
        _id: `t_${s}_${day}`,
        _account: account,
        _connection: 'conn_asb',
        created_at: date,
        updated_at: date,
        date,
        description,
        amount: Math.round((amount + jitter) * 100) / 100,
        balance: null,
        type: amount > 0 ? 'CREDIT' : 'EFTPOS',
      };
      if (merchant) t.merchant = { _id: `m_${merchant}`, name: merchant };
      if (category) t.category = category;
      out.push(t);
    }
  });
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

const pending = () => [
  {
    _account: 'acc_1',
    date: new Date().toISOString(),
    description: 'COFFEE SUPREME',
    amount: -5.5,
    type: 'DEBIT',
  },
];

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (body, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (
      req.headers.authorization !== `Bearer ${USER_TOKEN}` ||
      req.headers['x-akahu-id'] !== APP_TOKEN
    ) {
      return send({ success: false, message: 'Unauthorized' }, 401);
    }
    const path = url.pathname.replace(/^\/v1/, '');
    if (req.method === 'GET' && path === '/accounts')
      return send({ success: true, items: accounts });
    if (req.method === 'GET' && path === '/transactions/pending')
      return send({ success: true, items: pending() });
    if (req.method === 'GET' && path === '/transactions') {
      const start = url.searchParams.get('start');
      const end = url.searchParams.get('end');
      const all = buildTransactions().filter(
        (t) => (!start || t.date > start) && (!end || t.date <= end),
      );
      const offset = Number(url.searchParams.get('cursor') ?? 0);
      const next = offset + 100 < all.length ? String(offset + 100) : null;
      return send({ success: true, items: all.slice(offset, offset + 100), cursor: { next } });
    }
    if (req.method === 'POST' && path === '/refresh') return send({ success: true });
    return send({ success: false, message: 'Not found' }, 404);
  })
  .listen(PORT, '127.0.0.1', () =>
    console.log(`Fake Akahu listening on http://127.0.0.1:${PORT}/v1`),
  );
