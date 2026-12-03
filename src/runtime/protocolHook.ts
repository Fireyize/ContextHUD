import fs from "node:fs";

import { VIRTUAL_ROUTES } from "../shared/contract.js";

export type ProtocolHandler = (request: Request) => Promise<Response> | Response;

export interface ProtocolLike {
  handle(scheme: string, handler: ProtocolHandler): void;
}

export interface ProtocolHookOptions {
  readonly uiScriptPath: string;
  readonly schemes?: readonly string[];
  readonly onError?: (error: unknown) => void;
}

const DEFAULT_SCHEMES = ["t3code", "t3code-dev"] as const;

export function injectUiScriptIntoHtml(html: string, scheme: string): string {
  const scriptSrc = `${scheme}://app${VIRTUAL_ROUTES.uiScript}`;
  if (html.includes(scriptSrc)) return html;

  const tag = `<script defer src="${scriptSrc}"></script>`;

  // Inject before T3 Code's <script type="module"> in <head> so defer execution order
  // runs ContextHUD's passive WebSocket observer before T3 opens initial sockets.
  const moduleScriptMatch = /<script\b[^>]*\btype=["']module["']/i.exec(html);
  if (moduleScriptMatch) {
    const idx = moduleScriptMatch.index;
    return `${html.slice(0, idx)}${tag}\n    ${html.slice(idx)}`;
  }

  const headCloseMatch = /<\/head>/i.exec(html);
  if (headCloseMatch) {
    const idx = headCloseMatch.index;
    return `${html.slice(0, idx)}${tag}\n${html.slice(idx)}`;
  }

  const bodyClose = html.lastIndexOf("</body>");
  if (bodyClose !== -1) {
    return `${html.slice(0, bodyClose)}${tag}\n${html.slice(bodyClose)}`;
  }
  return `${html}\n${tag}`;
}

export function serveUiScript(uiScriptPath: string): Response {
  try {
    const code = fs.readFileSync(uiScriptPath, "utf8");
    return new Response(code, {
      status: 200,
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch {
    return new Response("/* ContextHUD UI script not found */", {
      status: 404,
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
}

export function installProtocolHook(
  protocol: ProtocolLike,
  options: ProtocolHookOptions,
): void {
  const targetSchemes = new Set(options.schemes ?? DEFAULT_SCHEMES);
  const originalHandle = protocol.handle.bind(protocol);

  protocol.handle = (scheme: string, handler: ProtocolHandler): void => {
    if (!targetSchemes.has(scheme)) {
      originalHandle(scheme, handler);
      return;
    }

    originalHandle(scheme, async (request: Request): Promise<Response> => {
      try {
        const url = new URL(request.url);
        if (request.method === "GET" && url.host === "app" && url.pathname === VIRTUAL_ROUTES.uiScript) {
          return serveUiScript(options.uiScriptPath);
        }
      } catch (error) {
        options.onError?.(error);
      }

      const response = await handler(request);
      if (request.method !== "GET" || response.status !== 200) return response;

      const contentType = response.headers.get("content-type") ?? "";
      if (!/text\/html/i.test(contentType)) return response;

      try {
        const html = await response.text();
        const patched = injectUiScriptIntoHtml(html, scheme);
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        return new Response(patched, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch (error) {
        options.onError?.(error);
        return response;
      }
    });
  };
}
