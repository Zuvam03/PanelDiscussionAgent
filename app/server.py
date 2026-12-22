"""FastAPI server — the single entry point for the web app.

Endpoints:
  GET  /api/config          → mode config, topic list, persona list
  GET  /api/modes           → all available modes with full config
  POST /api/sessions        → create a new session (supports all modes)
  POST /api/sessions/{id}/start → move to LIVE
  POST /api/sessions/{id}/message → student sends a message
  POST /api/sessions/{id}/tick    → silence-tick (frontend polls)
  POST /api/sessions/{id}/end    → force-end the session
  GET  /api/sessions/{id}        → full session state
  GET  /api/sessions/{id}/report → post-session report
  POST /api/sessions/{id}/judge  → submit human judge scores
  GET  /api/sessions              → session history list
  DELETE /api/sessions/{id}      → delete session & data
"""

from __future__ import annotations

import random
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

from .analysis.report import generate_report
from .config import load_mode, load_all_modes, load_personas
from .models import (
    HandRaise,
    JudgeScore,
    NationAssignment,
    RoleAssignment,
    Session,
    SessionStatus,
    VoteState,
)
from .orchestrator.engine import Orchestrator
from .providers.factory import get_analysis_provider, get_live_provider
from .providers.voice import get_stt_provider, get_tts_provider
from .settings import ProviderSettings, load_settings, save_settings
from .storage.db import SessionRepository

app = FastAPI(title="PanelPrep", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

repo = SessionRepository()

_live: dict[str, tuple[Session, Orchestrator]] = {}


def _quota_info(session: Session) -> dict:
    used: dict[str, int] = {}
    for t in session.turns:
        used[t.speaker] = used.get(t.speaker, 0) + len(t.text.split())
    return {"limit": session.word_quota, "used": used}


def _get_live(session_id: str) -> tuple[Session, Orchestrator]:
    if session_id in _live:
        return _live[session_id]
    session = repo.get(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    mode = load_mode(session.mode)
    provider = get_live_provider()
    orch = Orchestrator(mode, provider)
    _live[session_id] = (session, orch)
    return session, orch


# ----------------------------------------------------------------- schemas

class CreateSessionRequest(BaseModel):
    mode: str = "gd"
    topic: Optional[str] = None
    persona_names: Optional[list[str]] = None
    duration_minutes: Optional[float] = None
    num_agents: Optional[int] = None
    student_nation: Optional[str] = None
    student_role: Optional[str] = None
    student_side: Optional[str] = None

class MessageRequest(BaseModel):
    text: str

class HandRaiseRequest(BaseModel):
    priority: str = "normal"

class YieldRequest(BaseModel):
    reason: str = "manual"  # "manual", "timeout", "done"

class FloorRequest(BaseModel):
    holder: Optional[str] = None  # "student" or None to release

class JudgeScoreRequest(BaseModel):
    judge_id: str
    speaker: str
    category: str
    score: float
    comment: str = ""

class JudgeSubmitRequest(BaseModel):
    judge_id: str
    scores: list[JudgeScoreRequest]

# -------------------------------------------------------------------- routes

@app.get("/api/modes")
def get_modes():
    modes = load_all_modes()
    return {name: m.model_dump() for name, m in modes.items()}


@app.get("/api/config")
def get_config(mode: str = "gd"):
    m = load_mode(mode)
    personas = load_personas()
    return {
        "mode": m.model_dump(),
        "personas": {k: v.model_dump() for k, v in personas.items()},
    }


@app.post("/api/sessions")
def create_session(req: CreateSessionRequest):
    mode = load_mode(req.mode)
    personas = load_personas()
    names = list(personas.keys())

    chosen = req.persona_names
    if not chosen:
        n = req.num_agents or mode.defaults.num_agents
        chosen = random.sample(names, min(n, len(names)))

    topic = req.topic or random.choice(mode.topics)
    duration = req.duration_minutes or mode.defaults.duration_minutes

    provider = get_live_provider()
    session = Session(
        mode=req.mode,
        topic=topic,
        persona_names=chosen,
        duration_minutes=duration,
        thinking_seconds=mode.defaults.thinking_seconds,
        llm_provider=provider.name,
        word_quota=mode.defaults.word_quota,
    )

    if req.mode == "mun" and mode.nations:
        available_nations = list(mode.nations)
        rng = random.Random()
        rng.shuffle(available_nations)
        if req.student_nation:
            session.student_nation = req.student_nation
            available_nations = [n for n in available_nations if n.name != req.student_nation]
        for i, agent_name in enumerate(chosen):
            if i < len(available_nations):
                nc = available_nations[i]
                session.nation_assignments.append(NationAssignment(
                    speaker=agent_name, nation=nc.name, code=nc.code, interests=nc.interests,
                ))

    elif req.mode == "parliamentary" and mode.roles:
        sides = list(mode.roles.keys())
        if req.student_side and req.student_role:
            session.student_side = req.student_side
            session.student_role = req.student_role
        all_roles = []
        for side_name, role_list in mode.roles.items():
            for rc in role_list:
                all_roles.append((side_name, rc))
        random.shuffle(all_roles)
        assigned = 0
        for agent_name in chosen:
            if assigned < len(all_roles):
                side_name, rc = all_roles[assigned]
                session.role_assignments.append(RoleAssignment(
                    speaker=agent_name, side=side_name, title=rc.title, code=rc.code,
                ))
                assigned += 1

    if mode.vote_mechanics and mode.vote_mechanics.influence_tracking:
        vm = mode.vote_mechanics
        all_speakers = list(chosen) + ["student"]
        split = vm.starting_split
        if split is None:
            per_speaker = vm.audience_size / len(all_speakers)
            scores = {s: round(per_speaker, 1) for s in all_speakers}
        else:
            scores = {s: float(split) for s in all_speakers}
        session.vote_state = VoteState(
            audience_size=vm.audience_size, scores=scores,
        )

    repo.save(session)
    return session.model_dump()


@app.post("/api/sessions/{session_id}/start")
async def start_session(session_id: str):
    session, orch = _get_live(session_id)
    if session.status != SessionStatus.CREATED:
        raise HTTPException(400, f"session is {session.status.value}, cannot start")
    orch.start(session)
    repo.save(session)
    return {"status": session.status.value}


@app.post("/api/sessions/{session_id}/message")
async def post_message(session_id: str, req: MessageRequest):
    session, orch = _get_live(session_id)
    if session.status not in (SessionStatus.LIVE, SessionStatus.WRAPPING):
        raise HTTPException(400, f"session is {session.status.value}, cannot accept messages")
    new_turns = await orch.on_student_message(session, req.text)
    repo.save(session)
    return {
        "new_turns": [t.model_dump() for t in new_turns],
        "status": session.status.value,
        "quota": _quota_info(session),
        "floor_holder": session.floor_holder,
        "hand_queue": [h.model_dump() for h in session.hand_raise_queue],
    }


@app.post("/api/sessions/{session_id}/tick")
async def tick(session_id: str):
    session, orch = _get_live(session_id)
    if session.status not in (SessionStatus.LIVE, SessionStatus.WRAPPING):
        return {"new_turns": [], "status": session.status.value, "quota": _quota_info(session)}
    new_turns = await orch.on_tick(session)
    repo.save(session)
    return {
        "new_turns": [t.model_dump() for t in new_turns],
        "status": session.status.value,
        "quota": _quota_info(session),
        "floor_holder": session.floor_holder,
        "hand_queue": [h.model_dump() for h in session.hand_raise_queue],
    }


@app.post("/api/sessions/{session_id}/end")
async def end_session(session_id: str):
    session, orch = _get_live(session_id)
    orch.end(session)
    repo.save(session)
    _live.pop(session_id, None)
    return {"status": session.status.value}


@app.post("/api/sessions/{session_id}/raise-hand")
def raise_hand(session_id: str, req: HandRaiseRequest):
    session, orch = _get_live(session_id)
    orch.on_hand_raise(session, "student", req.priority)
    repo.save(session)
    return {"queue": [h.model_dump() for h in session.hand_raise_queue]}


@app.post("/api/sessions/{session_id}/lower-hand")
def lower_hand(session_id: str):
    session, orch = _get_live(session_id)
    orch.on_hand_lower(session, "student")
    repo.save(session)
    return {"queue": [h.model_dump() for h in session.hand_raise_queue]}


@app.post("/api/sessions/{session_id}/yield")
def yield_floor(session_id: str, req: YieldRequest):
    session, orch = _get_live(session_id)
    if req.reason == "timeout":
        orch.on_timeout(session, "student")
    else:
        orch.on_yield(session, "student")
    repo.save(session)
    return {"floor_holder": session.floor_holder}


@app.post("/api/sessions/{session_id}/floor")
def set_floor(session_id: str, req: FloorRequest):
    session, orch = _get_live(session_id)
    if req.holder == "student":
        orch.grant_floor(session, "student")
    else:
        session.floor_holder = None
    repo.save(session)
    return {"floor_holder": session.floor_holder}


@app.get("/api/sessions/{session_id}")
def get_session(session_id: str):
    session = repo.get(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    return session.model_dump()


@app.get("/api/sessions/{session_id}/report")
async def get_report(session_id: str, regenerate: bool = False):
    if not regenerate:
        existing = repo.get_report(session_id)
        if existing and existing.coaching is not None:
            return existing.model_dump()
    session = repo.get(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    if session.status != SessionStatus.ENDED:
        raise HTTPException(400, "session has not ended yet")
    mode = load_mode(session.mode)
    personas = {k: v.model_dump() for k, v in load_personas().items()}
    analysis_provider = get_analysis_provider()
    report = await generate_report(session, mode, analysis_provider, personas)
    repo.save_report(session_id, report)
    return report.model_dump()


@app.post("/api/sessions/{session_id}/judge")
def submit_judge_scores(session_id: str, req: JudgeSubmitRequest):
    session = repo.get(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    if session.status != SessionStatus.ENDED:
        raise HTTPException(400, "session must be ended before judging")
    for s in req.scores:
        session.judge_scores.append(JudgeScore(
            judge_id=req.judge_id,
            judge_type="human",
            speaker=s.speaker,
            category=s.category,
            score=max(0, min(s.score, 10)),
            comment=s.comment,
        ))
    repo.save(session)
    return {"accepted": len(req.scores), "total_scores": len(session.judge_scores)}


@app.get("/api/sessions")
def list_sessions():
    return repo.list_summaries()


@app.delete("/api/sessions/{session_id}")
def delete_session(session_id: str):
    _live.pop(session_id, None)
    if not repo.delete(session_id):
        raise HTTPException(404, "session not found")
    return {"deleted": True}


# ---------------------------------------------------------------- settings

PROVIDER_OPTIONS = {
    "llm": [
        {"id": "auto", "label": "Auto-detect", "description": "Uses first available key"},
        {"id": "anthropic", "label": "Anthropic (Claude)", "key_field": "anthropic_api_key",
         "model_field": "anthropic_model", "default_model": "claude-haiku-4-5-20251001",
         "signup_url": "https://console.anthropic.com"},
        {"id": "gemini", "label": "Google Gemini", "key_field": "gemini_api_key",
         "model_field": "gemini_model", "default_model": "gemini-2.0-flash",
         "signup_url": "https://aistudio.google.com/apikey"},
        {"id": "groq", "label": "Groq (Llama)", "key_field": "groq_api_key",
         "model_field": "groq_model", "default_model": "llama-3.3-70b-versatile",
         "signup_url": "https://console.groq.com"},
    ],
    "stt": [
        {"id": "browser", "label": "Browser (free)", "description": "Uses Web Speech API"},
        {"id": "sarvam", "label": "Sarvam (Indian English)", "key_field": "sarvam_api_key",
         "signup_url": "https://console.sarvam.ai"},
        {"id": "whisper", "label": "OpenAI Whisper", "key_field": "openai_api_key",
         "signup_url": "https://platform.openai.com/api-keys"},
        {"id": "groq_whisper", "label": "Groq Whisper (fast)", "key_field": "groq_api_key",
         "signup_url": "https://console.groq.com"},
        {"id": "deepgram", "label": "Deepgram Nova-2", "key_field": "deepgram_api_key",
         "signup_url": "https://console.deepgram.com"},
    ],
    "tts": [
        {"id": "browser", "label": "Browser (free)", "description": "Uses Web Speech Synthesis"},
        {"id": "sarvam", "label": "Sarvam (Indian English)", "key_field": "sarvam_api_key",
         "signup_url": "https://console.sarvam.ai"},
        {"id": "openai_tts", "label": "OpenAI TTS", "key_field": "openai_api_key",
         "signup_url": "https://platform.openai.com/api-keys"},
        {"id": "deepgram_tts", "label": "Deepgram Aura", "key_field": "deepgram_api_key",
         "signup_url": "https://console.deepgram.com"},
    ],
}


def _mask_key(key: str) -> str:
    if not key or len(key) < 8:
        return ""
    return key[:4] + "..." + key[-4:]


@app.get("/api/settings")
def get_settings():
    s = load_settings()
    return {
        "providers": PROVIDER_OPTIONS,
        "current": {
            "llm_provider": s.llm_provider or "auto",
            "stt_provider": s.stt_provider or "browser",
            "tts_provider": s.tts_provider or "browser",
            "anthropic_model": s.anthropic_model,
            "gemini_model": s.gemini_model,
            "groq_model": s.groq_model,
            "sarvam_stt_model": s.sarvam_stt_model,
            "sarvam_tts_model": s.sarvam_tts_model,
        },
        "keys": {
            "anthropic_api_key": _mask_key(s.anthropic_api_key),
            "gemini_api_key": _mask_key(s.gemini_api_key),
            "groq_api_key": _mask_key(s.groq_api_key),
            "openai_api_key": _mask_key(s.openai_api_key),
            "deepgram_api_key": _mask_key(s.deepgram_api_key),
            "sarvam_api_key": _mask_key(s.sarvam_api_key),
        },
    }


class UpdateSettingsRequest(BaseModel):
    llm_provider: Optional[str] = None
    stt_provider: Optional[str] = None
    tts_provider: Optional[str] = None
    anthropic_api_key: Optional[str] = None
    anthropic_model: Optional[str] = None
    gemini_api_key: Optional[str] = None
    gemini_model: Optional[str] = None
    groq_api_key: Optional[str] = None
    groq_model: Optional[str] = None
    openai_api_key: Optional[str] = None
    deepgram_api_key: Optional[str] = None
    sarvam_api_key: Optional[str] = None
    sarvam_stt_model: Optional[str] = None
    sarvam_tts_model: Optional[str] = None


@app.post("/api/settings")
def update_settings(req: UpdateSettingsRequest):
    s = load_settings()
    for field, val in req.model_dump(exclude_none=True).items():
        setattr(s, field, val.strip() if isinstance(val, str) else val)
    save_settings(s)
    return {"status": "saved"}


@app.post("/api/settings/test")
async def test_provider(request: Request):
    """Quick connectivity test for a provider."""
    body = await request.json()
    kind = body.get("kind", "")
    provider_id = body.get("provider", "")

    try:
        if kind == "llm":
            p = get_live_provider()
            if p.name == "mock":
                return {"ok": False, "error": "No LLM API key configured"}
            return {"ok": True, "provider": p.name}

        elif kind == "stt":
            stt = get_stt_provider()
            if not stt:
                return {"ok": False, "error": "STT set to browser (no server test needed)"}
            return {"ok": True, "provider": stt.name}

        elif kind == "tts":
            tts = get_tts_provider()
            if not tts:
                return {"ok": False, "error": "TTS set to browser (no server test needed)"}
            result = await tts.synthesize("Hello", "default")
            return {"ok": len(result.audio) > 0, "provider": tts.name, "bytes": len(result.audio)}
        else:
            return {"ok": False, "error": f"Unknown kind: {kind}"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@app.get("/api/voice/config")
def get_voice_config():
    """Tell the frontend which voice providers are active."""
    stt = get_stt_provider()
    tts = get_tts_provider()
    personas = load_personas()
    voice_map = {}
    if tts and tts.name == "sarvam_tts":
        voice_map = {name: p.sarvam_voice for name, p in personas.items() if p.sarvam_voice}
    return {
        "stt": stt.name if stt else "browser",
        "tts": tts.name if tts else "browser",
        "voice_map": voice_map,
    }


@app.post("/api/voice/transcribe")
async def transcribe_audio(request: Request):
    """Server-side STT. Frontend sends audio blob, gets text back."""
    stt = get_stt_provider()
    if not stt:
        raise HTTPException(400, "No server STT configured; use browser STT")
    content_type = request.headers.get("content-type", "audio/webm")
    audio_data = await request.body()
    if not audio_data:
        raise HTTPException(400, "No audio data")
    result = await stt.transcribe(audio_data, content_type)
    return {"text": result.text, "confidence": result.confidence}


@app.post("/api/voice/synthesize")
async def synthesize_speech(text: str, voice: str = "default"):
    """Server-side TTS. Returns audio bytes."""
    tts = get_tts_provider()
    if not tts:
        raise HTTPException(400, "No server TTS configured; use browser TTS")
    result = await tts.synthesize(text, voice)
    return Response(content=result.audio, media_type=result.content_type)


FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend" / "dist"

if FRONTEND_DIR.is_dir():
    @app.get("/")
    async def serve_index():
        return FileResponse(FRONTEND_DIR / "index.html")

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
