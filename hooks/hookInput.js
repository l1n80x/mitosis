'use strict';

const { StringDecoder } = require('node:string_decoder');

const DEFAULT_MAX_STDIN = 1024 * 1024;
const MAX_ALLOWED_STDIN = 16 * 1024 * 1024;
const LIFECYCLE_IDLE_TIMEOUT_MS = 500;
const TOOL_IDLE_TIMEOUT_MS = 1500;
const DEFAULT_STDIN_IDLE_TIMEOUT_MS = LIFECYCLE_IDLE_TIMEOUT_MS;
const MAX_TIMER_MS = 2 ** 31 - 1;

function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : String(text || '');
}

function isCompleteJsonObject(text) {
  try {
    const parsed = JSON.parse(stripBom(text));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function resolvePositiveBytes(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) return fallback;
  return Math.min(n, MAX_ALLOWED_STDIN);
}

function resolveTimeoutMs(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (text === '') return fallback;
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 0) return fallback;
  return Math.min(n, MAX_TIMER_MS);
}

function readStdinRaw(stream = process.stdin, options = {}) {
  const maxBytes = resolvePositiveBytes(
    options.maxBytes ?? options.maxStdin ?? process.env.MITOSIS_HOOK_MAX_STDIN_BYTES,
    DEFAULT_MAX_STDIN,
  );
  const idleTimeoutMs = resolveTimeoutMs(
    options.idleTimeoutMs ?? process.env.MITOSIS_HOOK_STDIN_IDLE_MS,
    DEFAULT_STDIN_IDLE_TIMEOUT_MS,
  );
  const totalTimeoutMs = options.totalTimeoutMs !== undefined
    ? resolveTimeoutMs(options.totalTimeoutMs, 0)
    : (idleTimeoutMs > 0 ? Math.min(MAX_TIMER_MS, Math.max(idleTimeoutMs * 4, 2000)) : 0);

  const decoder = new StringDecoder('utf8');
  let raw = '';
  let acceptedBytes = 0;
  let truncated = options.truncated === true;

  return new Promise((resolve) => {
    let settled = false;
    let idleTimer = null;
    let totalTimer = null;

    const clearTimers = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      idleTimer = null;
      totalTimer = null;
    };

    const detach = (releaseHandle) => {
      clearTimers();
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.removeListener('close', onClose);
      if (releaseHandle) {
        if (typeof stream.pause === 'function') stream.pause();
        if (typeof stream.unref === 'function') stream.unref();
      }
    };

    // Keep fallback timers ref'd (#790): on Windows a stuck ref'd stdin pipe can
    // starve an unref'd timer, whereas detach() clears both timers immediately on
    // EOF/close/error so normal fast-path exits pay zero extra latency.
    const armIdleTimer = () => {
      if (!(idleTimeoutMs > 0)) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(onTimeout, idleTimeoutMs);
    };

    const onData = (chunk) => {
      armIdleTimer();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = Math.max(0, maxBytes - acceptedBytes);
      const accepted = buf.subarray(0, remaining);
      if (accepted.length > 0) {
        raw += decoder.write(accepted);
        acceptedBytes += accepted.length;
      }
      if (accepted.length < buf.length) truncated = true;
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      detach(false);
      if (!truncated) raw += decoder.end();
      resolve({ raw: stripBom(raw), truncated });
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      detach(true);
      resolve({ raw: stripBom(raw), truncated: true });
    };

    const onClose = () => {
      if (settled) return;
      if (stream.readableEnded) {
        onEnd();
        return;
      }
      settled = true;
      detach(true);
      resolve({ raw: stripBom(raw), truncated: true });
    };

    function onTimeout() {
      if (settled) return;
      settled = true;
      detach(true);
      if (!truncated) {
        const pending = stripBom(raw + decoder.end());
        if (isCompleteJsonObject(pending)) {
          resolve({ raw: pending, truncated: false });
          return;
        }
        resolve({ raw: pending, truncated: true });
        return;
      }
      resolve({ raw: stripBom(raw), truncated: true });
    }

    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.once('close', onClose);
    armIdleTimer();
    if (totalTimeoutMs > 0) {
      totalTimer = setTimeout(onTimeout, totalTimeoutMs);
    }
  });
}

async function readHookJson(stream = process.stdin, options = {}) {
  const { raw, truncated } = await readStdinRaw(stream, options);
  if (!raw || !raw.trim()) return { data: {}, raw, truncated, parseError: false };
  try {
    const parsed = JSON.parse(raw);
    return {
      data: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {},
      raw,
      truncated,
      parseError: false,
    };
  } catch {
    return { data: {}, raw, truncated, parseError: true };
  }
}

module.exports = {
  DEFAULT_MAX_STDIN,
  DEFAULT_STDIN_IDLE_TIMEOUT_MS,
  LIFECYCLE_IDLE_TIMEOUT_MS,
  TOOL_IDLE_TIMEOUT_MS,
  isCompleteJsonObject,
  readHookJson,
  readStdinRaw,
  stripBom,
};
