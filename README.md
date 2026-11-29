# dsh-mnn-chat

把手机上 [MNN Chat](https://github.com/alibaba/MNN)（MnnLlmChat，端侧大模型 App）的 OpenAI 兼容 API 接到电脑上。一套仓库，两件工具：

| 组件 | 是什么 | 给谁用 |
| --- | --- | --- |
| [`relay/`](./relay) | **OpenAI/Anthropic 中转站**：本机网关 + 聊天网页 + 命令行体检，在浏览器里直接和手机上的端侧模型对话 | 所有 MNN Chat 用户 |
| 仓库根目录 | **DSH provider 插件**：把同一服务注册成 DSH（DeepSeek Harness）的 LLM provider，带悬浮设置面板 | DSH 用户 |

```
电脑（浏览器 / DSH） ── OpenAI 兼容 /v1/chat/completions (SSE) ──▶ 手机 MNN Chat（端侧模型）
```

零依赖，全部 Node 内置模块，要求 Node ≥ 22。

## 快速开始（relay/）

1. 手机 MNN Chat 里加载模型、打开「API 服务」，记下显示的地址（形如 `192.168.1.23:8080`）
2. 体检：

   ```sh
   node relay/check.js 192.168.1.23:8080
   ```

3. 起网关，浏览器打开 <http://127.0.0.1:8787>：

   ```sh
   node relay/serve.js 192.168.1.23:8080
   ```

聊天页设置里点「用本机网关」，或手动填：Base URL `http://127.0.0.1:8787/v1`，API Key 填手机端「认证设置」那串。详见 [relay/README.md](./relay/README.md)。

## 装进 DSH（根目录插件）

```sh
dsh plugin --profile <你的profile> add link:<本目录>
```

然后把下面这段写进 profile 配置（本仓库的 [cordis.patch.yml](./cordis.patch.yml) 就是现成模板）：

```yaml
- id: mnn-chat
  name: dsh-mnn-chat
  config:
    baseURL: http://192.168.1.23:8080   # 手机端地址；http://ip:port、…/、…/v1 都识别
    displayName: MNN Chat（手机端）
    models:                             # 离线兜底名单；服务端此刻提供的会自动出现
      - Qwen3-4B
    contextWindow: 32768
    maxTokens: 8192
    # apiKeyEnv: MNN_CHAT_API_KEY       # 服务端开了 Key 验证才需要
```

### 常用配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `baseURL` | `http://127.0.0.1:8080` | 手机端地址 |
| `models` | 必填 | 离线兜底名单；模型 id 必须与服务端一致 |
| `apiKeyEnv` / `apiKey` | 无 | 密钥；推荐走凭据库（`apiKeyEnv`），明文 `apiKey` 仅调试用 |
| `contextWindow` / `maxTokens` | 32768 / 8192 | 端侧模型别报大——报大会被服务端截断 |
| `pathStyle` | `auto` | `/v1` 路径 404 时自动回退 |
| `systemPrompt` | 无 | 给这条路由插一段专属系统提示词，保存即生效 |
| `includeUsage` | `false` | **保持 false**：MNN 的 `stream_options` 会让服务端挂死 |

装好后对话页有「● MNN」按钮（设置 → 模型页底部也有入口），悬浮面板可改连接/密钥/模型显示名/参数/系统提示词，一键连通性测试能分清「HTTP 服务在」和「模型能出字」；诊断端点 `GET /dsh-mnn-chat/probe`。

## 排障

| 现象 / 失败码 | 处理 |
| --- | --- |
| `TRANSPORT` 连不上 | 手机 API 服务没开、App 被 Android 挂起或 IP 变了——App 拉回前台，跑 `node tools/probe.mjs <地址>` |
| `/v1/models` 返回 406 | 自定义 `headers` 别覆盖 `accept`（探测与对话 MNN 要求两套头，插件已按用途分开） |
| `AUTH`（401/403） | 服务端要 Key，写入凭据库并配 `apiKeyEnv` |
| `MISSING_CREDENTIAL` | 配了 `apiKeyEnv` 但凭据库里没有这个名字，补上即可（热生效） |
| `UNKNOWN_MODEL` | 配置的 `models` 和服务端 `/v1/models` 两边都没有这个 id |
| `EMPTY_RESPONSE` | 模型可能被卸载或显存不足，重新加载模型 |
| 长期无响应最后断开 | `includeUsage` 保持 `false` |
| `STREAM_IDLE_TIMEOUT` | 模型太大/发热降频/掉线，调大 `streamIdleTimeoutMs` 或换小模型 |
| `NOT_FOUND` | `baseURL` 填到 `/v1`，或 `pathStyle: bare` |
| 回复被截断 | `contextWindow` 报大了，改成端侧模型真实窗口 |

## 自测

```sh
node --test test/adapter.test.mjs test/probe.test.mjs test/client.test.mjs   # 81 用例，约 5 秒
node tools/probe.mjs http://192.168.1.23:8080 --key YOUR-API-KEY                # 真机体检
node tools/live-check.mjs http://192.168.1.23:8080 --key YOUR-API-KEY           # 不启动 DSH 直接打真机
```

## 协议

[MIT](./LICENSE)。

感谢 [alibaba/MNN](https://github.com/alibaba/MNN) 开源的 MNN Chat——端侧模型与 API 服务都是它提供的，本项目只做了电脑这一侧的接线。
