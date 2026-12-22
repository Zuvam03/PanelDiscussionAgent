import { useEffect, useState } from 'react';
import { api } from '../api';

const STRENGTH_COLORS = { strong: 'var(--green)', moderate: 'var(--orange)', weak: 'var(--red)' };
const STRENGTH_LABELS = { strong: 'Strong', moderate: 'Moderate', weak: 'Weak' };
const MARKER_LABELS = {
  opened_discussion: 'Opened discussion',
  self_introduction: 'Self-introduction',
  attempted_summary: 'Attempted summary',
  asked_question: 'Asked a question',
  expressed_disagreement: 'Expressed disagreement',
  redirected_topic: 'Redirected topic',
};

const MOVE_ICONS = {
  new_point: { icon: '✦', label: 'New point' },
  build: { icon: '➕', label: 'Build' },
  disagree: { icon: '⚠', label: 'Disagree' },
  question: { icon: '?', label: 'Question' },
  summary: { icon: '∑', label: 'Summary' },
  redirect: { icon: '↻', label: 'Redirect' },
  interrupt: { icon: '⚡', label: 'Interrupt' },
  open: { icon: '★', label: 'Opened' },
};

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'performance', label: 'Your Points' },
  { id: 'compare', label: 'Compare' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'improve', label: 'Improve' },
];

const AGENT_COLORS = ['#7c6bff', '#3dd9a0', '#ffaa4c', '#ff6b7a', '#58a6ff', '#bb8bff'];

function EvalCard({ pe, highlight }) {
  return (
    <div className={`eval-card ${highlight ? 'highlight' : ''}`}>
      <div className="eval-card-top">
        <span className="strength-badge" style={{ background: STRENGTH_COLORS[pe.strength] || 'var(--text-dim)' }}>
          {STRENGTH_LABELS[pe.strength] || pe.strength}
        </span>
        <span className="eval-card-speaker">{pe.speaker === 'student' ? 'You' : pe.speaker}</span>
        <span className="eval-card-turn">Turn #{pe.turn_seq}</span>
      </div>
      <blockquote className="eval-card-quote">&ldquo;{pe.excerpt}&rdquo;</blockquote>
      <div className="eval-card-body">
        {pe.what_worked && pe.what_worked !== 'Nothing notable' && (
          <div className="eval-row good"><span className="eval-tag">+</span><span>{pe.what_worked}</span></div>
        )}
        {pe.what_didnt && pe.what_didnt !== 'Solid delivery' && (
          <div className="eval-row bad"><span className="eval-tag">&minus;</span><span>{pe.what_didnt}</span></div>
        )}
        {pe.comparison && (
          <div className="eval-row compare"><span className="eval-tag">vs</span><span>{pe.comparison}</span></div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub, color }) {
  return (
    <div className="stat-card">
      <div className="stat-value" style={{ color: color || 'var(--accent)' }}>{value}</div>
      <div className="stat-label">{label}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function computeInfluence(turns, pointEvals) {
  if (!turns || turns.length === 0) return { series: {}, maxVal: 0 };

  const speakers = [...new Set(turns.map(t => t.speaker))];
  const evalMap = {};
  (pointEvals || []).forEach(pe => { evalMap[pe.turn_seq] = pe; });

  const series = {};
  speakers.forEach(s => { series[s] = [0]; });

  const BOOST = { strong: 28, moderate: 18, weak: 10 };
  const MOVE_BOOST = { disagree: 5, build: 4, interrupt: 6, question: 3, redirect: 4, summary: 2 };
  const DECAY_NORMAL = 0.82;
  const DECAY_COUNTERED = 0.55;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const pe = evalMap[t.seq ?? i];
    const prevTurn = i > 0 ? turns[i - 1] : null;

    speakers.forEach(s => {
      const prev = series[s][series[s].length - 1];

      if (t.speaker === s) {
        // Speaker made a point — influence rises
        let boost = pe ? (BOOST[pe.strength] || 18) : 16;
        boost += MOVE_BOOST[t.move] || 0;
        // Building on someone else amplifies both
        if (t.move === 'build' && t.target && series[t.target]) {
          const targetPrev = series[t.target][series[t.target].length - 1];
          series[t.target][series[t.target].length - 1] = targetPrev + 3;
        }
        series[s].push(Math.min(prev + boost, 100));
      } else {
        // Not speaking — influence decays
        let decay = DECAY_NORMAL;
        // If someone just disagreed with you and you didn't counter
        if (prevTurn && prevTurn.move === 'disagree' && prevTurn.target === s) {
          const didCounter = t.speaker === s;
          if (!didCounter) decay = DECAY_COUNTERED;
        }
        // Strong recent points decay slower
        if (prev > 60) decay = Math.max(decay, 0.88);
        series[s].push(Math.max(prev * decay, 0));
      }
    });
  }

  let maxVal = 0;
  Object.values(series).forEach(arr => {
    arr.forEach(v => { if (v > maxVal) maxVal = v; });
  });
  return { series, maxVal: Math.max(maxVal, 1) };
}

function InfluenceTimeline({ turns, personaNames, pointEvals }) {
  if (!turns || turns.length === 0) return null;

  const speakers = ['student', ...personaNames];
  const colorMap = {};
  colorMap['student'] = AGENT_COLORS[0];
  personaNames.forEach((n, i) => { colorMap[n] = AGENT_COLORS[(i + 1) % AGENT_COLORS.length]; });

  const { series, maxVal } = computeInfluence(turns, pointEvals);

  const W = 700, H = 260, PAD_L = 10, PAD_R = 10, PAD_T = 15, PAD_B = 30;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  function toX(i) { return PAD_L + (i / turns.length) * plotW; }
  function toY(v) { return PAD_T + plotH - (v / maxVal) * plotH; }

  function buildPath(data) {
    if (data.length < 2) return '';
    return data.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
  }

  // Find key events to annotate
  const annotations = [];
  turns.forEach((t, i) => {
    if (t.move && t.move !== 'new_point' && t.move !== 'open') {
      const moveInfo = MOVE_ICONS[t.move];
      if (moveInfo) {
        const val = series[t.speaker]?.[i + 1] ?? 0;
        annotations.push({ x: toX(i + 1), y: toY(val), icon: moveInfo.icon, speaker: t.speaker, move: t.move });
      }
    }
  });

  return (
    <div className="influence-timeline">
      <div className="timeline-legend">
        {speakers.map(s => (
          <div key={s} className="legend-item">
            <span className="legend-dot" style={{ background: colorMap[s] }} />
            <span>{s === 'student' ? 'You' : s}</span>
          </div>
        ))}
      </div>

      <div className="influence-chart-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="influence-svg">
          {/* Grid lines */}
          {[0, 25, 50, 75, 100].map(pct => {
            const y = toY((pct / 100) * maxVal);
            return (
              <g key={pct}>
                <line x1={PAD_L} y1={y} x2={W - PAD_R} y2={y} stroke="var(--border)" strokeWidth="0.5" strokeDasharray={pct === 0 ? 'none' : '3,3'} />
                {pct > 0 && <text x={PAD_L - 2} y={y + 3} fill="var(--text-dim)" fontSize="8" textAnchor="end">{pct}</text>}
              </g>
            );
          })}

          {/* Turn markers on x-axis */}
          {turns.map((_, i) => {
            const x = toX(i + 1);
            return (
              <g key={i}>
                <line x1={x} y1={PAD_T} x2={x} y2={H - PAD_B} stroke="var(--border)" strokeWidth="0.3" />
                <text x={x} y={H - PAD_B + 14} fill="var(--text-dim)" fontSize="8" textAnchor="middle">{i + 1}</text>
              </g>
            );
          })}

          {/* Influence lines — student drawn last (on top) */}
          {[...speakers].reverse().map(s => {
            const data = series[s];
            if (!data) return null;
            const isStudent = s === 'student';
            return (
              <g key={s}>
                {/* Glow for student */}
                {isStudent && (
                  <path d={buildPath(data)} fill="none" stroke={colorMap[s]}
                    strokeWidth="6" strokeLinecap="round" strokeLinejoin="round"
                    opacity="0.15" />
                )}
                <path d={buildPath(data)} fill="none" stroke={colorMap[s]}
                  strokeWidth={isStudent ? 2.5 : 1.5} strokeLinecap="round" strokeLinejoin="round"
                  opacity={isStudent ? 1 : 0.65} />
                {/* Dots at each turn */}
                {data.map((v, i) => (
                  i > 0 && <circle key={i} cx={toX(i)} cy={toY(v)} r={isStudent ? 3 : 2}
                    fill={colorMap[s]} opacity={isStudent ? 1 : 0.6} />
                ))}
              </g>
            );
          })}

          {/* Event annotations */}
          {annotations.slice(0, 12).map((a, i) => (
            <text key={i} x={a.x} y={a.y - 8} fill={colorMap[a.speaker]}
              fontSize="9" textAnchor="middle" opacity="0.9">{a.icon}</text>
          ))}
        </svg>
      </div>

      {/* Insight summary */}
      <div className="influence-insights">
        {speakers.map(s => {
          const data = series[s] || [];
          const peak = Math.max(...data);
          const peakTurn = data.indexOf(peak);
          const final = data[data.length - 1] || 0;
          return (
            <div key={s} className={`influence-insight-chip ${s === 'student' ? 'is-you' : ''}`}>
              <span className="legend-dot" style={{ background: colorMap[s] }} />
              <span className="insight-name">{s === 'student' ? 'You' : s}</span>
              <span className="insight-peak">Peak {peak.toFixed(0)} @ T{peakTurn}</span>
              <span className="insight-final" style={{ color: final > 40 ? 'var(--green)' : final > 20 ? 'var(--orange)' : 'var(--red)' }}>
                End: {final.toFixed(0)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function ReportView({ sessionId, onBack }) {
  const [report, setReport] = useState(null);
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');

  function loadReport(regenerate = false) {
    if (regenerate) setRegenerating(true);
    else setLoading(true);
    Promise.all([api.getReport(sessionId, regenerate), api.getSession(sessionId)])
      .then(([r, s]) => { setReport(r); setSession(s); setError(''); })
      .catch((e) => setError(e.message))
      .finally(() => { setLoading(false); setRegenerating(false); });
  }

  useEffect(() => { loadReport(); }, [sessionId]);

  if (error) return <div className="card" style={{ color: 'var(--red)' }}>{error}</div>;
  if (loading || !report || !session) {
    return (
      <div className="report-loading-page">
        <div className="report-loading-spinner" />
        <p className="loading-title">Analysing your performance...</p>
        <p className="loading-sub">The AI coach is reviewing every turn</p>
      </div>
    );
  }

  const { metrics, structural_markers, swot, next_actions, coaching } = report;
  const studentMetrics = metrics.find(m => m.speaker === 'student');
  const studentEvals = coaching?.point_evaluations?.filter(pe => pe.speaker === 'student') || [];
  const agentEvals = coaching?.point_evaluations?.filter(pe => pe.speaker !== 'student') || [];
  const agentsBySpeaker = {};
  agentEvals.forEach(pe => {
    if (!agentsBySpeaker[pe.speaker]) agentsBySpeaker[pe.speaker] = [];
    agentsBySpeaker[pe.speaker].push(pe);
  });
  const strongCount = studentEvals.filter(e => e.strength === 'strong').length;
  const weakCount = studentEvals.filter(e => e.strength === 'weak').length;
  const modCount = studentEvals.length - strongCount - weakCount;

  return (
    <div className="report-page">
      {/* Header */}
      <div className="report-header">
        <div>
          <h2 className="report-title">Session Report</h2>
          <p className="report-topic">{session.topic}</p>
        </div>
        <button className="btn btn-secondary" onClick={onBack}>Back</button>
      </div>

      {/* Tab bar */}
      <div className="tab-bar">
        {TABS.map(tab => (
          <button key={tab.id}
            className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.id)}>
            {tab.label}
          </button>
        ))}
      </div>

      {/* ========== TAB: OVERVIEW ========== */}
      {activeTab === 'overview' && (
        <div className="tab-panel">
          {/* Quick stats */}
          {studentMetrics && (
            <div className="stats-row">
              <StatCard label="Your Turns" value={studentMetrics.turns}
                sub={`of ${metrics.reduce((s, m) => s + m.turns, 0)} total`} />
              <StatCard label="Word Share" value={`${(studentMetrics.word_share * 100).toFixed(0)}%`}
                color={studentMetrics.word_share < 0.12 ? 'var(--red)' : 'var(--green)'} />
              <StatCard label="Words" value={studentMetrics.words} />
              <StatCard label="Questions" value={studentMetrics.questions} color="var(--blue)" />
            </div>
          )}

          {/* Coaching missing */}
          {!coaching && (
            <section className="report-section coaching-missing">
              <div className="coaching-missing-icon">&#9888;</div>
              <h3 className="section-title">AI Analysis Unavailable</h3>
              <p>The AI coach couldn't generate detailed analysis. This often happens due to API rate limits.</p>
              <button className="btn btn-primary" onClick={() => loadReport(true)} disabled={regenerating}
                style={{ marginTop: 12 }}>
                {regenerating ? 'Generating...' : 'Generate AI Analysis'}
              </button>
            </section>
          )}

          {/* Verdict */}
          {coaching?.judge_verdict && (
            <section className="report-section verdict-section">
              <div className="section-badge">Verdict</div>
              <h3 className="section-title">Did You Pass?</h3>
              <p className="verdict-text">{coaching.judge_verdict}</p>
            </section>
          )}

          {/* Coach narrative */}
          {coaching?.overall_narrative && (
            <section className="report-section narrative-section">
              <div className="section-badge blue">Coach's Take</div>
              <h3 className="section-title">Overall Assessment</h3>
              {coaching.overall_narrative.split('\n').filter(Boolean).map((para, i) => (
                <p key={i} className="narrative-para">{para}</p>
              ))}
            </section>
          )}

          {/* Metrics table */}
          <section className="report-section">
            <div className="section-badge">Data</div>
            <h3 className="section-title">Speaker Metrics</h3>
            <div className="metrics-table-wrap">
              <table className="metrics-table">
                <thead>
                  <tr>
                    <th>Speaker</th><th>Turns</th><th>Words</th><th>Share</th>
                    <th>Q</th><th>Disagree</th><th>Builds</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.map((m) => (
                    <tr key={m.speaker} className={m.speaker === 'student' ? 'student-row' : ''}>
                      <td>{m.speaker === 'student' ? 'You' : m.speaker}</td>
                      <td>{m.turns}</td>
                      <td>{m.words}</td>
                      <td>
                        <div className="share-bar-wrap">
                          <div className="share-bar" style={{
                            width: `${Math.min(m.word_share * 100, 100)}%`,
                            background: m.speaker === 'student' ? 'var(--accent)' : 'var(--border)',
                          }} />
                          <span>{(m.word_share * 100).toFixed(0)}%</span>
                        </div>
                      </td>
                      <td>{m.questions}</td>
                      <td>{m.disagreements}</td>
                      <td>{m.builds}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ========== TAB: PERFORMANCE ========== */}
      {activeTab === 'performance' && (
        <div className="tab-panel">
          {studentEvals.length > 0 ? (
            <section className="report-section">
              <div className="section-badge green">Your Performance</div>
              <h3 className="section-title">Your Points Evaluated</h3>
              <div className="eval-summary-bar">
                <span className="eval-summary-chip strong">{strongCount} Strong</span>
                <span className="eval-summary-chip moderate">{modCount} Moderate</span>
                <span className="eval-summary-chip weak">{weakCount} Weak</span>
              </div>
              <div className="eval-list">
                {studentEvals.map((pe, i) => <EvalCard key={i} pe={pe} highlight />)}
              </div>
            </section>
          ) : (
            <section className="report-section coaching-missing">
              <p>No point evaluations available yet.</p>
              {!coaching && (
                <button className="btn btn-primary" onClick={() => loadReport(true)} disabled={regenerating}
                  style={{ marginTop: 8 }}>
                  {regenerating ? 'Generating...' : 'Generate AI Analysis'}
                </button>
              )}
            </section>
          )}

          {coaching?.missed_opportunities?.length > 0 && (
            <section className="report-section">
              <div className="section-badge orange">Opportunities</div>
              <h3 className="section-title">What You Could Have Said</h3>
              <p className="section-subtitle">Moments where you stayed silent or could have made a stronger point</p>
              <div className="missed-list">
                {coaching.missed_opportunities.map((mo, i) => (
                  <div key={i} className="missed-card">
                    <div className="missed-context">{mo.context}</div>
                    <div className="missed-suggestion">
                      <span className="missed-label">You could have said:</span>
                      <p className="missed-quote">&ldquo;{mo.what_student_could_have_said}&rdquo;</p>
                    </div>
                    <div className="missed-why">{mo.why_it_matters}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ========== TAB: COMPARE ========== */}
      {activeTab === 'compare' && (
        <div className="tab-panel">
          {Object.keys(agentsBySpeaker).length > 0 ? (
            <section className="report-section">
              <div className="section-badge purple">Comparison</div>
              <h3 className="section-title">How Other Panellists Performed</h3>
              <p className="section-subtitle">Learn from what worked (and didn't) for each participant</p>
              {Object.entries(agentsBySpeaker).map(([speaker, evals]) => {
                const sStrong = evals.filter(e => e.strength === 'strong').length;
                return (
                  <div key={speaker} className="agent-group">
                    <div className="agent-group-header">
                      <span className="agent-group-name">{speaker}</span>
                      <span className="agent-group-stats">{sStrong}/{evals.length} strong</span>
                    </div>
                    <div className="eval-list">
                      {evals.map((pe, i) => <EvalCard key={i} pe={pe} />)}
                    </div>
                  </div>
                );
              })}
            </section>
          ) : (
            <section className="report-section coaching-missing">
              <p>No comparison data available yet.</p>
              {!coaching && (
                <button className="btn btn-primary" onClick={() => loadReport(true)} disabled={regenerating}
                  style={{ marginTop: 8 }}>
                  {regenerating ? 'Generating...' : 'Generate AI Analysis'}
                </button>
              )}
            </section>
          )}
        </div>
      )}

      {/* ========== TAB: TIMELINE ========== */}
      {activeTab === 'timeline' && (
        <div className="tab-panel">
          <section className="report-section">
            <div className="section-badge">Influence</div>
            <h3 className="section-title">Momentum & Influence</h3>
            <p className="section-subtitle">
              Each speaker's influence rises when they make points and decays when silent.
              Strong points linger; weak points that get countered drop fast.
            </p>
            <InfluenceTimeline turns={session.turns} personaNames={session.persona_names}
              pointEvals={coaching?.point_evaluations} />
          </section>

          {coaching?.key_moments?.length > 0 && (
            <section className="report-section">
              <div className="section-badge">Key Moments</div>
              <h3 className="section-title">Turning Points</h3>
              <div className="moments-timeline">
                {coaching.key_moments.map((km, i) => (
                  <div key={i} className="moment-item">
                    <div className="moment-marker" />
                    <div className="moment-content">
                      <div className="moment-label">{km.label}</div>
                      <div className="moment-commentary">{km.commentary}</div>
                      <span className="moment-turn">Turn #{km.turn_seq}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ========== TAB: IMPROVE ========== */}
      {activeTab === 'improve' && (
        <div className="tab-panel">
          {/* Checklist */}
          <section className="report-section">
            <h3 className="section-title">GD Checklist</h3>
            <div className="marker-grid">
              {Object.entries(structural_markers).map(([key, value]) => (
                <div key={key} className={`marker-chip ${value ? 'done' : 'missed'}`}>
                  <span className="marker-icon">{value ? '✓' : '✗'}</span>
                  <span>{MARKER_LABELS[key] || key}</span>
                </div>
              ))}
            </div>
          </section>

          {/* SWOT + Actions */}
          <section className="report-section action-plan-section">
            <div className="section-badge green">Action Plan</div>
            <h3 className="section-title">What to Work On</h3>
            <div className="swot-grid">
              {['strengths', 'weaknesses', 'opportunities', 'threats'].map((key) => (
                <div key={key} className={`swot-box ${key}`}>
                  <h4>{key}</h4>
                  <ul>
                    {(swot[key] || []).length > 0 ? (
                      swot[key].map((item, i) => <li key={i}>{item}</li>)
                    ) : (
                      <li style={{ color: 'var(--text-dim)' }}>None identified</li>
                    )}
                  </ul>
                </div>
              ))}
            </div>
            {next_actions?.length > 0 && (
              <div className="next-actions">
                <h4>Drills for Next Session</h4>
                <ol>
                  {next_actions.map((a, i) => <li key={i}>{a}</li>)}
                </ol>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Footer */}
      <div className="report-footer">
        <button className="btn btn-primary" onClick={onBack}>Start New Session</button>
        {coaching && (
          <button className="btn btn-secondary" onClick={() => loadReport(true)} disabled={regenerating}
            style={{ fontSize: '0.75rem' }}>
            {regenerating ? 'Regenerating...' : 'Regenerate Analysis'}
          </button>
        )}
      </div>
    </div>
  );
}
