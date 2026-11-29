# relay/ · OpenAI/Anthropic 中转站

PC 浏览器直连手机 MNN Chat 会被 CORS 拦（手机端 CORS 白名单默认只放行它自己）。这套三件把聊天页和 API 放到同一个源上，浏览器根本不触发跨域检查。

| 文件 | 作用 |
| --- | --- |
| `check.js` | 命令行体检：TCP → 端口 → `/v1/models` → 真发一次对话 |
| `serve.js` | 本机网关：托管聊天页 + 转发到手机（流式透传，保住打字机效果） |
| `index.html` | 聊天页：OpenAI/Anthropic 双协议、深浅主题、流式输出，配置只存本机 localStorage |

零依赖，Node 内置模块。

## 用法

```sh
node check.js 192.168.1.23:8080              # 先体检
node check.js 192.168.1.23:8080 <Key>        # 手机开了「启用API Key验证」时带上
node serve.js 192.168.1.23:8080              # 起网关，默认 8787 端口
node serve.js https://192.168.1.23:8443 --insecure   # 手机开了 HTTPS 入口（自签证书）时
```

浏览器打开 `http://127.0.0.1:8787`，设置里点「用本机网关」，或手动填：

- 服务商：OpenAI
- Base URL：`http://127.0.0.1:8787/v1`
- API Key：手机端「认证设置」里那串（网关原样转发）
- 模型：随便填，例如 `local`

## 手机端要求

- 模型已加载，「API 服务」开关打开
- 「服务器访问地址」点「自动获取」或「监听所有」——填 `127.0.0.1` 时只有手机自己连得上
- App 留在前台或最近任务里，Android 会挂起后台服务
- USB 连接可用 `adb forward tcp:8080 tcp:8080` 后填 `127.0.0.1:8080`；`serve.js` 会拦下这种指向电脑自己的填法并提示
