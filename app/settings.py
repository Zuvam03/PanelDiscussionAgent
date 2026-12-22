"""Runtime settings store — overrides env vars so users can configure
providers from the web UI without editing .env.

Settings are stored in data/settings.json and loaded on each request.
API keys are stored in plaintext (same security level as .env).
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel

from .config import DATA_DIR, env

log = logging.getLogger(__name__)

SETTINGS_FILE = DATA_DIR / "settings.json"


class ProviderSettings(BaseModel):
    llm_provider: str = ""
    stt_provider: str = ""
    tts_provider: str = ""
    anthropic_api_key: str = ""
    anthropic_model: str = ""
    gemini_api_key: str = ""
    gemini_model: str = ""
    groq_api_key: str = ""
    groq_model: str = ""
    openai_api_key: str = ""
    deepgram_api_key: str = ""
    sarvam_api_key: str = ""
    sarvam_stt_model: str = ""
    sarvam_tts_model: str = ""


def load_settings() -> ProviderSettings:
    if SETTINGS_FILE.exists():
        try:
            data = json.loads(SETTINGS_FILE.read_text())
            return ProviderSettings(**data)
        except Exception:
            log.warning("corrupt settings.json, using defaults")
    return ProviderSettings()


def save_settings(settings: ProviderSettings) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(
        json.dumps(settings.model_dump(), indent=2) + "\n"
    )


def runtime_env(key: str, default: str = "") -> str:
    """Like config.env() but checks runtime settings first."""
    settings = load_settings()
    mapping = {
        "PANELPREP_LLM_PROVIDER": settings.llm_provider,
        "STT_PROVIDER": settings.stt_provider,
        "TTS_PROVIDER": settings.tts_provider,
        "ANTHROPIC_API_KEY": settings.anthropic_api_key,
        "ANTHROPIC_MODEL": settings.anthropic_model,
        "GEMINI_API_KEY": settings.gemini_api_key,
        "GEMINI_MODEL": settings.gemini_model,
        "GROQ_API_KEY": settings.groq_api_key,
        "GROQ_MODEL": settings.groq_model,
        "OPENAI_API_KEY": settings.openai_api_key,
        "DEEPGRAM_API_KEY": settings.deepgram_api_key,
        "SARVAM_API_KEY": settings.sarvam_api_key,
        "SARVAM_STT_MODEL": settings.sarvam_stt_model,
        "SARVAM_TTS_MODEL": settings.sarvam_tts_model,
    }
    val = mapping.get(key, "").strip()
    if val:
        return val
    return env(key, default)
