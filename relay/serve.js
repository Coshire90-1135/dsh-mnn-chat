#!/usr/bin/env node
/*
 * OpenAI/Anthropic中转站 · 本机网关：托管页面 + 转发到手机的 MNN Chat API
 *
 * 为什么需要它：
 *   浏览器不允许网页跨域调用 http://手机IP:8080（CORS）。
 *   MNN Chat 的「启用CORS」允许来源默认只写了手机自己的 IP，浏览器直连会被拦。
 *   这个脚本把页面和 API 放在同一个源上，浏览器根本不会触发跨域检查。
 *
 * 用法：
 *   node serve.js <手机IP[:端口]> [--insecure] [--port 8787]
 *   node serve.js 192.168.1.23:8080
 *   node serve.js https://192.168.1.23:8080 --insecure
 *
 * 之后浏览器打开 http://127.0.0.1:8787
 * 设置里 Base URL 填 http://127.0.0.1:8787/v1，API Key 填手机端那串
 */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Readable } = require("node:stream");

const INDEX = path.join(__dirname, "index.html");
const DEFAULT_PHONE_PORT = 8080;
const DEFAULT_LOCAL_PORT = 8787;

// 转发时应丢弃的请求头
const DROP_REQ_HEADERS = new Set([
  "host", "connection", "keep-alive", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
  // 让上游返回明文，便于透传（否则 content-encoding 会与实际内容不符）
  "accept-encoding",
  // 由本机代理重新声明来源。
  // 关键：把 Origin 摘掉，手机端的 CORS 白名单就不会参与判断
  // （绝大多数实现只在收到 Origin 时才附加 CORS 响应头，不会因此拒绝请求）
  "origin", "referer"
]);

const DROP_RES_HEADERS = new Set([
  "connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length"
]);

/** 宽松解析目标：支持 1.2.3.4、1.2.3.4:8080、http://…、https://… */
function parseTarget(input, defaultPort) {
  let s = String(input).trim();
  let scheme = "http";
  const m = s.match(/^(https?):\/\//i);
  if (m) { scheme = m[1].toLowerCase(); s = s.slice(m[0].length); }
  s = s.replace(/\/+$/, "").replace(/\/v1$/i, "");
  let host = s;
  let port = defaultPort;
  const idx = s.lastIndexOf(":");
  if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) {
    host = s.slice(0, idx);
    port = Number(s.slice(idx + 1));
  }
  return { scheme, host, port };
}

function start(opts) {
  const target = opts.target;            // 形如 http://192.168.1.23:8080
  const localPort = Number(opts.localPort || DEFAULT_LOCAL_PORT);
  const host = opts.host || "0.0.0.0";
  const targetUrl = new URL(target);
  const upstreamHost = targetUrl.hostname + ":" +
    (targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80));

  const server = http.createServer(async (req, res) => {
    if (req.url === "/__health") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, target: target }));
      return;
    }

    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      fs.readFile(INDEX, (err, buf) => {
        if (err) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("读取 index.html 失败: " + err.message);
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(buf);
      });
      return;
    }

    let body;
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      body = Buffer.concat(chunks);
    } catch (e) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("读取请求体失败: " + e.message);
      return;
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP_REQ_HEADERS.has(k.toLowerCase())) continue;
      headers[k] = v;
    }
    headers["host"] = upstreamHost;
    // 明确要求不压缩：SSE 走一层 gzip 解压只会平添延迟，
    // 而且能让 content-encoding/content-length 的透传逻辑保持简单
    headers["accept-encoding"] = "identity";

    const ac = new AbortController();
    // 客户端断开时同步中止上游请求，避免手机端继续空转生成
    req.on("aborted", () => ac.abort());

    let upstream;
    try {
      upstream = await fetch(target + req.url, {
        method: req.method,
        headers: headers,
        body: (req.method === "GET" || req.method === "HEAD" || !body.length) ? undefined : body,
        signal: ac.signal,
        redirect: "manual"
      });
    } catch (e) {
      const tls = /certificate|self[- ]signed|SSL|TLS/i.test(e.message || "");
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        error: {
          message: "无法连接手机上的 MNN Chat API (" + target + ")。\n" +
            (tls
              ? "看起来是自签名证书被拒绝。手机端若开了「Use HTTPS URL for clients」，\n" +
                "请加上 --insecure 参数重跑，或直接在手机上关掉那个开关。\n"
              : "请依次确认：\n" +
                "  1) 手机与电脑在同一 Wi-Fi，路由器没开 AP 隔离；\n" +
                "  2) 手机上已开启「API 服务」且模型已加载；\n" +
                "  3) 「服务器访问地址」点过「自动获取」或「监听所有」，而不是 127.0.0.1；\n" +
                "  4) 端口号一致（手机上是 " + (targetUrl.port || "?") + "）。\n") +
            "原始错误：" + e.message
        }
      }));
      return;
    }

    const outHeaders = {};
    upstream.headers.forEach((v, k) => {
      if (DROP_RES_HEADERS.has(k.toLowerCase())) return;
      outHeaders[k] = v;
    });
    outHeaders["Access-Control-Allow-Origin"] = "*";
    outHeaders["Access-Control-Allow-Headers"] = "*";
    outHeaders["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
    outHeaders["X-Accel-Buffering"] = "no";

    if (req.method === "OPTIONS") {
      res.writeHead(204, outHeaders);
      res.end();
      return;
    }

    res.writeHead(upstream.status, outHeaders);
    if (res.socket) res.socket.setNoDelay(true); // 关掉 Nagle，保证流式逐块送达

    if (!upstream.body) { res.end(); return; }

    // 关键：流式透传，绝不缓冲整个响应，否则就没有打字机效果了
    const rs = Readable.fromWeb(upstream.body);
    rs.on("error", () => { try { res.end(); } catch (e) { /* 已断开 */ } });
    res.on("close", () => { try { rs.destroy(); } catch (e) { /* ignore */ } });
    rs.pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(localPort, host, () => resolve(server));
  });
}

function localAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === "IPv4" && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const insecure = argv.includes("--insecure");
  let localPort = DEFAULT_LOCAL_PORT;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--insecure") continue;
    if (argv[i] === "--port" || argv[i] === "-p") { localPort = Number(argv[++i]) || DEFAULT_LOCAL_PORT; continue; }
    if (argv[i].startsWith("--")) continue;
    pos.push(argv[i]);
  }

  if (!pos.length) {
    console.log("用法: node serve.js <手机IP[:端口]> [--insecure] [--port 8787]");
    console.log("例如: node serve.js 192.168.1.23:8080");
    console.log("\n手机 IP 和端口在 MNN Chat「API服务设置」界面上能看到。");
    process.exit(1);
  }

  if (insecure) {
    // 手机端开了「Use HTTPS URL for clients」时会用自签名证书，Node 默认拒绝
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }

  const t = parseTarget(pos[0], DEFAULT_PHONE_PORT);
  const target = t.scheme + "://" + t.host + ":" + t.port;
  if (t.host === "127.0.0.1" || t.host === "localhost") {
    console.error("\n⚠ 目标填的是 " + t.host + "，这指向电脑自己，不是手机。");
    console.error("  请在 MNN Chat 里点「自动获取」，然后用它显示的局域网 IP。\n");
    process.exit(1);
  }

  start({ target, localPort })
    .then(() => {
      const base = "http://127.0.0.1:" + localPort;
      console.log("\n  OpenAI/Anthropic中转站 · 网关已启动");
      console.log("  ─────────────────────────────────────────────");
      console.log("  转发目标 : " + target + (insecure ? "  (已忽略证书校验)" : ""));
      console.log("  本机访问 : " + base);
      for (const ip of localAddresses()) console.log("  局域网   : http://" + ip + ":" + localPort);
      console.log("\n  用浏览器打开 " + base + "，然后在设置里点「用本机网关」，或手动填：");
      console.log("    服务商   : OpenAI");
      console.log("    Base URL : " + base + "/v1");
      console.log("    API Key  : 手机端「认证设置」里那串（本网关会原样转发）");
      console.log("    模型     : 随便填，例如 local");
      console.log("\n  Ctrl+C 退出\n");
    })
    .catch((e) => {
      console.error("启动失败: " + e.message);
      if (e.code === "EADDRINUSE") console.error("端口 " + localPort + " 被占用了，换一个：--port 8888");
      process.exit(1);
    });
}

module.exports = { start, parseTarget };
