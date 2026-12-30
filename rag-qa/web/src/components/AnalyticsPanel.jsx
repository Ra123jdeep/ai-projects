import { useEffect, useState } from "react";
import { fetchAdminAnalytics } from "../api.js";

function formatRate(rate) {
  if (rate === null || rate === undefined) return "N/A (< 5 events)";
  return `${(rate * 100).toFixed(1)}%`;
}

function DailyLineChart({ perDay }) {
  const width = 560;
  const height = 160;
  const padX = 24;
  const padY = 18;
  const maxCount = Math.max(...perDay.map((d) => d.count), 1);

  const points = perDay
    .map((d, idx) => {
      const x =
        perDay.length === 1
          ? width / 2
          : padX + (idx / (perDay.length - 1)) * (width - padX * 2);
      const y = height - padY - (d.count / maxCount) * (height - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="chart-box">
      <div className="chart-title">Questions per day (last 14 days)</div>
      <svg
        className="line-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Questions per day line chart"
      >
        <line
          x1={padX}
          y1={height - padY}
          x2={width - padX}
          y2={height - padY}
          stroke="currentColor"
          strokeOpacity="0.2"
        />
        <polyline
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points}
        />
        {perDay.map((d, idx) => {
          const x =
            perDay.length === 1
              ? width / 2
              : padX + (idx / (perDay.length - 1)) * (width - padX * 2);
          const y = height - padY - (d.count / maxCount) * (height - padY * 2);
          return <circle key={d.date} cx={x} cy={y} r="3.5" fill="var(--accent)" />;
        })}
      </svg>
      <div className="chart-axis-labels">
        <span>{perDay[0]?.date}</span>
        <span>{perDay[perDay.length - 1]?.date}</span>
      </div>
    </div>
  );
}

export function AnalyticsPanel({ onSessionExpired }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetchAdminAnalytics()
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (!active) return;
        if (err.status === 401 && onSessionExpired) {
          onSessionExpired(err);
          return;
        }
        setError(err.message || "Could not load analytics.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onSessionExpired]);

  if (loading) {
    return (
      <div className="analytics-panel" role="status">
        Loading analytics...
      </div>
    );
  }

  if (error) {
    return (
      <div className="analytics-panel">
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      </div>
    );
  }

  if (!data || data.total_questions === 0) {
    return (
      <div className="analytics-panel">
        <div className="empty-state">
          <h2>No analytics data yet</h2>
          <p>No events recorded yet in this demo database.</p>
        </div>
      </div>
    );
  }

  const toolEntries = Object.entries(data.questions_per_tool || {});
  const maxToolCount = Math.max(...toolEntries.map(([, c]) => c), 1);

  return (
    <div className="analytics-panel">
      <div className="analytics-note">
        Based on {data.total_questions} events in this demo database
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total questions</div>
          <div className="kpi-value">{data.total_questions}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">I don&apos;t know rate</div>
          <div className="kpi-value">{formatRate(data.idk_rate)}</div>
          <div className="kpi-sub">{data.idk_count} count</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Model-busy rate</div>
          <div className="kpi-value">{formatRate(data.model_busy_rate)}</div>
          <div className="kpi-sub">{data.model_busy_count} count</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Feedback</div>
          <div className="kpi-value">
            +{data.thumbs_up} / -{data.thumbs_down}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Latency (avg / p95)</div>
          <div className="kpi-value">
            {data.avg_latency_ms ?? 0} / {data.p95_latency_ms ?? 0} ms
          </div>
        </div>
      </div>

      <div className="charts-grid">
        <div className="chart-box">
          <div className="chart-title">Questions per tool</div>
          <div className="bar-list">
            {toolEntries.map(([tool, count]) => (
              <div key={tool} className="bar-row">
                <span className="bar-label">{tool}</span>
                <div className="bar-track">
                  <div
                    className="bar-fill"
                    style={{ width: `${Math.round((count / maxToolCount) * 100)}%` }}
                  />
                </div>
                <span className="bar-count">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <DailyLineChart perDay={data.per_day || []} />
      </div>
    </div>
  );
}
