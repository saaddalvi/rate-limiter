export default function StatsCard({ label, allowed, blocked }) {
  const total = allowed + blocked;
  const allowedPct = total > 0 ? (allowed / total) * 100 : 100;

  return (
    <div className="card">
      <h2>{label}</h2>
      <div className="row">
        <span className="allowed">Allowed</span>
        <span>{allowed}</span>
      </div>
      <div className="row">
        <span className="blocked">Blocked</span>
        <span>{blocked}</span>
      </div>
      <div className="bar-track">
        <div className="bar-fill" style={{ width: `${allowedPct}%` }} />
      </div>
    </div>
  );
}
