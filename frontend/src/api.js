const BASE = '/api';

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status}: ${body}`);
  }
  return res.json();
}

export const api = {
  getConfig: (mode = 'gd') => request(`/config?mode=${mode}`),
  getModes: () => request('/modes'),
  listSessions: () => request('/sessions'),
  createSession: (data) =>
    request('/sessions', { method: 'POST', body: JSON.stringify(data) }),
  getSession: (id) => request(`/sessions/${id}`),
  startSession: (id) => request(`/sessions/${id}/start`, { method: 'POST' }),
  sendMessage: (id, text) =>
    request(`/sessions/${id}/message`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  tick: (id) => request(`/sessions/${id}/tick`, { method: 'POST' }),
  endSession: (id) => request(`/sessions/${id}/end`, { method: 'POST' }),
  getReport: (id, regenerate = false) =>
    request(`/sessions/${id}/report${regenerate ? '?regenerate=true' : ''}`),
  deleteSession: (id) => request(`/sessions/${id}`, { method: 'DELETE' }),
  submitJudgeScores: (id, data) =>
    request(`/sessions/${id}/judge`, { method: 'POST', body: JSON.stringify(data) }),
  getVoiceConfig: () => request('/voice/config'),
  raiseHand: (id, priority = 'normal') =>
    request(`/sessions/${id}/raise-hand`, {
      method: 'POST',
      body: JSON.stringify({ priority }),
    }),
  lowerHand: (id) =>
    request(`/sessions/${id}/lower-hand`, { method: 'POST' }),
  yieldFloor: (id, reason = 'manual') =>
    request(`/sessions/${id}/yield`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  setFloor: (id, holder) =>
    request(`/sessions/${id}/floor`, {
      method: 'POST',
      body: JSON.stringify({ holder }),
    }),
  getSettings: () => request('/settings'),
  updateSettings: (data) =>
    request('/settings', { method: 'POST', body: JSON.stringify(data) }),
  testProvider: (kind, provider) =>
    request('/settings/test', {
      method: 'POST',
      body: JSON.stringify({ kind, provider }),
    }),
};
