import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

export function getConfig() {
  const allowedRaw = (process.env.ALLOWED_PHONE_NUMBERS || '').trim();
  const allowedPhoneNumbers = allowedRaw
    ? allowedRaw
        .split(',')
        .map((n) => n.replace(/\D/g, ''))
        .filter(Boolean)
    : [];

  const dbPathRaw = process.env.DB_PATH || './data/frases.db';
  const dbPath = path.isAbsolute(dbPathRaw)
    ? dbPathRaw
    : path.resolve(ROOT_DIR, dbPathRaw);

  return {
    port: Number(process.env.PORT || 3000),
    whatsappVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'fraseszap_verify_2026',
    whatsappToken: (process.env.WHATSAPP_TOKEN || '').trim(),
    whatsappPhoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
    whatsappApiVersion: (process.env.WHATSAPP_API_VERSION || 'v21.0').trim(),
    whatsappAppSecret: (process.env.WHATSAPP_APP_SECRET || '').trim(),
    allowedPhoneNumbers,
    dashboardPassword: (process.env.DASHBOARD_PASSWORD || '').trim(),
    dbPath,
  };
}

export function getPublicStatus() {
  const cfg = getConfig();
  return {
    port: cfg.port,
    webhookPath: '/webhook',
    verifyToken: cfg.whatsappVerifyToken,
    whatsappApiVersion: cfg.whatsappApiVersion,
    whatsappConfigured: Boolean(cfg.whatsappToken && cfg.whatsappPhoneNumberId),
    hasToken: Boolean(cfg.whatsappToken),
    hasPhoneNumberId: Boolean(cfg.whatsappPhoneNumberId),
    hasAppSecret: Boolean(cfg.whatsappAppSecret),
    restrictedNumbersCount: cfg.allowedPhoneNumbers.length,
    passwordProtected: Boolean(cfg.dashboardPassword),
  };
}
