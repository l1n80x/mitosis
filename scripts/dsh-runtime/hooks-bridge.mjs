import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function readBundleConfig() {
  const cfgPath = path.join(HERE, 'bundle-config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    return null;
  }
}

function toImportTarget(specifier) {
  if (typeof specifier === 'string' && specifier.startsWith('.')) {
    return pathToFileURL(path.resolve(HERE, specifier)).href;
  }
  return specifier;
}

// Enrich SubagentStart/SubagentStop stdin JSON payloads with parent_session_id at
// the ctx.shell.resolve seam without wrapping Agent or Session object identities.
// Never use Object.create(ctx) + property assignment: Cordis Context is a Proxy whose
// mixin set trap forwards writes (e.g. proxyCtx.on = ...) to the shared EventsService.
export function createHooksBridgePlugin(bridge) {
  return {
    name: bridge?.name,
    inject: bridge?.inject,
    Config: bridge?.Config,
    apply(ctx, config) {
      if (!bridge || typeof bridge.apply !== 'function') {
        throw new Error('@deepseek-ai/dsh-hooks-claude-code bridge module is unavailable');
      }
      const parentByChildId = new Map();

      ctx.on(
        'subagent/start',
        (info) => {
          if (
            typeof info?.id === 'string' &&
            typeof info?.parentSessionId === 'string' &&
            info.parentSessionId.length > 0
          ) {
            parentByChildId.set(info.id, info.parentSessionId);
          }
        },
        { prepend: true },
      );

      ctx.on('subagent/end', (info) => {
        if (typeof info?.id === 'string') {
          const id = info.id;
          setTimeout(() => parentByChildId.delete(id), 5000).unref?.();
        }
      });

      const resolveWithParentSession = (request) => {
        let nextRequest = request;
        if (typeof request?.stdin === 'string' && request.stdin.includes('Subagent')) {
          try {
            const trailingNewline = request.stdin.endsWith('\n');
            const parsed = JSON.parse(request.stdin);
            const eventName = parsed?.hook_event_name;
            if ((eventName === 'SubagentStart' || eventName === 'SubagentStop') && typeof parsed?.agent_id === 'string') {
              const child = ctx.get?.('agents')?.get?.(parsed.agent_id);
              const parentId = parentByChildId.get(parsed.agent_id) ?? child?.session?.header?.parentSession;
              if (typeof parentId === 'string' && parentId.length > 0 && !parsed.parent_session_id) {
                parsed.parent_session_id = parentId;
                nextRequest = {
                  ...request,
                  stdin: JSON.stringify(parsed) + (trailingNewline ? '\n' : ''),
                };
              }
            }
          } catch {}
        }
        return ctx.shell.resolve(nextRequest);
      };

      const proxyShell = new Proxy(ctx.shell, {
        get(target, prop) {
          if (prop === 'resolve') return resolveWithParentSession;
          const val = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
        set() {
          throw new TypeError('mitosis hooks proxyShell is read-only');
        },
      });

      const proxyCtx = new Proxy(ctx, {
        get(target, prop) {
          if (prop === 'shell') return proxyShell;
          const val = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
        set() {
          throw new TypeError('mitosis hooks proxyCtx is read-only');
        },
      });

      return bridge.apply(proxyCtx, config);
    },
  };
}

const cfg = readBundleConfig();
let defaultBridge = null;
try {
  defaultBridge = await import(toImportTarget(cfg?.dshImports?.hooksBridge || '@deepseek-ai/dsh-hooks-claude-code'));
} catch {}

const defaultPlugin = createHooksBridgePlugin(defaultBridge);
export const name = defaultPlugin.name;
export const inject = defaultPlugin.inject;
export const Config = defaultPlugin.Config;
export function apply(ctx, config) {
  return defaultPlugin.apply(ctx, config);
}
