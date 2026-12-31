import { getDb, runInTransaction } from '../db/database.js';
import { appendAuditLog } from '../db/store.js';
import { decryptSecret, encryptSecret, maskSecret, newId } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { buildPiiMapping, createStreamRestorer, desensitizeTextWithMapping, restoreFromLlm } from './contentAuditor.js';

export const PROVIDER_TYPES = [
  { id: 'openai_compatible', label: 'OpenAI 兼容接口（DeepSeek / 通义千问 / Kimi / 智谱 / OpenAI 等）' },
  { id: 'anthropic', label: 'Anthropic Claude API' },
  { id: 'gemini', label: 'Google Gemini API' },
  { id: 'ollama', label: '本地模型服务（Ollama / vLLM）' }
];

export function validateBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error('请输入有效的模型 API Base URL（例如 https://api.deepseek.com/v1）');
  }
  if (!['https:', 'http:'].includes(u.protocol)) {
    throw new Error('API 地址仅支持 http 或 https 协议');
  }
  if (u.username || u.password) {
    throw new Error('请勿在 URL 中嵌入用户名或密码，请使用独立的 API Key 字段');
  }
  return u.href.replace(/\/+$/, '');
}

function toPublicProfile(row) {
  if (!row) return null;
  return {
    profile_id: row.profile_id,
    name: row.name,
    provider_type: row.provider_type,
    base_url: row.base_url,
    model_name: row.model_name,
    has_api_key: !!row.api_key_enc,
    api_key_masked: row.api_key_masked || '',
    temperature: Number(row.temperature ?? 0.45),
    max_tokens: Number(row.max_tokens ?? 2048),
    desensitize_pii: !!row.desensitize_pii,
    is_default: !!row.is_default,
    is_enabled: !!row.is_enabled,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export function listModelProfiles() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM llm_providers ORDER BY is_default DESC, updated_at DESC').all();
  return rows.map(toPublicProfile);
}

export function getModelProfileRow(profileId = null) {
  const db = getDb();
  if (profileId) {
    return db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(profileId) || null;
  }
  return db.prepare('SELECT * FROM llm_providers WHERE is_enabled = 1 ORDER BY is_default DESC, updated_at DESC LIMIT 1').get() || null;
}

export function saveModelProfile(payload, user = null) {
  const db = getDb();
  const name = String(payload.name || '').trim();
  const providerType = PROVIDER_TYPES.some((p) => p.id === payload.provider_type)
    ? payload.provider_type
    : 'openai_compatible';
  const baseUrl = validateBaseUrl(payload.base_url);
  const modelName = String(payload.model_name || '').trim();
  const temperature = Math.max(0, Math.min(2, Number(payload.temperature ?? 0.45)));
  const maxTokens = Math.max(64, Math.min(32768, Number(payload.max_tokens ?? 2048)));
  const desensitizePii = payload.desensitize_pii !== false ? 1 : 0;
  const isDefault = payload.is_default ? 1 : 0;
  const isEnabled = payload.is_enabled !== false ? 1 : 0;

  if (!name || name.length > 60) throw new Error('请填写 1–60 字的模型配置名称');
  if (!modelName || modelName.length > 120) throw new Error('请填写有效的模型名称（如 deepseek-chat、gpt-4o-mini、qwen-plus）');

  const existing = payload.profile_id
    ? db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(payload.profile_id)
    : null;

  const incomingKey = typeof payload.api_key === 'string' ? payload.api_key.trim() : '';
  let apiKeyEnc = existing?.api_key_enc || '';
  let apiKeyMasked = existing?.api_key_masked || '';

  if (incomingKey && !incomingKey.includes('••••')) {
    apiKeyEnc = encryptSecret(incomingKey);
    apiKeyMasked = maskSecret(incomingKey);
  } else if (!apiKeyEnc && providerType === 'ollama') {
    apiKeyEnc = encryptSecret('ollama');
    apiKeyMasked = 'ollama';
  }

  const now = new Date().toISOString();
  const profileId = existing?.profile_id || newId('llm');

  runInTransaction((tx) => {
    const existingCount = tx.prepare('SELECT COUNT(*) AS cnt FROM llm_providers').get()?.cnt || 0;
    const finalDefault = isDefault || (!existing && existingCount === 0) ? 1 : 0;
    if (finalDefault) {
      tx.prepare('UPDATE llm_providers SET is_default = 0').run();
    }
    if (existing) {
      tx.prepare(`
        UPDATE llm_providers SET
          name = ?, provider_type = ?, base_url = ?, model_name = ?,
          api_key_enc = ?, api_key_masked = ?, temperature = ?, max_tokens = ?,
          desensitize_pii = ?, is_default = ?, is_enabled = ?, updated_at = ?
        WHERE profile_id = ?
      `).run(name, providerType, baseUrl, modelName, apiKeyEnc, apiKeyMasked, temperature, maxTokens, desensitizePii, finalDefault, isEnabled, now, profileId);
    } else {
      tx.prepare(`
        INSERT INTO llm_providers (
          profile_id, name, provider_type, base_url, model_name,
          api_key_enc, api_key_masked, temperature, max_tokens,
          desensitize_pii, is_default, is_enabled, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(profileId, name, providerType, baseUrl, modelName, apiKeyEnc, apiKeyMasked, temperature, maxTokens, desensitizePii, finalDefault, isEnabled, user?.user_id || '', now, now);
    }
  });

  appendAuditLog({
    user,
    action: existing ? 'LLM_PROFILE_UPDATE' : 'LLM_PROFILE_CREATE',
    resource: profileId,
    detail: `${existing ? '更新' : '新增'}大模型配置「${name}」（${modelName}）`
  });

  return toPublicProfile(db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(profileId));
}

export function setDefaultModelProfile(profileId, user = null) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(profileId);
  if (!row) {
    const err = new Error('未找到指定的模型配置');
    err.statusCode = 404;
    throw err;
  }
  runInTransaction((tx) => {
    tx.prepare('UPDATE llm_providers SET is_default = 0').run();
    tx.prepare('UPDATE llm_providers SET is_default = 1, is_enabled = 1, updated_at = ? WHERE profile_id = ?')
      .run(new Date().toISOString(), profileId);
  });
  appendAuditLog({ user, action: 'LLM_PROFILE_DEFAULT', resource: profileId, detail: `切换默认模型为「${row.name}」` });
  return toPublicProfile(db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(profileId));
}

export function deleteModelProfile(profileId, user = null) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM llm_providers WHERE profile_id = ?').get(profileId);
  if (!row) {
    const err = new Error('未找到要删除的模型配置');
    err.statusCode = 404;
    throw err;
  }
  runInTransaction((tx) => {
    tx.prepare('DELETE FROM llm_providers WHERE profile_id = ?').run(profileId);
    if (row.is_default) {
      const next = tx.prepare('SELECT profile_id FROM llm_providers ORDER BY updated_at DESC LIMIT 1').get();
      if (next) tx.prepare('UPDATE llm_providers SET is_default = 1 WHERE profile_id = ?').run(next.profile_id);
    }
  });
  appendAuditLog({ user, action: 'LLM_PROFILE_DELETE', resource: profileId, detail: `删除大模型配置「${row.name}」` });
  return { ok: true };
}

function resolveRuntimeCredentials(profileOrOverride) {
  let row = null;
  if (typeof profileOrOverride === 'string') {
    row = getModelProfileRow(profileOrOverride);
  } else if (profileOrOverride?.profile_id) {
    row = getModelProfileRow(profileOrOverride.profile_id);
  } else if (!profileOrOverride) {
    row = getModelProfileRow(null);
  }

  const providerType = profileOrOverride?.provider_type || row?.provider_type || 'openai_compatible';
  const baseUrlRaw = profileOrOverride?.base_url || row?.base_url || '';
  const modelName = String(profileOrOverride?.model_name || row?.model_name || '').trim();
  const temperature = Number(profileOrOverride?.temperature ?? row?.temperature ?? 0.45);
  const maxTokens = Number(profileOrOverride?.max_tokens ?? row?.max_tokens ?? 2048);
  const desensitizePii = (profileOrOverride?.desensitize_pii ?? row?.desensitize_pii ?? 1) ? true : false;
  const profileName = profileOrOverride?.name || row?.name || modelName;

  if (!baseUrlRaw || !modelName) {
    const err = new Error('尚未配置可用的 AI 大模型。请前往「系统设置 → 大模型配置」填写 Base URL、模型名称与 API Key。');
    err.statusCode = 400;
    err.code = 'LLM_NOT_CONFIGURED';
    throw err;
  }

  const baseUrl = validateBaseUrl(baseUrlRaw);
  let apiKey = '';
  const overrideKey = typeof profileOrOverride?.api_key === 'string' ? profileOrOverride.api_key.trim() : '';
  if (overrideKey && !overrideKey.includes('••••')) {
    apiKey = overrideKey;
  } else if (row?.api_key_enc) {
    apiKey = decryptSecret(row.api_key_enc);
  }

  if (!apiKey && providerType !== 'ollama') {
    const err = new Error(`模型配置「${profileName}」尚未设置 API Key，请前往「系统设置」补全密钥。`);
    err.statusCode = 400;
    err.code = 'LLM_KEY_MISSING';
    throw err;
  }

  return {
    profileId: row?.profile_id || '',
    profileName,
    providerType,
    baseUrl,
    modelName,
    apiKey: apiKey || 'ollama',
    temperature,
    maxTokens,
    desensitizePii
  };
}

export function classifyUpstreamError(status, bodyText = '', err = null) {
  if (err?.name === 'AbortError') {
    const e = new Error('已停止生成');
    e.code = 'ABORTED';
    e.statusCode = 499;
    return e;
  }
  if (err && !status) {
    const msg = String(err.message || '');
    if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) {
      const e = new Error('无法解析模型服务域名，请检查服务器网络连接与 API Base URL 是否正确');
      e.code = 'NETWORK_DNS';
      e.statusCode = 502;
      return e;
    }
    if (/ECONNREFUSED/i.test(msg)) {
      const e = new Error('连接模型服务被拒绝，请确认目标服务（或本地 Ollama）已启动且地址端口正确');
      e.code = 'NETWORK_REFUSED';
      e.statusCode = 502;
      return e;
    }
    if (/timeout|ETIMEDOUT/i.test(msg)) {
      const e = new Error('请求模型服务超时，请检查网络连通性或稍后重试');
      e.code = 'NETWORK_TIMEOUT';
      e.statusCode = 504;
      return e;
    }
    const e = new Error(`模型网络请求失败：${msg || '请检查网络连接'}`);
    e.code = 'NETWORK_ERROR';
    e.statusCode = 502;
    return e;
  }

  let providerDetail = '';
  try {
    const parsed = JSON.parse(bodyText);
    providerDetail = parsed?.error?.message || parsed?.message || '';
  } catch {
    providerDetail = String(bodyText || '').slice(0, 180);
  }

  let humanMsg = `模型接口返回异常（HTTP ${status}）`;
  let code = 'UPSTREAM_ERROR';
  if (status === 401 || status === 403) {
    humanMsg = 'API Key 无效、已过期或无权访问该模型，请在「系统设置 → 大模型配置」核对密钥';
    code = 'INVALID_API_KEY';
  } else if (status === 404) {
    humanMsg = '模型名称或接口路径不存在，请核对 Base URL（通常以 /v1 结尾）与模型名称';
    code = 'MODEL_NOT_FOUND';
  } else if (status === 429) {
    humanMsg = '模型调用频率受限或账户额度不足（HTTP 429），请稍后重试或检查模型服务商余额';
    code = 'RATE_LIMITED';
  } else if (status >= 500) {
    humanMsg = `模型服务商暂时不可用（HTTP ${status}），请稍后重试`;
    code = 'PROVIDER_UNAVAILABLE';
  }

  const e = new Error(providerDetail ? `${humanMsg}（${providerDetail.slice(0, 160)}）` : humanMsg);
  e.code = code;
  e.statusCode = status >= 400 && status < 600 ? status : 502;
  return e;
}

function buildProviderRequest(cfg, messages, { stream = false } = {}) {
  if (cfg.providerType === 'anthropic') {
    const sysText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const chatMsgs = messages.filter((m) => m.role !== 'system').map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content
    }));
    const endpoint = cfg.baseUrl.endsWith('/messages') ? cfg.baseUrl : `${cfg.baseUrl}/v1/messages`;
    return {
      url: endpoint.replace(/\/v1\/v1\/messages$/, '/v1/messages'),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: {
        model: cfg.modelName,
        max_tokens: cfg.maxTokens,
        temperature: cfg.temperature,
        ...(sysText ? { system: sysText } : {}),
        messages: chatMsgs,
        stream
      }
    };
  }

  if (cfg.providerType === 'gemini') {
    const sysText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const contents = messages.filter((m) => m.role !== 'system').map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));
    const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    const root = cfg.baseUrl.includes('/models') ? cfg.baseUrl : `${cfg.baseUrl}/v1beta/models`;
    const url = `${root.replace(/\/+$/, '')}/${encodeURIComponent(cfg.modelName)}:${action}`;
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey
      },
      body: {
        ...(sysText ? { systemInstruction: { parts: [{ text: sysText }] } } : {}),
        contents,
        generationConfig: {
          temperature: cfg.temperature,
          maxOutputTokens: cfg.maxTokens
        }
      }
    };
  }

  // OpenAI-compatible & Ollama
  const endpoint = cfg.baseUrl.endsWith('/chat/completions')
    ? cfg.baseUrl
    : `${cfg.baseUrl}/chat/completions`;
  return {
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: {
      model: cfg.modelName,
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
      messages,
      stream
    }
  };
}

function extractStreamDelta(providerType, json) {
  if (!json || typeof json !== 'object') return { text: '', usage: null };
  if (providerType === 'anthropic') {
    if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') {
      return { text: json.delta.text || '', usage: null };
    }
    return { text: '', usage: json.usage || null };
  }
  if (providerType === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || '').join('');
    return { text, usage: json.usageMetadata || null };
  }
  const choice = json.choices?.[0];
  const delta = choice?.delta?.content ?? '';
  return { text: typeof delta === 'string' ? delta : '', usage: json.usage || null };
}

function extractNonStreamText(providerType, json) {
  if (providerType === 'anthropic') {
    return (json.content || []).map((c) => c.text || '').join('').trim();
  }
  if (providerType === 'gemini') {
    return (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  }
  return String(json?.choices?.[0]?.message?.content || '').trim();
}

/**
 * Real streaming chat completion with server-side PII desensitization & live token restoration.
 */
export async function streamChatCompletion({
  profileId = null,
  messages = [],
  targetStudentUids = null,
  signal = null,
  onDelta = () => {}
}) {
  const cfg = resolveRuntimeCredentials(profileId);
  const mapping = cfg.desensitizePii ? buildPiiMapping(targetStudentUids) : [];
  let replacedCount = 0;

  const preparedMessages = messages.map((m) => {
    if (!cfg.desensitizePii || !mapping.length) return { role: m.role, content: String(m.content || '') };
    const res = desensitizeTextWithMapping(String(m.content || ''), mapping);
    replacedCount += res.replacedCount;
    return { role: m.role, content: res.sanitizedText };
  });

  const reqSpec = buildProviderRequest(cfg, preparedMessages, { stream: true });
  const timeoutCtrl = new AbortController();
  const timeoutId = setTimeout(() => timeoutCtrl.abort(), 120000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutCtrl.signal])
    : timeoutCtrl.signal;

  let resp;
  try {
    resp = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: combinedSignal
    });
  } catch (err) {
    clearTimeout(timeoutId);
    if (signal?.aborted) throw classifyUpstreamError(null, '', { name: 'AbortError' });
    throw classifyUpstreamError(null, '', err);
  }

  if (!resp.ok) {
    clearTimeout(timeoutId);
    const errText = await resp.text().catch(() => '');
    throw classifyUpstreamError(resp.status, errText);
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const restorer = createStreamRestorer(mapping);
  let fullText = '';
  let usage = null;

  try {
    // Handle providers that return non-SSE JSON even when stream=true
    if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
      const json = await resp.json();
      const raw = extractNonStreamText(cfg.providerType, json);
      const restored = cfg.desensitizePii ? restoreFromLlm(raw, mapping) : raw;
      if (restored) {
        fullText = restored;
        onDelta(restored);
      }
      return {
        text: fullText,
        model: cfg.modelName,
        providerName: cfg.profileName,
        desensitized: cfg.desensitizePii,
        replacedCount,
        usage: json.usage || null
      };
    }

    if (!resp.body) {
      throw new Error('模型服务返回了空响应流');
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        let parsed;
        try {
          parsed = JSON.parse(dataStr);
        } catch {
          continue;
        }
        if (parsed.error) {
          throw classifyUpstreamError(500, JSON.stringify(parsed));
        }
        const delta = extractStreamDelta(cfg.providerType, parsed);
        if (delta.usage) usage = delta.usage;
        if (delta.text) {
          const cleanChunk = restorer.push(delta.text);
          if (cleanChunk) {
            fullText += cleanChunk;
            onDelta(cleanChunk);
          }
        }
      }
    }

    const tail = restorer.flush();
    if (tail) {
      fullText += tail;
      onDelta(tail);
    }

    return {
      text: fullText,
      model: cfg.modelName,
      providerName: cfg.profileName,
      desensitized: cfg.desensitizePii,
      replacedCount,
      usage
    };
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORTED') {
      const tail = restorer.flush();
      if (tail) {
        fullText += tail;
        onDelta(tail);
      }
      const abortErr = classifyUpstreamError(null, '', { name: 'AbortError' });
      abortErr.partialText = fullText;
      abortErr.model = cfg.modelName;
      abortErr.providerName = cfg.profileName;
      throw abortErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Non-streaming single-turn helper (for lesson prep / communication generation).
 */
export async function completeChat({ profileId = null, systemPrompt, userPrompt, contextData = null, targetStudentUids = null }) {
  const cfg = resolveRuntimeCredentials(profileId);
  const mapping = cfg.desensitizePii ? buildPiiMapping(targetStudentUids) : [];
  let replacedCount = 0;

  let userContent = String(userPrompt || '');
  if (contextData !== null) {
    const serialized = typeof contextData === 'string' ? contextData : JSON.stringify(contextData);
    userContent = `${userContent}\n\n【客观教学统计数据】\n${serialized}`;
  }

  if (cfg.desensitizePii && mapping.length) {
    const r = desensitizeTextWithMapping(userContent, mapping);
    userContent = r.sanitizedText;
    replacedCount = r.replacedCount;
  }

  const reqSpec = buildProviderRequest(
    cfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent }
    ],
    { stream: false }
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const resp = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: controller.signal
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw classifyUpstreamError(resp.status, errText);
    }
    const json = await resp.json();
    const raw = extractNonStreamText(cfg.providerType, json);
    if (!raw) throw new Error('模型返回内容为空，请检查模型配置或稍后重试');
    const restored = cfg.desensitizePii ? restoreFromLlm(raw, mapping) : raw;
    return {
      text: restored,
      model: cfg.modelName,
      providerName: cfg.profileName,
      desensitized: cfg.desensitizePii,
      replacedCount
    };
  } catch (err) {
    if (err.code) throw err;
    throw classifyUpstreamError(null, '', err);
  } finally {
    clearTimeout(timer);
  }
}

export async function testModelConnection(payload) {
  const cfg = resolveRuntimeCredentials(payload);
  const started = Date.now();
  const reqSpec = buildProviderRequest(
    { ...cfg, maxTokens: 32, temperature: 0 },
    [{ role: 'user', content: '请仅回复：连接正常' }],
    { stream: false }
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal: controller.signal
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const classified = classifyUpstreamError(resp.status, errText);
      return { ok: false, code: classified.code, message: classified.message, latencyMs: Date.now() - started };
    }
    const json = await resp.json();
    const reply = extractNonStreamText(cfg.providerType, json);
    if (!reply) {
      return { ok: false, code: 'EMPTY_RESPONSE', message: '接口返回成功但内容为空，请核对模型名称', latencyMs: Date.now() - started };
    }
    return {
      ok: true,
      model: cfg.modelName,
      latencyMs: Date.now() - started,
      message: `连接成功（模型 ${cfg.modelName}，耗时 ${Date.now() - started}ms，返回：${reply.slice(0, 40)}）`
    };
  } catch (err) {
    const classified = err.code ? err : classifyUpstreamError(null, '', err);
    logger.warn('模型连通性测试失败', { provider: cfg.providerType, baseUrl: cfg.baseUrl, code: classified.code });
    return { ok: false, code: classified.code, message: classified.message, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverModels(payload) {
  const baseUrl = validateBaseUrl(payload.base_url);
  const providerType = payload.provider_type || 'openai_compatible';
  let apiKey = typeof payload.api_key === 'string' && !payload.api_key.includes('••••') ? payload.api_key.trim() : '';
  if (!apiKey && payload.profile_id) {
    const row = getModelProfileRow(payload.profile_id);
    if (row?.api_key_enc) apiKey = decryptSecret(row.api_key_enc);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    let url = `${baseUrl}/models`;
    const headers = {};
    if (providerType === 'gemini') {
      const root = baseUrl.includes('/models') ? baseUrl : `${baseUrl}/v1beta/models`;
      url = root;
      if (apiKey) headers['x-goog-api-key'] = apiKey;
    } else if (providerType === 'anthropic') {
      url = `${baseUrl}/v1/models`.replace(/\/v1\/v1\/models$/, '/v1/models');
      if (apiKey) headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    }

    const resp = await fetch(url, { headers, signal: controller.signal });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw classifyUpstreamError(resp.status, errText);
    }
    const json = await resp.json();
    let models = [];
    if (Array.isArray(json.data)) {
      models = json.data.map((m) => m.id).filter((id) => typeof id === 'string');
    } else if (Array.isArray(json.models)) {
      models = json.models.map((m) => String(m.name || m.id || '').replace(/^models\//, '')).filter(Boolean);
    }
    return { ok: true, models: [...new Set(models)].sort() };
  } catch (err) {
    const classified = err.code ? err : classifyUpstreamError(null, '', err);
    return { ok: false, models: [], message: classified.message };
  } finally {
    clearTimeout(timer);
  }
}
