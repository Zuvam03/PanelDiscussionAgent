import { useEffect, useState } from 'react';
import { api } from '../api';

const KEY_FIELDS = [
  'anthropic_api_key', 'gemini_api_key', 'groq_api_key',
  'openai_api_key', 'deepgram_api_key', 'sarvam_api_key',
];

export default function SettingsView({ onBack }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({});
  const [keys, setKeys] = useState({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState({});
  const [testResults, setTestResults] = useState({});
  const [error, setError] = useState('');

  useEffect(() => {
    api.getSettings().then((d) => {
      setData(d);
      setForm(d.current);
      setKeys(Object.fromEntries(KEY_FIELDS.map((k) => [k, ''])));
    }).catch(() => setError('Could not load settings'));
  }, []);

  function updateForm(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setSaved(false);
  }

  function updateKey(field, value) {
    setKeys((prev) => ({ ...prev, [field]: value }));
    setSaved(false);
  }

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      const payload = { ...form };
      for (const k of KEY_FIELDS) {
        if (keys[k]) payload[k] = keys[k];
      }
      await api.updateSettings(payload);
      setSaved(true);
      const refreshed = await api.getSettings();
      setData(refreshed);
      setForm(refreshed.current);
      setKeys(Object.fromEntries(KEY_FIELDS.map((k) => [k, ''])));
    } catch (e) {
      setError(e.message);
    }
    setSaving(false);
  }

  async function handleTest(kind) {
    setTesting((prev) => ({ ...prev, [kind]: true }));
    setTestResults((prev) => ({ ...prev, [kind]: null }));
    try {
      const result = await api.testProvider(kind, form[`${kind}_provider`]);
      setTestResults((prev) => ({ ...prev, [kind]: result }));
    } catch (e) {
      setTestResults((prev) => ({ ...prev, [kind]: { ok: false, error: e.message } }));
    }
    setTesting((prev) => ({ ...prev, [kind]: false }));
  }

  if (!data) {
    return <div className="card">{error || 'Loading settings...'}</div>;
  }

  const { providers } = data;
  const maskedKeys = data.keys;

  function renderProviderSection(kind, label, options) {
    const currentField = `${kind}_provider`;
    const currentVal = form[currentField] || options[0].id;
    const selectedOpt = options.find((o) => o.id === currentVal) || options[0];
    const result = testResults[kind];

    return (
      <div className="settings-section" key={kind}>
        <h3>{label}</h3>
        <div className="form-group">
          <label>Provider</label>
          <select
            value={currentVal}
            onChange={(e) => updateForm(currentField, e.target.value)}
          >
            {options.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
          {selectedOpt.description && (
            <span className="settings-hint">{selectedOpt.description}</span>
          )}
        </div>

        {selectedOpt.key_field && (
          <div className="form-group">
            <label>
              API Key
              {maskedKeys[selectedOpt.key_field] && (
                <span className="settings-masked"> (current: {maskedKeys[selectedOpt.key_field]})</span>
              )}
            </label>
            <input
              type="password"
              placeholder={maskedKeys[selectedOpt.key_field] ? 'Leave blank to keep current' : 'Paste your API key'}
              value={keys[selectedOpt.key_field] || ''}
              onChange={(e) => updateKey(selectedOpt.key_field, e.target.value)}
              autoComplete="off"
              style={{
                width: '100%',
                padding: '8px 12px',
                fontSize: '0.875rem',
                background: 'var(--surface2)',
                color: 'var(--text)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                fontFamily: 'monospace',
              }}
            />
            {selectedOpt.signup_url && (
              <span className="settings-hint">
                Get a key: <a href={selectedOpt.signup_url} target="_blank" rel="noreferrer">{selectedOpt.signup_url.replace('https://', '')}</a>
              </span>
            )}
          </div>
        )}

        {selectedOpt.model_field && (
          <div className="form-group">
            <label>Model</label>
            <input
              type="text"
              placeholder={selectedOpt.default_model || 'default'}
              value={form[selectedOpt.model_field] || ''}
              onChange={(e) => updateForm(selectedOpt.model_field, e.target.value)}
              style={{
                width: '100%',
                padding: '8px 12px',
                fontSize: '0.875rem',
                background: 'var(--surface2)',
                color: 'var(--text)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                fontFamily: 'monospace',
              }}
            />
          </div>
        )}

        <div className="settings-test-row">
          <button
            className="btn btn-secondary"
            onClick={() => handleTest(kind)}
            disabled={testing[kind]}
            style={{ fontSize: '0.75rem', padding: '4px 12px' }}
          >
            {testing[kind] ? 'Testing...' : 'Test Connection'}
          </button>
          {result && (
            <span className={`settings-test-result ${result.ok ? 'ok' : 'fail'}`}>
              {result.ok ? `Connected (${result.provider})` : result.error}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <button className="btn btn-secondary" onClick={onBack}
            style={{ padding: '4px 10px', fontSize: '0.75rem' }}>
            Back
          </button>
          <h2>Provider Settings</h2>
        </div>

        <p style={{ color: 'var(--text-dim)', fontSize: '0.85rem', marginBottom: 20 }}>
          Configure which AI providers to use for reasoning, speech-to-text, and text-to-speech.
          API keys are stored locally on the server and never sent to third parties.
        </p>

        {renderProviderSection('llm', 'LLM / Reasoning', providers.llm)}
        {renderProviderSection('stt', 'Speech-to-Text (STT)', providers.stt)}
        {renderProviderSection('tts', 'Text-to-Speech (TTS)', providers.tts)}

        {error && (
          <p style={{ color: 'var(--red)', fontSize: '0.8rem', marginBottom: 12 }}>
            {error}
          </p>
        )}

        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 16 }}>
          <button
            className="btn btn-primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
          {saved && (
            <span style={{ color: 'var(--green, #22c55e)', fontSize: '0.85rem' }}>
              Settings saved
            </span>
          )}
        </div>
      </div>
    </>
  );
}
