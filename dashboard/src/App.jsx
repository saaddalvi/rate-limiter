import { useState, useEffect } from 'react';
import StatsCard from './components/StatsCard';
import './App.css';

const ALGO_LABELS = {
  'fixed-window': 'Fixed Window',
  'sliding-window-log': 'Sliding Window Log',
  'token-bucket': 'Token Bucket',
  total: 'Total (all algorithms)',
};

export default function App() {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);

  useEffect(() => {
    async function poll() {
      try {
        const res = await fetch('/stats');
        const data = await res.json();
        setStats(data);
        setError(null);
        setLastUpdated(new Date());
      } catch (err) {
        setError(err.message);
      }
    }

    poll(); // fetch immediately on mount
    const interval = setInterval(poll, 1000); // then every second

    return () => clearInterval(interval); // cleanup when component unmounts
  }, []);

  return (
    <div className="dashboard">
      <h1>Rate Limiter — Live Stats</h1>

      {error && <div className="error">Failed to reach /stats: {error}</div>}

      <div className="grid">
        {stats &&
          Object.entries(stats).map(([key, data]) => (
            <StatsCard key={key} label={ALGO_LABELS[key] || key} allowed={data.allowed} blocked={data.blocked} />
          ))}
      </div>

      <div className="updated">
        {lastUpdated ? `Last updated: ${lastUpdated.toLocaleTimeString()}` : 'Loading...'}
      </div>
    </div>
  );
}
