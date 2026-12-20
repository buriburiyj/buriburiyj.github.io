/* Cloudflare Pages advanced-mode Worker for yjun-free-ai.pages.dev
 * /api/* 요청을 기존 free-ai-notify Worker로 프록시한다 (POST /api/subscribe, POST /api/sponsor-inquiry 등).
 * 그 외 모든 요청은 기존처럼 정적 자산(env.ASSETS)으로 보낸다.
 */
const API_ORIGIN = "https://free-ai-notify.buriburiyejun.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const rest = url.pathname.replace(/^\/api/, "") || "/";
      const target = new URL(rest, API_ORIGIN);
      target.search = url.search;
      const headers = new Headers(request.headers);
      headers.delete("host");
      const init = { method: request.method, headers, redirect: "manual" };
      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = await request.arrayBuffer();
      }
      const res = await fetch(target.toString(), init);
      const out = new Response(res.body, res);
      out.headers.set("Cache-Control", "no-store");
      return out;
    }
    return env.ASSETS.fetch(request);
  }
};
