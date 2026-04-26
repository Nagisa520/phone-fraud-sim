# 电话对话诈骗识别模拟

前后端分离：React + Vite 前端，FastAPI 后端；每轮发送后把**完整对话历史** POST 到后端，由后端调用本地 OpenAI-compatible 模型做诈骗识别。

## 完整目录结构

```
phone-fraud-sim/
├── README.md
├── backend/
│   ├── config.py          # OPENAI_BASE_URL、MODEL_NAME 等可配置项
│   ├── main.py            # FastAPI、路由、build_* / fraud_classify_local
│   └── requirements.txt
└── frontend/
    ├── index.html
    ├── package.json
    ├── vite.config.js     # 开发代理 /api -> 后端
    └── src/
        ├── main.jsx
        ├── App.jsx
        └── index.css
```

## 环境说明

- **本地模型服务**：默认 `http://127.0.0.1:8000/v1`（与 `config.py` 中 `OPENAI_BASE_URL` 一致）。
- **FastAPI 后端**：默认 `http://127.0.0.1:8080`，避免与模型端口 `8000` 冲突。
- **前端开发服务器**：`http://127.0.0.1:5173`，通过 Vite 将 `/api` 代理到 `8080`。
- **同一端口打开「完整网页」**：在 `frontend` 目录执行 `npm run build` 生成 `frontend/dist` 后，重启后端，浏览器访问 **`http://127.0.0.1:8080/`** 即为对话模拟界面（静态页面 + `/api` 同源，无需再开 5173）。若尚未构建，访问 `/` 会看到** HTML 说明页**（不是 JSON）。

## 后端安装与启动

```bash
cd phone-fraud-sim/backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python main.py
```

也可：

```bash
uvicorn main:app --host 0.0.0.0 --port 8080
```

### 环境变量（可选）

| 变量 | 含义 | 默认 |
|------|------|------|
| `OPENAI_API_KEY` | API Key | `0` |
| `OPENAI_BASE_URL` | 本地兼容服务 Base URL | `http://127.0.0.1:8000/v1` |
| `MODEL_NAME` | 模型名 | `models/Qwen2-1___5B-Instruct_ft_0822_1_merged` |
| `API_HOST` | 监听地址 | `0.0.0.0` |
| `API_PORT` | 监听端口 | `8080` |

## 前端安装与启动

```bash
cd phone-fraud-sim/frontend
npm install
npm run dev
```

浏览器打开终端里提示的本地地址（一般为 `http://127.0.0.1:5173`）。

## API 说明

### `POST /api/detect`

请求体：

```json
{
  "history": [
    { "speaker": "A", "text": "你好" },
    { "speaker": "B", "text": "你是谁" }
  ]
}
```

响应体（字段统一）：

- `is_fraud`：布尔
- `raw_output`：模型原始输出
- `full_dialog`：拼接后的完整对话文本
- `parse_error`：仅当 JSON 解析异常或结构不符合预期时可能出现

### `POST /api/reset`

返回：`{"ok": true, "message": "reset acknowledged"}`（对话历史由前端维护，此接口便于扩展）。

### `GET /api/health`

健康检查：`{"status": "ok"}`。

## 常见报错排查

1. **`调用本地模型失败` / Connection refused**  
   - 确认本地 OpenAI-compatible 服务已启动，且地址与 `backend/config.py`（或环境变量 `OPENAI_BASE_URL`）一致。  
   - 注意模型在 **8000**，后端在 **8080**，不要混用。

2. **前端 `Failed to fetch` / 网络错误**  
   - 开发环境：先启动后端 `8080`，再 `npm run dev`。  
   - 确认 `vite.config.js` 里 `proxy["/api"].target` 与后端端口一致。

3. **422 Unprocessable Entity**  
   - 请求体必须是 JSON，且 `history` 为数组，每项含 `speaker`、`text` 字符串。

4. **识别结果一直为 `false` 且带 `parse_error`**  
   - 模型未按约定输出纯 JSON；可查看页面上「模型原始输出」与状态区 `raw_output` 调试。  
   - 可适当调整 prompt 或微调模型输出格式。

5. **端口被占用**  
   - 修改 `API_PORT` 或 `vite.config.js` 中 `server.port` / `proxy.target` 保持一致。

6. **CORS**  
   - 后端已开启允许任意源；若自行部署到不同域名，可按需收紧 `allow_origins`。

7. **`npm install` 报 EPERM，路径含 `D:\nodejs\node_cache`**  
   - 本项目已在 `frontend/.npmrc` 中把缓存指到 **`frontend/.npm-cache`**（与系统盘 D 盘全局缓存分离）。请在 **`frontend`** 目录重新执行：  
     `npm install`  
   - 若仍失败：用**资源管理器**删除 `frontend/node_modules` 与 `frontend/.npm-cache` 后重试；或将 Node 安装到你有完全写权限的位置。  
   - 仍不行时：以**管理员**打开 PowerShell 执行一次 `npm install`，或在杀毒软件里为 **`D:\nodejs`** 或项目目录添加排除项。

## 生产构建（简要）

```bash
cd frontend && npm run build
```

静态文件需自行用 Nginx 等托管，并把 `/api` 反代到 FastAPI；或把 `OPENAI_*` 仅留在服务端，前端直连同源 API。
