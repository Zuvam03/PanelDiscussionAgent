import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useSpeechRecognition } from '../audio/useSpeechRecognition';
import {
  assignVoices,
  speak,
  cancelAllSpeech,
  VOICE_PARAMS,
} from '../audio/voiceManager';

const FLOOR = { IDLE: 'idle', USER: 'user', AGENT: 'agent', TRANSITION: 'transitioning' };

function QuotaBar({ used, limit, color }) {
  const pct = Math.min((used / limit) * 100, 100);
  const remaining = Math.max(limit - used, 0);
  const exhausted = remaining <= 0;
  return (
    <div className="quota-bar-wrap">
      <div className="quota-bar-track">
        <div className="quota-bar-fill" style={{
          width: `${pct}%`,
          background: exhausted ? 'var(--red)' : color,
        }} />
      </div>
      <span className={`quota-label ${exhausted ? 'exhausted' : ''}`}>
        {exhausted ? 'Done' : `${remaining}w left`}
      </span>
    </div>
  );
}

export default function SessionView({ sessionId, onEnd, onBack }) {
  // ---- core state ----
  const [session, setSession] = useState(null);
  const [turns, setTurns] = useState([]);
  const [status, setStatus] = useState('created');
  const [countdown, setCountdown] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [activeSpeaker, setActiveSpeaker] = useState(null);
  const [interimText, setInterimText] = useState('');
  const [personas, setPersonas] = useState({});
  const [voiceMap, setVoiceMap] = useState({});
  const [micAllowed, setMicAllowed] = useState(false);
  const [agentsTalking, setAgentsTalking] = useState(false);
  const [quota, setQuota] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);

  // ---- floor control state ----
  const [floorState, setFloorState] = useState(FLOOR.IDLE);
  const [handRaised, setHandRaised] = useState(false);
  const [handQueue, setHandQueue] = useState([]);
  const [turnTimer, setTurnTimer] = useState(null);
  const [turnTimeLimit, setTurnTimeLimit] = useState(60);
  const [floorConfig, setFloorConfig] = useState(null);

  // ---- refs ----
  const tickRef = useRef(null);
  const clockRef = useRef(null);
  const ttsQueueRef = useRef([]);
  const isSpeakingRef = useRef(false);
  const sendingRef = useRef(false);
  const speechQueueRef = useRef([]);
  const transcriptEnd = useRef(null);
  const voiceMapRef = useRef({});
  const personasRef = useRef({});
  const micRestartTimer = useRef(null);
  const userSpeakingTimeout = useRef(null);
  const wasAgentsTalking = useRef(false);
  const pendingTurnsRef = useRef([]);
  const interimRef = useRef('');
  const floorStateRef = useRef(FLOOR.IDLE);
  const turnTimerIntervalRef = useRef(null);
  const turnStartRef = useRef(null);
  const turnTimeLimitRef = useRef(60);
  const handRaisedRef = useRef(false);

  voiceMapRef.current = voiceMap;
  personasRef.current = personas;
  floorStateRef.current = floorState;
  turnTimeLimitRef.current = turnTimeLimit;
  handRaisedRef.current = handRaised;

  const { isListening, isSupported, start: startMic, stop: stopMic } =
    useSpeechRecognition({
      onResult: handleTranscript,
      onInterim: handleInterim,
    });

  // ---- turn timer ----
  function startTurnTimer() {
    turnStartRef.current = Date.now();
    setTurnTimer(turnTimeLimitRef.current);
    clearInterval(turnTimerIntervalRef.current);
    turnTimerIntervalRef.current = setInterval(() => {
      const ms = Date.now() - turnStartRef.current;
      const remaining = Math.max(turnTimeLimitRef.current - ms / 1000, 0);
      setTurnTimer(Math.ceil(remaining));
      if (remaining <= 0) {
        handleTurnTimeout();
      }
    }, 200);
  }

  function stopTurnTimer() {
    clearInterval(turnTimerIntervalRef.current);
    setTurnTimer(null);
    turnStartRef.current = null;
  }

  // ---- floor control ----
  function startSpeaking() {
    if (floorStateRef.current !== FLOOR.IDLE || !micAllowed) return;
    setFloorState(FLOOR.USER);
    startMic();
    startTurnTimer();
    api.setFloor(sessionId, 'student').catch(() => {});
  }

  function stopSpeaking(reason = 'manual') {
    if (floorStateRef.current !== FLOOR.USER) return;
    stopMic();
    stopTurnTimer();
    setFloorState(FLOOR.TRANSITION);
    setInterimText('');
    interimRef.current = '';
    api.yieldFloor(sessionId, reason).catch(() => {});
    const buffer = floorConfig?.transition_buffer_ms || 400;
    setTimeout(() => {
      if (floorStateRef.current !== FLOOR.TRANSITION) return;
      if (ttsQueueRef.current.length > 0) {
        setFloorState(FLOOR.AGENT);
        setAgentsTalking(true);
        processQueue();
      } else {
        setFloorState(FLOOR.IDLE);
      }
    }, buffer);
  }

  function handleTurnTimeout() {
    if (floorStateRef.current !== FLOOR.USER) return;
    stopMic();
    stopTurnTimer();
    setFloorState(FLOOR.TRANSITION);
    setInterimText('');
    interimRef.current = '';
    api.yieldFloor(sessionId, 'timeout').catch(() => {});
    const buffer = floorConfig?.transition_buffer_ms || 400;
    setTimeout(() => {
      if (floorStateRef.current !== FLOOR.TRANSITION) return;
      if (ttsQueueRef.current.length > 0) {
        setFloorState(FLOOR.AGENT);
        setAgentsTalking(true);
        processQueue();
      } else {
        setFloorState(FLOOR.IDLE);
      }
    }, buffer);
  }

  async function handleRaiseHand() {
    try {
      if (handRaisedRef.current) {
        await api.lowerHand(sessionId);
        setHandRaised(false);
      } else {
        const res = await api.raiseHand(sessionId);
        setHandRaised(true);
        if (res.queue) setHandQueue(res.queue);
      }
    } catch (e) {
      console.error('hand raise error:', e);
    }
  }

  // ---- mic helpers ----
  function micOff() {
    clearTimeout(micRestartTimer.current);
    stopMic();
  }

  // ---- speech handlers ----
  function handleTranscript(text) {
    if (!text) return;
    setInterimText('');
    interimRef.current = '';
    clearTimeout(userSpeakingTimeout.current);
    setActiveSpeaker('student');

    if (sendingRef.current) {
      speechQueueRef.current.push(text);
      return;
    }
    sendStudentMessage(text);
  }

  function handleInterim(text) {
    setInterimText(text);
    interimRef.current = text;
    setActiveSpeaker('student');
  }

  // ---- send student message ----
  async function sendStudentMessage(text) {
    sendingRef.current = true;
    try {
      const res = await api.sendMessage(sessionId, text);
      setStatus(res.status);
      if (res.quota) setQuota(res.quota);
      if (res.hand_queue) setHandQueue(res.hand_queue);

      const studentTurns = res.new_turns.filter((t) => t.speaker === 'student');
      const agentTurns = res.new_turns.filter((t) => t.speaker !== 'student');
      if (studentTurns.length) setTurns((prev) => [...prev, ...studentTurns]);
      for (const t of agentTurns) {
        pendingTurnsRef.current.push(t);
        ttsQueueRef.current.push(t);
      }
      if (agentTurns.length) setPendingCount(pendingTurnsRef.current.length);

      // Only start TTS if user doesn't have the floor
      if (ttsQueueRef.current.length > 0 && floorStateRef.current !== FLOOR.USER
          && floorStateRef.current !== FLOOR.TRANSITION) {
        setFloorState(FLOOR.AGENT);
        setAgentsTalking(true);
        processQueue();
      }

      if (res.status === 'ended') {
        clearInterval(tickRef.current);
        clearInterval(clockRef.current);
        clearInterval(turnTimerIntervalRef.current);
      }
    } catch (e) {
      console.error('send error:', e);
    } finally {
      sendingRef.current = false;
      if (speechQueueRef.current.length > 0) {
        const queued = speechQueueRef.current.join(' ');
        speechQueueRef.current = [];
        sendStudentMessage(queued);
      }
    }
  }

  // ---- TTS queue ----
  async function processQueue() {
    if (isSpeakingRef.current) return;
    if (floorStateRef.current === FLOOR.USER) return;

    const next = ttsQueueRef.current.shift();
    if (!next) {
      setActiveSpeaker(null);
      setAgentsTalking(false);
      wasAgentsTalking.current = false;
      if (handRaisedRef.current) {
        setHandRaised(false);
        setFloorState(FLOOR.IDLE);
        setTimeout(() => startSpeaking(), 300);
      } else {
        setFloorState(FLOOR.IDLE);
      }
      return;
    }

    wasAgentsTalking.current = true;
    isSpeakingRef.current = true;
    const voice = voiceMapRef.current[next.speaker];
    const archetype = personasRef.current[next.speaker]?.archetype;
    const params = VOICE_PARAMS[archetype] || {};

    try {
      await speak(next.text, voice, {
        rate: params.rate,
        pitch: params.pitch,
        onStart: () => {
          setActiveSpeaker(next.speaker);
          pendingTurnsRef.current = pendingTurnsRef.current.filter(t => t.id !== next.id);
          setPendingCount(pendingTurnsRef.current.length);
          setTurns(prev => [...prev, next]);
        },
        onEnd: () => setActiveSpeaker(null),
      });
    } catch {
      // barge-in cancelled
    }
    isSpeakingRef.current = false;
    processQueue();
  }

  // ---- interrupt ----
  function handleInterrupt() {
    cancelAllSpeech();
    ttsQueueRef.current = [];
    isSpeakingRef.current = false;
    wasAgentsTalking.current = false;
    setAgentsTalking(false);
    setActiveSpeaker(null);
    setHandRaised(false);
    if (pendingTurnsRef.current.length) {
      setTurns(prev => [...prev, ...pendingTurnsRef.current]);
      pendingTurnsRef.current = [];
      setPendingCount(0);
    }
    setFloorState(FLOOR.IDLE);
    setTimeout(() => startSpeaking(), 100);
  }

  // ---- Space key — toggle speak / interrupt ----
  useEffect(() => {
    function onKeyDown(e) {
      if (e.code !== 'Space' || status === 'ended' || e.repeat) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      e.preventDefault();
      const fs = floorStateRef.current;
      if (fs === FLOOR.IDLE) {
        startSpeaking();
      } else if (fs === FLOOR.USER) {
        stopSpeaking();
      } else if (fs === FLOOR.AGENT && floorConfig?.allow_hard_interrupt !== false) {
        handleInterrupt();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [status, floorConfig, micAllowed, sessionId]);

  // ---- session init ----
  useEffect(() => {
    api.getSession(sessionId).then(async (s) => {
      const cfg = await api.getConfig(s.mode);
      setSession(s);
      setTurns(s.turns || []);
      setStatus(s.status);
      setPersonas(cfg.personas);

      const fc = cfg.mode.floor_control;
      if (fc) {
        setFloorConfig(fc);
        setTurnTimeLimit(fc.turn_time_limit);
        turnTimeLimitRef.current = fc.turn_time_limit;
      }

      const voices = await assignVoices(s.persona_names);
      setVoiceMap(voices);

      if (s.status === 'created') {
        startCountdown(s);
      } else if (s.status === 'live' || s.status === 'wrapping') {
        startTicking();
        startClock(s);
      }
    });
    return () => {
      clearInterval(tickRef.current);
      clearInterval(clockRef.current);
      clearInterval(turnTimerIntervalRef.current);
      clearTimeout(micRestartTimer.current);
      clearTimeout(userSpeakingTimeout.current);
      cancelAllSpeech();
    };
  }, [sessionId]);

  useEffect(() => {
    transcriptEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);

  // ---- countdown ----
  const startingRef = useRef(false);

  function startCountdown(sess) {
    let remaining = sess.thinking_seconds;
    setCountdown(remaining);
    const interval = setInterval(() => {
      remaining -= 1;
      setCountdown(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        setCountdown(null);
        if (startingRef.current) return;
        startingRef.current = true;
        api.startSession(sessionId).then(() => {
          setStatus('live');
          startTicking();
          startClock(sess);
          requestMic();
        }).catch(() => {
          setStatus('live');
          startTicking();
          startClock(sess);
          requestMic();
        });
      }
    }, 1000);
  }

  async function requestMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(t => t.stop());
      setMicAllowed(true);
    } catch (err) {
      console.warn('[mic] Permission denied:', err);
      setMicAllowed(false);
    }
  }

  function startClock(sess) {
    const start = sess.started_at || Date.now() / 1000;
    clockRef.current = setInterval(() => {
      setElapsed(Date.now() / 1000 - start);
    }, 1000);
  }

  // ---- ticks ----
  function startTicking() {
    tickRef.current = setInterval(async () => {
      try {
        const res = await api.tick(sessionId);
        if (res.quota) setQuota(res.quota);
        if (res.hand_queue) setHandQueue(res.hand_queue);
        if (res.new_turns?.length) {
          const studentTickTurns = res.new_turns.filter(t => t.speaker === 'student');
          const agentTickTurns = res.new_turns.filter(t => t.speaker !== 'student');
          if (studentTickTurns.length) setTurns(prev => [...prev, ...studentTickTurns]);
          for (const t of agentTickTurns) {
            pendingTurnsRef.current.push(t);
            ttsQueueRef.current.push(t);
          }
          if (agentTickTurns.length) setPendingCount(pendingTurnsRef.current.length);
          const fs = floorStateRef.current;
          if (fs !== FLOOR.USER && fs !== FLOOR.TRANSITION && !isSpeakingRef.current) {
            if (ttsQueueRef.current.length > 0) {
              setFloorState(FLOOR.AGENT);
              setAgentsTalking(true);
              processQueue();
            }
          }
        }
        setStatus(res.status);
        if (res.status === 'ended') {
          clearInterval(tickRef.current);
          clearInterval(clockRef.current);
          clearInterval(turnTimerIntervalRef.current);
          micOff();
          cancelAllSpeech();
          setFloorState(FLOOR.IDLE);
          if (pendingTurnsRef.current.length) {
            setTurns(prev => [...prev, ...pendingTurnsRef.current]);
            pendingTurnsRef.current = [];
            setPendingCount(0);
          }
        }
      } catch {
        // ignore
      }
    }, 8000);
  }

  async function handleEnd() {
    clearInterval(tickRef.current);
    clearInterval(clockRef.current);
    clearInterval(turnTimerIntervalRef.current);
    micOff();
    cancelAllSpeech();
    setFloorState(FLOOR.IDLE);
    if (pendingTurnsRef.current.length) {
      setTurns(prev => [...prev, ...pendingTurnsRef.current]);
      pendingTurnsRef.current = [];
    }
    await api.endSession(sessionId);
    setStatus('ended');
  }

  function formatTime(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  }

  const AGENT_COLORS = ['#6c63ff', '#34d399', '#fb923c', '#f87171', '#60a5fa'];
  function agentColor(name) {
    if (!session) return AGENT_COLORS[0];
    const idx = session.persona_names.indexOf(name);
    return AGENT_COLORS[idx % AGENT_COLORS.length];
  }

  // ---- render ----
  if (!session) return <div className="card">Loading session...</div>;
  if (status === 'created' && countdown === null) return <div className="card">Preparing session...</div>;

  if (countdown !== null) {
    return (
      <div className="countdown-overlay">
        <p style={{ color: 'var(--text-dim)', marginBottom: 8 }}>
          Topic: <strong style={{ color: 'var(--text)' }}>{session.topic}</strong>
        </p>
        <div className="countdown-number">{countdown}</div>
        <div className="countdown-label">Thinking time — gather your thoughts</div>
        {!isSupported && (
          <p style={{ color: 'var(--orange)', marginTop: 16, fontSize: '0.85rem' }}>
            Your browser doesn't support speech recognition. Use Chrome or Edge.
          </p>
        )}
      </div>
    );
  }

  const isLive = status === 'live' || status === 'wrapping';
  const totalSec = session.duration_minutes * 60;
  const studentUsed = quota?.used?.student || 0;
  const studentLeft = quota ? quota.limit - studentUsed : 999;
  const studentExhausted = studentLeft <= 0;

  return (
    <div className="voice-session">
      {/* status bar */}
      <div className="status-bar">
        <div className="status-label">
          <span className={`status-dot ${status === 'wrapping' ? 'wrapping' : ''} ${status === 'ended' ? 'ended' : ''}`} />
          <span>
            {status === 'live' && 'Live'}
            {status === 'wrapping' && 'Wrap up!'}
            {status === 'ended' && 'Ended'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <span style={{ fontFamily: 'var(--mono)', fontSize: '0.85rem' }}>
            {formatTime(elapsed)} / {formatTime(totalSec)}
          </span>
          {isLive && (
            <button className="btn btn-danger" onClick={handleEnd}
              style={{ padding: '4px 12px', fontSize: '0.75rem' }}>
              End
            </button>
          )}
          {status === 'ended' && (
            <button className="btn btn-primary" onClick={() => onEnd(sessionId)}
              style={{ padding: '4px 12px', fontSize: '0.75rem' }}>
              View Report
            </button>
          )}
        </div>
      </div>

      {/* floor indicator */}
      {isLive && (
        <div className={`floor-indicator floor-${floorState}`}>
          <div className="floor-state-label">
            {floorState === FLOOR.USER && (
              <>
                <span className="floor-dot user" />
                <span>Your Turn</span>
                {turnTimer !== null && (
                  <span className={`turn-timer ${turnTimer <= 15 ? 'warning' : ''} ${turnTimer <= 5 ? 'critical' : ''}`}>
                    {formatTime(turnTimer)}
                  </span>
                )}
              </>
            )}
            {floorState === FLOOR.AGENT && (
              <>
                <span className="floor-dot agent" />
                <span>{activeSpeaker || 'Agent'} speaking</span>
              </>
            )}
            {floorState === FLOOR.IDLE && (
              <>
                <span className="floor-dot idle" />
                <span>Floor is open</span>
              </>
            )}
            {floorState === FLOOR.TRANSITION && (
              <>
                <span className="floor-dot transition" />
                <span>Switching...</span>
              </>
            )}
          </div>
          {handQueue.length > 0 && (
            <div className="hand-queue-display">
              {handQueue.map((h, i) => (
                <span key={i} className="hand-queue-item">
                  {h.speaker === 'student' ? 'You' : h.speaker}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* topic */}
      <div className="voice-topic">{session.topic}</div>

      {/* participant ring */}
      <div className="participant-ring">
        <div className={`participant you ${activeSpeaker === 'student' ? 'speaking' : ''} ${floorState === FLOOR.USER ? 'listening' : ''}`}>
          <div className="participant-avatar" style={{ borderColor: 'var(--accent)' }}>You</div>
          <div className="participant-name">You</div>
          {session.student_nation && (
            <div className="mode-badge nation">{session.student_nation}</div>
          )}
          {session.student_role && (
            <div className="mode-badge role">{session.student_role} ({session.student_side})</div>
          )}
          {quota && (
            <QuotaBar used={quota.used.student || 0} limit={quota.limit} color="var(--accent)" />
          )}
        </div>
        {session.persona_names.map((name) => {
          const p = personas[name];
          const color = agentColor(name);
          const nationAssign = (session.nation_assignments || []).find(a => a.speaker === name);
          const roleAssign = (session.role_assignments || []).find(a => a.speaker === name);
          return (
            <div key={name} className={`participant ${activeSpeaker === name ? 'speaking' : ''}`}>
              <div className="participant-avatar" style={{ borderColor: color }}>{name[0]}</div>
              <div className="participant-name">{name}</div>
              {nationAssign && (
                <div className="mode-badge nation">{nationAssign.nation} ({nationAssign.code})</div>
              )}
              {roleAssign && (
                <div className="mode-badge role">{roleAssign.title} ({roleAssign.side})</div>
              )}
              {!nationAssign && !roleAssign && p && (
                <div className="participant-archetype">{p.archetype.replace(/_/g, ' ')}</div>
              )}
              {quota && (
                <QuotaBar used={quota.used[name] || 0} limit={quota.limit} color={color} />
              )}
            </div>
          );
        })}
      </div>

      {/* Vote tracker for competition modes */}
      {session.vote_state && (
        <div className="vote-tracker">
          <div className="vote-tracker-label">Audience Influence</div>
          <div className="vote-bars">
            {Object.entries(session.vote_state.scores).map(([speaker, score]) => {
              const pct = Math.max((score / session.vote_state.audience_size) * 100, 2);
              return (
                <div key={speaker} className="vote-bar-item">
                  <span className="vote-bar-name">{speaker === 'student' ? 'You' : speaker}</span>
                  <div className="vote-bar-track">
                    <div className="vote-bar-fill" style={{
                      width: `${Math.min(pct, 100)}%`,
                      background: speaker === 'student' ? 'var(--accent)' : agentColor(speaker),
                    }} />
                  </div>
                  <span className="vote-bar-val">{score.toFixed(0)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Floor controls — the main interaction area */}
      {isLive && micAllowed && !studentExhausted && (
        <div className="floor-controls">
          {floorState === FLOOR.IDLE && (
            <button className="ptt-btn" onClick={startSpeaking}>
              <span className="ptt-icon">&#127908;</span>
              <span className="ptt-label">Tap to Speak</span>
              <span className="ptt-hint">or press Space</span>
            </button>
          )}

          {floorState === FLOOR.USER && (
            <div className="speaking-controls">
              <div className="mic-active-indicator">
                <span className="mic-active-dot" />
                <span>Speaking</span>
                {studentLeft < 60 && <span className="quota-warn">{studentLeft}w left</span>}
              </div>
              <button className="yield-btn" onClick={() => stopSpeaking()}>
                <span>Done Speaking</span>
                <span className="yield-hint">or press Space</span>
              </button>
            </div>
          )}

          {floorState === FLOOR.AGENT && (
            <div className="agent-floor-controls">
              {floorConfig?.allow_hard_interrupt !== false && (
                <button className="interrupt-btn" onClick={handleInterrupt}>
                  <span className="interrupt-icon">&#9995;</span>
                  <span>Interrupt</span>
                  <span className="interrupt-hint">or press Space</span>
                </button>
              )}
              <button
                className={`hand-raise-btn ${handRaised ? 'raised' : ''}`}
                onClick={handleRaiseHand}
              >
                {handRaised ? 'Hand Raised (waiting...)' : 'Raise Hand'}
              </button>
            </div>
          )}

          {floorState === FLOOR.TRANSITION && (
            <div className="floor-transition">Switching...</div>
          )}
        </div>
      )}

      {isLive && micAllowed && studentExhausted && (
        <div className="mic-exhausted">
          Your word quota is used up — listen and observe
        </div>
      )}

      {isLive && !micAllowed && (
        <div className="mic-warning">
          <p>Mic access required for voice mode</p>
          <button className="btn btn-primary" onClick={requestMic}>Allow Microphone</button>
        </div>
      )}

      {/* interim text */}
      {interimText && (
        <div className="interim-text">
          <span className="interim-label">You:</span> {interimText}
        </div>
      )}

      {/* transcript */}
      <div className="voice-transcript">
        <div className="transcript-header">Live Transcript</div>
        <div className="transcript-scroll">
          {turns.map((t) => (
            <div key={t.id} className={`transcript-line ${t.speaker === 'student' ? 'is-student' : ''}`}>
              <span className="transcript-speaker" style={{
                color: t.speaker === 'student' ? 'var(--accent)' : agentColor(t.speaker),
              }}>
                {t.speaker === 'student' ? 'You' : t.speaker}
              </span>
              {t.move && t.speaker !== 'student' && <span className="move-tag">{t.move}</span>}
              <span className="transcript-text">{t.text}</span>
            </div>
          ))}
          {pendingCount > 0 && (
            <div className="transcript-line agent-thinking">
              <span className="transcript-speaker" style={{ color: 'var(--text-dim)' }}>
                {pendingTurnsRef.current[0]?.speaker || 'Agent'}
              </span>
              <span className="thinking-dots">
                <span>.</span><span>.</span><span>.</span>
              </span>
            </div>
          )}
          {status === 'wrapping' && <div className="transcript-line system">Time is almost up!</div>}
          {status === 'ended' && <div className="transcript-line system">Discussion ended.</div>}
          <div ref={transcriptEnd} />
        </div>
      </div>

      {status === 'ended' && (
        <div style={{ paddingTop: 12, display: 'flex', gap: 8, justifyContent: 'center' }}>
          <button className="btn btn-primary" onClick={() => onEnd(sessionId)}>View Report</button>
          <button className="btn btn-secondary" onClick={onBack}>New Session</button>
        </div>
      )}
    </div>
  );
}
