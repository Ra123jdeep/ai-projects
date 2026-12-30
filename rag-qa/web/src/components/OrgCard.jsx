/**
 * Displays get_org_info tool results (reporting chain, team, direct reports, or manager).
 * Plain text only.
 */
export function OrgCard({ data }) {
  if (!data || data.error || !data.query) return null;

  return (
    <div className="org-card" data-testid={`org-card-${data.query}`}>
      {data.query === "my_manager" && (
        <>
          <div className="org-card-title">My Manager</div>
          {data.manager ? (
            <div className="org-person">
              <strong>{data.manager.name}</strong> — {data.manager.title} ({data.manager.team})
            </div>
          ) : (
            <div className="org-empty">No manager (root of org chart)</div>
          )}
        </>
      )}

      {data.query === "my_team" && (
        <>
          <div className="org-card-title">My Team</div>
          {data.members?.length > 0 ? (
            <ul className="org-list">
              {data.members.map((m, idx) => (
                <li key={`${m.name}-${idx}`}>
                  <strong>{m.name}</strong> — {m.title}
                </li>
              ))}
            </ul>
          ) : (
            <div className="org-empty">No team peers found</div>
          )}
        </>
      )}

      {data.query === "my_direct_reports" && (
        <>
          <div className="org-card-title">My Direct Reports</div>
          {data.reports?.length > 0 ? (
            <ul className="org-list">
              {data.reports.map((r, idx) => (
                <li key={`${r.name}-${idx}`}>
                  <strong>{r.name}</strong> — {r.title}
                </li>
              ))}
            </ul>
          ) : (
            <div className="org-empty">No direct reports</div>
          )}
        </>
      )}

      {data.query === "my_reporting_chain" && (
        <>
          <div className="org-card-title">My Reporting Chain</div>
          {data.chain?.length > 0 ? (
            <ol className="org-chain">
              {data.chain.map((c, idx) => (
                <li key={`${c.name}-${idx}`} className="org-chain-node">
                  <strong>{c.name}</strong> — {c.title}
                </li>
              ))}
            </ol>
          ) : (
            <div className="org-empty">Root of org chart</div>
          )}
        </>
      )}
    </div>
  );
}
