import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultDb = path.resolve(here, '../data/nova.sqlite');
// Relative DB_PATH is resolved against the repository root, not process.cwd(),
// so the API, the scripts and `npm run -w server` all address the same file.
const repoRoot = path.resolve(here, '../..');
const resolveDbPath = (value) => (path.isAbsolute(value) ? value : path.resolve(repoRoot, value));

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  webOrigins: (process.env.WEB_ORIGIN || 'http://localhost:5173').split(',').map((origin) => origin.trim()).filter(Boolean),
  // Only trust forwarded client addresses when the deployment explicitly declares its proxy hop count.
  trustProxyHops: process.env.TRUST_PROXY_HOPS === undefined || process.env.TRUST_PROXY_HOPS.trim() === ''
    ? null
    : Number(process.env.TRUST_PROXY_HOPS),
  aiGenerationIpLimit: Number(process.env.AI_GENERATION_IP_LIMIT || 30),
  sessionSecret: process.env.SESSION_SECRET || '',
  dbPath: process.env.DB_PATH ? resolveDbPath(process.env.DB_PATH) : defaultDb,
  aiBaseUrl: (process.env.AI_BASE_URL || '').replace(/\/+$/, ''),
  aiApiKey: process.env.AI_API_KEY || '',
  aiModel: process.env.AI_MODEL || '',
  aiProvidersJson: process.env.AI_PROVIDERS_JSON || '',
  aiDefaultModelId: process.env.AI_DEFAULT_MODEL || '',
  providerEncryptionKey: process.env.PROVIDER_ENCRYPTION_KEY || '',
  researchSearchProvider: (process.env.RESEARCH_SEARCH_PROVIDER || '').trim().toLowerCase(),
  researchSearchUrl: (process.env.RESEARCH_SEARCH_URL || '').trim(),
  braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY || '',
  researchSearchTimeoutMs: Number(process.env.RESEARCH_SEARCH_TIMEOUT_MS || 12000),
  alertWebhookUrl: (process.env.ALERT_WEBHOOK_URL || '').trim(),
  alertErrorThreshold: Number(process.env.ALERT_ERROR_THRESHOLD || 5),
  alertCooldownMs: Number(process.env.ALERT_COOLDOWN_SECONDS || 600) * 1000,
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
  aiMaxContextChars: Number(process.env.AI_MAX_CONTEXT_CHARS || 40000),
  aiContextOutputReserve: Number(process.env.AI_CONTEXT_OUTPUT_RESERVE || 2048),
  aiContextSafetyMarginPercent: Number(process.env.AI_CONTEXT_SAFETY_MARGIN_PERCENT || 10),
  sessionDays: 7,
  get aiConfiguredLegacy() { return Boolean(this.aiBaseUrl && this.aiApiKey && this.aiModel); },
  get aiConfigured() { return Boolean(this.aiProvidersJson.trim() || this.aiConfiguredLegacy); },
};

export function assertConfig() {
  if (config.sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must contain at least 32 characters. Copy .env.example and set a strong random value.');
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  if (config.trustProxyHops !== null && (!Number.isInteger(config.trustProxyHops) || config.trustProxyHops < 0 || config.trustProxyHops > 32)) {
    throw new Error('TRUST_PROXY_HOPS must be an integer between 0 and 32 when configured.');
  }
  if (!Number.isInteger(config.aiGenerationIpLimit) || config.aiGenerationIpLimit < 1 || config.aiGenerationIpLimit > 1000) {
    throw new Error('AI_GENERATION_IP_LIMIT must be an integer between 1 and 1000.');
  }
  if (config.providerEncryptionKey && config.providerEncryptionKey.length < 32) {
    throw new Error('PROVIDER_ENCRYPTION_KEY must contain at least 32 characters when configured.');
  }
  if (!Number.isInteger(config.aiContextOutputReserve) || config.aiContextOutputReserve < 128 || config.aiContextOutputReserve > 100000) {
    throw new Error('AI_CONTEXT_OUTPUT_RESERVE must be an integer between 128 and 100000.');
  }
  if (!Number.isInteger(config.aiContextSafetyMarginPercent) || config.aiContextSafetyMarginPercent < 0 || config.aiContextSafetyMarginPercent > 30) {
    throw new Error('AI_CONTEXT_SAFETY_MARGIN_PERCENT must be an integer between 0 and 30.');
  }
  if (!Number.isInteger(config.aiMaxContextChars) || config.aiMaxContextChars < 512 || config.aiMaxContextChars > 200000) {
    throw new Error('AI_MAX_CONTEXT_CHARS must be an integer between 512 and 200000.');
  }
  if (!Number.isInteger(config.alertErrorThreshold) || config.alertErrorThreshold < 1 || config.alertErrorThreshold > 1000) {
    throw new Error('ALERT_ERROR_THRESHOLD must be an integer between 1 and 1000.');
  }
  if (!Number.isInteger(config.alertCooldownMs) || config.alertCooldownMs < 60000 || config.alertCooldownMs > 24 * 60 * 60 * 1000) {
    throw new Error('ALERT_COOLDOWN_SECONDS must be between 60 and 86400.');
  }
  if (config.alertWebhookUrl && !/^https:\/\//.test(config.alertWebhookUrl) && config.nodeEnv === 'production') {
    throw new Error('ALERT_WEBHOOK_URL must use HTTPS in production.');
  }
}
