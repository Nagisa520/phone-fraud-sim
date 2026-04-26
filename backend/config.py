"""
后端可配置项：本地 OpenAI-compatible 服务地址与模型名。
可通过环境变量覆盖默认值。
"""
import os


class Settings:
    # 与本地模型服务通信（OpenAI SDK）
    OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "0")
    OPENAI_BASE_URL: str = os.getenv(
        "OPENAI_BASE_URL",
        "http://127.0.0.1:8000/v1",
    )
    MODEL_NAME: str = os.getenv(
        "MODEL_NAME",
        "models/Qwen2-1___5B-Instruct_ft_0822_1_merged",
    )
    ASR_MODEL_NAME: str = os.getenv(
        "ASR_MODEL_NAME",
        "models/",
    )
    DEEPSEEK_API_KEY: str = os.getenv("DEEPSEEK_API_KEY", "0")
    DEEPSEEK_BASE_URL: str = os.getenv(
        "DEEPSEEK_BASE_URL",
        "https://api.deepseek.com/v1",
    )
    DEEPSEEK_MODEL_NAME: str = os.getenv(
        "DEEPSEEK_MODEL_NAME",
        "deepseek-chat",
    )

    # FastAPI 服务监听（勿与模型端口冲突）
    API_HOST: str = os.getenv("API_HOST", "0.0.0.0")
    API_PORT: int = int(os.getenv("API_PORT", "8080"))


settings = Settings()
