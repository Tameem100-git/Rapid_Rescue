import { useEffect, useState } from 'react';
import { Play, CheckCircle2, ArrowRight } from 'lucide-react';
import type { ScenarioMeta } from '../types';
import { api } from '../api';

interface Props {
  onRefresh: () => void;
  onNavigate: (tab: string) => void;
}

interface ScenarioRunResult {
  scenario: ScenarioMeta;
  steps: Array<{ step: string; why: string }>;
  outcomes: Record<string, unknown>;
  disclaimer: string;
}

export default function ScenariosView({ onRefresh, onNavigate }: Props) {
  const [catalog, setCatalog] = useState<ScenarioMeta[]>([]);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ScenarioRunResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<{ scenarios: ScenarioMeta[] }>('/api/scenarios')
      .then((d) => setCatalog(d.scenarios))
      .catch((e) => setErr((e as Error).message));
  }, []);

  async function run(id: string) {
    setErr(null);
    setRunningId(id);
    try {
      const res = await api<ScenarioRunResult>(`/api/scenarios/${id}/run`, { method: 'POST' });
      setLastResult(res);
      onRefresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunningId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rr-card p-4">
        <div className="text-[11px] rr-mono uppercase tracking-wider text-cyan-400">
          10 / END-TO-END TEST SCENARIOS (A–K)
        </div>
        <h2 className="text-lg font-bold text-white">Executable Emergency Coordination Simulations</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Every scenario resets to a clean deterministic DEMO baseline and executes against the REAL atomic backend dispatch, triage, routing, and notification code.
        </p>
      </div>

      {err && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-300 text-xs">{err}</div>}

      {lastResult && (
        <div className="rr-card p-4 border-emerald-500/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-white">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              Scenario {lastResult.scenario.id}: {lastResult.scenario.title}
            </div>
            <button
              onClick={() => onNavigate('command')}
              className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold bg-cyan-500/20 border border-cyan-500/40 text-cyan-200"
            >
              Inspect on Command Map <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-2">
            {lastResult.steps.map((s, i) => (
              <div key={i} className="p-2.5 rounded-lg bg-[#0b1320] border border-[#223043] text-xs">
                <div className="font-bold text-cyan-300">{s.step}</div>
                <div className="text-slate-200 mt-0.5">{s.why}</div>
              </div>
            ))}
          </div>
          <details className="text-[11px] text-slate-400">
            <summary className="cursor-pointer hover:text-white">View raw backend JSON outcome</summary>
            <pre className="mt-2 p-2.5 rounded-lg bg-[#080e18] border border-[#223043] rr-mono overflow-x-auto max-h-60 text-[10px] text-emerald-200">
              {JSON.stringify(lastResult.outcomes, null, 2)}
            </pre>
          </details>
          <div className="text-[10px] text-slate-500">{lastResult.disclaimer}</div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {catalog.map((s) => (
          <div key={s.id} className="rr-card p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="rr-mono text-xs font-black px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300">
                  SCENARIO {s.id}
                </span>
              </div>
              <div className="font-bold text-sm text-white pt-1">{s.title}</div>
              <div className="text-xs text-slate-400">{s.summary}</div>
            </div>
            <button
              disabled={runningId !== null}
              onClick={() => run(s.id)}
              className="flex items-center justify-center gap-1.5 w-full py-2 rounded-lg text-xs font-bold bg-[#ff464f] hover:bg-[#ff5a62] disabled:opacity-50 text-white transition"
            >
              <Play className="w-3.5 h-3.5" />
              {runningId === s.id ? 'Executing…' : `Run Scenario ${s.id}`}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
