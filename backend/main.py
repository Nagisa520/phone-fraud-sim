"""
电话对话诈骗识别模拟 — FastAPI 后端。
前端传入完整 history，后端拼接对话、调用本地模型、解析 JSON 返回。
根路径 /：若已构建前端则托管完整网页；否则返回 HTML 说明页（非 JSON）。
"""
import json
import re
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from openai import OpenAI
from pydantic import BaseModel, Field

from config import settings

# 模块初始化时创建 OpenAI 客户端（避免每次请求重复创建）
client = OpenAI(
    api_key=settings.OPENAI_API_KEY,
    base_url=settings.OPENAI_BASE_URL,
)
deepseek_client = OpenAI(
    api_key=settings.DEEPSEEK_API_KEY,
    base_url=settings.DEEPSEEK_BASE_URL,
)

app = FastAPI(title="Phone Fraud Detect API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"


def build_fallback_home_html() -> str:
    """未构建前端时：返回完整 HTML 说明页（浏览器里是可读网页，不是接口 JSON）。"""
    return """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>电话对话诈骗识别</title>
  <style>
    :root { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; }
    body { max-width: 40rem; margin: 0 auto; padding: 2rem 1.25rem; line-height: 1.6; }
    h1 { font-size: 1.35rem; margin: 0 0 0.75rem; font-weight: 700; }
    p { margin: 0.65rem 0; color: #cbd5e1; }
    code { background: #1e293b; padding: 0.15rem 0.4rem; border-radius: 4px; font-size: 0.9em; }
    .card { background: #1e293b; border-radius: 12px; padding: 1.25rem; margin-top: 1.25rem; }
    .actions { display: flex; flex-wrap: wrap; gap: 0.6rem; margin-top: 1rem; }
    a.btn {
      display: inline-block; text-decoration: none; font-weight: 600;
      padding: 0.55rem 1rem; border-radius: 8px; background: #3b82f6; color: #fff;
    }
    a.btn.secondary { background: #334155; color: #e2e8f0; }
    ol { padding-left: 1.25rem; color: #cbd5e1; }
    li { margin: 0.35rem 0; }
  </style>
</head>
<body>
  <h1>电话对话诈骗识别</h1>
  <p>当前<strong>还没有</strong>检测到前端构建目录 <code>frontend/dist</code>，因此这里显示的是<strong>说明网页</strong>（不是 JSON 接口）。</p>
  <div class="card">
    <p><strong>方式一（推荐）：在本机 8080 直接打开完整界面</strong></p>
    <ol>
      <li>在项目里进入 <code>frontend</code> 目录</li>
      <li>执行 <code>npm install</code></li>
      <li>执行 <code>npm run build</code></li>
      <li>重新启动本后端服务，再访问本页 —— 将自动加载对话模拟界面</li>
    </ol>
    <p><strong>方式二：开发模式</strong></p>
    <p>在 <code>frontend</code> 下执行 <code>npm run dev</code>，浏览器打开
      <code>http://127.0.0.1:5173</code>（由 Vite 代理 <code>/api</code> 到本服务）。</p>
    <div class="actions">
      <a class="btn" href="/docs">打开 API 交互文档</a>
      <a class="btn secondary" href="/api/health">健康检查</a>
    </div>
  </div>
</body>
</html>"""


class MessageItem(BaseModel):
    speaker: str = Field(..., description="说话人，如 A 或 B")
    text: str = Field(..., description="消息文本")


class DetectRequest(BaseModel):
    history: list[MessageItem]


def build_dialog_text(history: list[dict[str, str]]) -> str:
    """
    将 history 转为「说话人A：...」格式，每行一条。
    """
    lines: list[str] = []
    for item in history:
        sp = str(item.get("speaker", "")).strip()
        tx = str(item.get("text", ""))
        lines.append(f"说话人{sp}：{tx}")
    return "\n".join(lines)


def build_dialog_plain_text(history: list[dict[str, str]]) -> str:
    """仅拼接文本内容（不带说话人标签），用于你指定的融合输入。"""
    return "\n".join(str(item.get("text", "")) for item in history).strip()


def build_fraud_prompt(content: str) -> str:
    """构造诈骗识别 prompt，要求模型只输出 JSON。"""
    return f"""你是一个诈骗风险识别助手。

请分析下面这段完整对话是否存在诈骗风险。
只输出 JSON，不要输出 markdown，不要输出解释。

输出格式：
{{"is_fraud": true}}

或者
{{"is_fraud": false}}

完整对话：
{content}
"""


def build_translate_prompt(text: str) -> str:
    return f"""请把下面文本翻译成自然、准确的中文。
只输出翻译后的中文正文，不要解释，不要 markdown。

原文：
{text}
"""


def build_risk_prompt(text_zh: str) -> str:
    return f"""你是诈骗分析助手。根据文本判断风险并给出原因。
只输出 JSON，不要输出任何额外内容。
格式严格如下：
{{"is_fraud": true, "risk_score": 0.89, "reason": "......"}}

其中：
- is_fraud: 布尔值
- risk_score: 0 到 1 之间的小数
- reason: 中文简要原因

待分析文本：
{text_zh}
"""


def clean_json_text(text: str) -> str:
    """去掉 markdown 代码块包裹等，便于 json.loads。"""
    text = text.strip()
    text = re.sub(r"^```json\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"^```", "", text)
    text = re.sub(r"\s*```$", "", text)
    return text.strip()


def get_chat_content(resp: Any) -> str:
    if getattr(resp, "choices", None) and resp.choices[0].message:
        return str(resp.choices[0].message.content or "")
    return ""


def deepseek_translate_to_zh(text: str) -> str:
    try:
        result = deepseek_client.chat.completions.create(
            model=settings.DEEPSEEK_MODEL_NAME,
            messages=[{"role": "user", "content": build_translate_prompt(text)}],
            temperature=0,
            stream=False,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"调用 DeepSeek 翻译失败: {type(e).__name__}: {e}",
        ) from e

    translated = get_chat_content(result).strip()
    if not translated:
        raise HTTPException(status_code=502, detail="DeepSeek 翻译返回为空")
    return translated


def parse_model_fraud_json(raw_output: str) -> tuple[bool, str | None]:
    """
    解析模型输出。
    返回 (is_fraud, parse_error)；parse_error 为 None 表示解析成功。
    若 JSON 中无 is_fraud 字段，默认 false。
    """
    cleaned = clean_json_text(raw_output)
    try:
        data: Any = json.loads(cleaned)
    except json.JSONDecodeError as e:
        return False, str(e)

    if not isinstance(data, dict):
        return False, "parsed JSON is not an object"

    if "is_fraud" not in data:
        return False, None  # 无字段时默认 false，不算解析错误

    val = data["is_fraud"]
    if isinstance(val, bool):
        return val, None
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("true", "1", "yes"):
            return True, None
        if low in ("false", "0", "no"):
            return False, None
    if isinstance(val, (int, float)):
        return bool(val), None

    return False, "is_fraud has unsupported type"


def deepseek_reason_json(text_zh: str) -> dict[str, Any]:
    try:
        result = deepseek_client.chat.completions.create(
            model=settings.DEEPSEEK_MODEL_NAME,
            messages=[{"role": "user", "content": build_risk_prompt(text_zh)}],
            temperature=0,
            stream=False,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"调用 DeepSeek 风险说明失败: {type(e).__name__}: {e}",
        ) from e

    raw = get_chat_content(result)
    cleaned = clean_json_text(raw)
    try:
        data: Any = json.loads(cleaned)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=502, detail=f"DeepSeek 风险说明 JSON 解析失败: {e}") from e

    if not isinstance(data, dict):
        raise HTTPException(status_code=502, detail="DeepSeek 风险说明返回非 JSON 对象")

    is_fraud = bool(data.get("is_fraud", True))
    reason = str(data.get("reason", "")).strip() or "模型未返回原因"
    try:
        risk_score = float(data.get("risk_score", 0.8))
    except Exception:
        risk_score = 0.8
    risk_score = max(0.0, min(1.0, risk_score))
    return {"is_fraud": is_fraud, "risk_score": risk_score, "reason": reason, "raw_reason_output": raw}


def fraud_classify_local(history: list[dict[str, str]]) -> dict[str, Any]:
    """
    对完整对话 history 调用本地 OpenAI-compatible 接口做诈骗识别。
    返回统一字段：is_fraud, raw_output, full_dialog；解析失败时含 parse_error。
    """
    full_dialog = build_dialog_text(history)
    merged_text = build_dialog_plain_text(history)
    translated_text = deepseek_translate_to_zh(merged_text)
    prompt = build_fraud_prompt(translated_text)

    try:
        result = client.chat.completions.create(
            model=settings.MODEL_NAME,
            messages=[{"role": "user", "content": prompt}],
            temperature=0,
            stream=False,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"调用本地模型失败: {type(e).__name__}: {e}",
        ) from e

    raw_output = get_chat_content(result)

    is_fraud, parse_error = parse_model_fraud_json(raw_output)

    risk_score = 0.0
    reason = "暂未识别为诈骗"
    raw_reason_output = ""
    if is_fraud:
        explain = deepseek_reason_json(translated_text)
        risk_score = float(explain["risk_score"])
        reason = str(explain["reason"])
        raw_reason_output = str(explain["raw_reason_output"])

    out: dict[str, Any] = {
        "is_fraud": is_fraud,
        "risk_score": risk_score,
        "reason": reason,
        "raw_output": raw_output,
        "full_dialog": full_dialog,
        "translated_text": translated_text,
        "raw_reason_output": raw_reason_output,
    }
    if parse_error is not None:
        out["parse_error"] = parse_error
    return out


@app.post("/api/detect")
def api_detect(body: DetectRequest):
    """接收完整 history，基于全量对话做诈骗识别。"""
    history_dicts = [m.model_dump() for m in body.history]
    return fraud_classify_local(history_dicts)


@app.post("/api/reset")
def api_reset():
    """前端本地维护历史时，此接口仅作占位返回成功。"""
    return {"ok": True, "message": "reset acknowledged"}


@app.post("/api/transcribe")
async def api_transcribe(file: UploadFile = File(...)):
    """接收语音文件并调用本地模型转写文本。"""
    if not file.filename:
        raise HTTPException(status_code=400, detail="未提供语音文件名")

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="语音文件为空")

    try:
        response = client.audio.transcriptions.create(
            model=settings.ASR_MODEL_NAME,
            file=(file.filename, content, file.content_type or "application/octet-stream"),
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"调用本地语音转写失败: {type(e).__name__}: {e}",
        ) from e

    transcript = getattr(response, "text", None)
    if transcript is None and isinstance(response, dict):
        transcript = response.get("text")
    transcript = str(transcript or "").strip()

    return {"text": transcript}


@app.get("/api/health")
def health():
    return {"status": "ok"}


# 静态站点必须最后注册：/ 为完整「网页」；/docs、/api/* 仍优先匹配
if FRONTEND_DIST.is_dir() and (FRONTEND_DIST / "index.html").is_file():
    app.mount(
        "/",
        StaticFiles(directory=str(FRONTEND_DIST), html=True),
        name="frontend",
    )
else:

    @app.get("/", response_class=HTMLResponse, include_in_schema=False)
    def home_page():
        return build_fallback_home_html()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=settings.API_HOST,
        port=settings.API_PORT,
        reload=False,
    )
