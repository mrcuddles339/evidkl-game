import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Telegraf, Markup } from 'telegraf';
import Database from 'better-sqlite3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Загружаем .env из bot/.env и (если есть) из корня репозитория; на Railway переменные приходят из окружения
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const HOST = '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const RAILWAY_URL = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim().replace(/^https?:\/\//, '')}`
  : '';
const SERVER_URL = (process.env.SERVER_URL || RAILWAY_URL || '').trim().replace(/\/+$/, '');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'purchases.db');
const STATIC_DIR = path.resolve(__dirname, '../Light');

// =========================================================================
// 1. КАТАЛОГ ТОВАРІВ TELEGRAM STARS (XTR) — СИНХРОНІЗОВАНО З Light/js/game.js
// =========================================================================
export const PRODUCTS = {
  eu_import: {
    id: 'eu_import',
    title: 'Аварійний імпорт з ЄС',
    description: '+35 МВт аварійного імпорту електроенергії на 25 секунд',
    stars: 15
  },
  instant_repair: {
    id: 'instant_repair',
    title: 'Миттєвий ремонт',
    description: 'Вертоліт енергетиків миттєво відновлює пошкоджений вузол',
    stars: 20
  },
  coin_pack: {
    id: 'coin_pack',
    title: 'Скриня бюджету (+600 ₴)',
    description: 'Миттєво поповнює бюджет зміни на +600 ₴ для ТЕС, СЕС та ППО',
    stars: 25
  },
  fast_build: {
    id: 'fast_build',
    title: 'Швидкий монтаж без черги',
    description: 'Миттєвий енергоблок (+25 МВт) та +150 ₴ у бюджет зміни',
    stars: 35
  },
  grid_revive: {
    id: 'grid_revive',
    title: 'Стабілізувати мережу (50.00 Hz)',
    description: 'Повертає 68% міцності мережі, вирівнює 50.00 Hz та дає 15с імпорту ЄС',
    stars: 50
  },
  anti_ice: {
    id: 'anti_ice',
    title: 'Антилід (прогрів ЛЕП)',
    description: 'Повністю вимикає обледеніння ЛЕП і вдвічі знижує морозне навантаження на всю кампанію',
    stars: 50
  },
  mobile_turbine: {
    id: 'mobile_turbine',
    title: 'Мобільна газотурбінна установка',
    description: '+45 МВт стабільної мобільної генерації на всю кампанію (4 етапи)',
    stars: 60
  },
  air_dome: {
    id: 'air_dome',
    title: 'Купол ППО',
    description: '100% перехоплення всіх повітряних атак на енергооб’єкти на всю кампанію',
    stars: 75
  },
  sandbox_mode: {
    id: 'sandbox_mode',
    title: 'Режим «Пісочниця»',
    description: 'Нескінченна гра, 5000 ₴ старту та ручне перемикання погоди кліком назавжди',
    stars: 150
  },
  chief_dispatcher: {
    id: 'chief_dispatcher',
    title: 'Пакет «Головний диспетчер»',
    description: 'VIP-значок ★, +25% до всіх премій та авто-балансування батареї BESS назавжди',
    stars: 250
  }
};

// =========================================================================
// 2. БАЗА ДАНИХ SQLITE (purchases.db)
// =========================================================================
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    stars_amount INTEGER NOT NULL,
    charge_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'revoked')),
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_charge_id ON purchases(charge_id);
  CREATE INDEX IF NOT EXISTS idx_purchases_user_status ON purchases(user_id, status);
`);

const stmtInsertPurchase = db.prepare(`
  INSERT INTO purchases (user_id, product_id, stars_amount, charge_id, status, created_at)
  VALUES (@user_id, @product_id, @stars_amount, @charge_id, 'paid', @created_at)
  ON CONFLICT(charge_id) DO NOTHING
`);

const stmtFindByChargeId = db.prepare(`
  SELECT * FROM purchases WHERE charge_id = ?
`);

const stmtRevokeByChargeId = db.prepare(`
  UPDATE purchases
  SET status = 'revoked', revoked_at = @revoked_at
  WHERE charge_id = @charge_id
`);

const stmtGetUserPurchases = db.prepare(`
  SELECT product_id, status, COUNT(*) as cnt
  FROM purchases
  WHERE user_id = ?
  GROUP BY product_id, status
`);

console.log(`[DB] SQLite initialized at ${DB_PATH}`);

// =========================================================================
// 3. ПЕРЕВІРКА ПІДПИСУ TELEGRAM WEBAPP initData (HMAC-SHA256)
// =========================================================================
function verifyTelegramInitData(initDataRaw) {
  if (!initDataRaw || typeof initDataRaw !== 'string') {
    return { ok: false, error: 'Відсутній initData' };
  }
  if (!BOT_TOKEN || BOT_TOKEN === 'ВСТАВЬ_СЮДА_СВОЙ_ТОКЕН') {
    return { ok: false, error: 'BOT_TOKEN не налаштовано на сервері' };
  }

  const params = new URLSearchParams(initDataRaw);
  const receivedHash = params.get('hash');
  if (!receivedHash) {
    return { ok: false, error: 'Відсутній hash у initData' };
  }

  const pairs = [];
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    pairs.push([key, value]);
  }
  pairs.sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const receivedBuf = Buffer.from(receivedHash, 'hex');
  const computedBuf = Buffer.from(computedHash, 'hex');
  if (receivedBuf.length !== computedBuf.length || !crypto.timingSafeEqual(receivedBuf, computedBuf)) {
    return { ok: false, error: 'Недійсний підпис initData' };
  }

  let user = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      user = JSON.parse(userRaw);
    } catch {
      return { ok: false, error: 'Пошкоджені дані user у initData' };
    }
  }

  if (!user || !user.id) {
    return { ok: false, error: 'Не знайдено user.id у initData' };
  }

  return { ok: true, user, userId: String(user.id) };
}

// =========================================================================
// 4. TELEGRAM BOT (TELEGRAF): /start, pre_checkout_query, payment, refund
// =========================================================================
const hasValidToken = Boolean(BOT_TOKEN && BOT_TOKEN !== 'ВСТАВЬ_СЮДА_СВОЙ_ТОКЕН');
const bot = hasValidToken ? new Telegraf(BOT_TOKEN) : null;

if (bot) {
  bot.start(async (ctx) => {
    const welcomeText =
      '⚡ Вітаємо у «єВідключення» — симуляторі диспетчера енергосистеми України!\n\n' +
      'Тримайте частоту 50.00 Hz, керуйте чергами відключень, будуйте ТЕС/СЕС/ВЕС та захищайте мережу від негоди й атак.';

    if (SERVER_URL && SERVER_URL.startsWith('https://')) {
      await ctx.reply(
        welcomeText,
        Markup.inlineKeyboard([
          [Markup.button.webApp('⚡ Заступити на зміну', SERVER_URL)]
        ])
      );
    } else if (SERVER_URL) {
      await ctx.reply(
        `${welcomeText}\n\n🔗 Посилання для запуску (потрібен HTTPS для кнопки Mini App): ${SERVER_URL}`
      );
    } else {
      await ctx.reply(
        `${welcomeText}\n\n⚙️ Додайте змінну SERVER_URL (https://...) у налаштуваннях Railway, щоб активувати кнопку запуску Mini App.`
      );
    }
  });

  bot.on('pre_checkout_query', async (ctx) => {
    try {
      const payloadRaw = ctx.preCheckoutQuery.invoice_payload || '{}';
      let payload = {};
      try { payload = JSON.parse(payloadRaw); } catch {}

      const product = PRODUCTS[payload.productId];
      if (!product) {
        await ctx.answerPreCheckoutQuery(false, 'Невідомий товар. Спробуйте оновити гру.');
        return;
      }
      if (ctx.preCheckoutQuery.currency !== 'XTR' || ctx.preCheckoutQuery.total_amount !== product.stars) {
        await ctx.answerPreCheckoutQuery(false, 'Сума рахунку не відповідає актуальній ціні товару.');
        return;
      }

      await ctx.answerPreCheckoutQuery(true);
    } catch (err) {
      console.error('[BOT] pre_checkout_query error:', err);
      try {
        await ctx.answerPreCheckoutQuery(false, 'Технічна помилка перевірки платежу.');
      } catch {}
    }
  });

  bot.on('successful_payment', async (ctx) => {
    try {
      const payment = ctx.message.successful_payment;
      const userId = String(ctx.from?.id || '');
      let payload = {};
      try { payload = JSON.parse(payment.invoice_payload || '{}'); } catch {}

      const productId = payload.productId || 'unknown';
      const chargeId = payment.telegram_payment_charge_id;
      const starsAmount = Number(payment.total_amount || 0);
      const createdAt = new Date().toISOString();

      stmtInsertPurchase.run({
        user_id: userId,
        product_id: productId,
        stars_amount: starsAmount,
        charge_id: chargeId,
        created_at: createdAt
      });

      const product = PRODUCTS[productId];
      console.log(
        `[PAYMENT PAID] user=${userId} product=${productId} stars=${starsAmount} charge_id=${chargeId}`
      );

      await ctx.reply(
        `✅ Дякуємо за покупку «${product ? product.title : productId}» (${starsAmount} ⭐)!\n` +
        'Бонус збережено на вашому обліковому записі у «єВідключення».'
      );
    } catch (err) {
      console.error('[BOT] successful_payment error:', err);
    }
  });

  // Обробка сервісного повідомлення про повернення Telegram Stars (refunded_payment)
  bot.on('message', async (ctx, next) => {
    const refunded = ctx.message && ctx.message.refunded_payment;
    if (!refunded) return next();

    try {
      const chargeId = refunded.telegram_payment_charge_id;
      const existing = stmtFindByChargeId.get(chargeId);
      const revokedAt = new Date().toISOString();

      if (existing) {
        stmtRevokeByChargeId.run({ charge_id: chargeId, revoked_at: revokedAt });
        const product = PRODUCTS[existing.product_id];
        const title = product ? product.title : existing.product_id;
        console.log(
          `[PAYMENT REVOKED] user=${existing.user_id} product=${existing.product_id} stars=${existing.stars_amount} charge_id=${chargeId}`
        );

        await ctx.reply(
          `⚠️ Дію покупки «${title}» скасовано у зв’язку з поверненням Telegram Stars (${existing.stars_amount} ⭐).\n` +
          'Відповідну функцію буде автоматично деактивовано при наступній синхронізації гри.'
        );
      } else {
        console.log(`[PAYMENT REFUND UNKNOWN CHARGE] charge_id=${chargeId}`);
        await ctx.reply(
          '⚠️ Отримано повідомлення про повернення Telegram Stars. Дію відповідної покупки скасовано.'
        );
      }
    } catch (err) {
      console.error('[BOT] refunded_payment error:', err);
    }
  });
}

// =========================================================================
// 5. EXPRESS HTTP SERVER + API
// =========================================================================
const app = express();
app.use(cors());
app.use(express.json({ limit: '256kb' }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    botActive: Boolean(bot),
    serverUrl: SERVER_URL,
    productsCount: Object.keys(PRODUCTS).length
  });
});

app.post('/api/create-stars-invoice', async (req, res) => {
  try {
    if (!bot) {
      return res.status(503).json({ error: 'Telegram бот не налаштовано (BOT_TOKEN)' });
    }

    const { initData, productId } = req.body || {};
    const auth = verifyTelegramInitData(initData);
    if (!auth.ok) {
      return res.status(401).json({ error: auth.error });
    }

    const product = PRODUCTS[productId];
    if (!product) {
      return res.status(400).json({ error: `Невідомий товар: ${productId}` });
    }

    const payload = JSON.stringify({
      productId: product.id,
      userId: auth.userId,
      ts: Date.now()
    });

    const invoiceLink = await bot.telegram.createInvoiceLink({
      title: product.title,
      description: product.description,
      payload,
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: product.title, amount: product.stars }]
    });

    return res.json({
      ok: true,
      invoiceLink,
      productId: product.id,
      stars: product.stars
    });
  } catch (err) {
    console.error('[API] /api/create-stars-invoice error:', err);
    return res.status(500).json({ error: err.message || 'Помилка створення рахунку Stars' });
  }
});

app.post('/api/user-state', (req, res) => {
  try {
    const { initData } = req.body || {};
    const auth = verifyTelegramInitData(initData);
    if (!auth.ok) {
      return res.status(401).json({ error: auth.error });
    }

    const rows = stmtGetUserPurchases.all(auth.userId);
    const paidCounts = {};
    const revokedSet = new Set();

    for (const row of rows) {
      if (row.status === 'paid' && row.cnt > 0) {
        paidCounts[row.product_id] = row.cnt;
      } else if (row.status === 'revoked' && row.cnt > 0) {
        revokedSet.add(row.product_id);
      }
    }

    const activeProducts = Object.keys(paidCounts);
    const revokedProducts = [...revokedSet].filter((pid) => !paidCounts[pid]);

    return res.json({
      ok: true,
      userId: auth.userId,
      activeProducts,
      revokedProducts,
      productCounts: paidCounts,
      unlocked: {
        sandbox_mode: Boolean(paidCounts.sandbox_mode),
        chief_dispatcher: Boolean(paidCounts.chief_dispatcher),
        air_dome: Boolean(paidCounts.air_dome),
        anti_ice: Boolean(paidCounts.anti_ice),
        mobile_turbine: Boolean(paidCounts.mobile_turbine)
      }
    });
  } catch (err) {
    console.error('[API] /api/user-state error:', err);
    return res.status(500).json({ error: 'Помилка читання стану покупок' });
  }
});

// Статика гри з ../Light
app.use(express.static(STATIC_DIR, { extensions: ['html'] }));

app.get('*', (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, 'index.html'));
});

const server = app.listen(PORT, HOST, () => {
  console.log(`[SERVER] єВідключення запущено на http://${HOST}:${PORT}`);
  console.log(`[SERVER] Статика: ${STATIC_DIR}`);
  console.log(`[SERVER] SERVER_URL: ${SERVER_URL || '(не задано — задайте після генерації домену Railway)'}`);
});

if (bot) {
  bot.launch({ dropPendingUpdates: false }, () => {
    console.log('[BOT] Telegraf polling запущено');
  }).catch((err) => console.error('[BOT] Помилка запуску polling:', err.message));
} else {
  console.warn('[BOT] BOT_TOKEN не задано — бот працює без Telegram polling');
}

function shutdown(signal) {
  console.log(`[SERVER] Отримано ${signal}, завершення...`);
  try { if (bot) bot.stop(signal); } catch {}
  try { server.close(); } catch {}
  try { db.close(); } catch {}
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
