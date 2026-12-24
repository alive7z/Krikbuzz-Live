import { useState } from 'react';
import { useAuth } from './hooks/useAuth.js';
import Login from './pages/Login.jsx';
import Match from './pages/Match.jsx';

// Top-level router switching between the live match screen and auth page.
export default function App() {
  const { token, user, loading, login, signup, updateName, logout } = useAuth();
  const [view, setView] = useState('match'); // 'match' | 'login' | 'signup'
  const [activeTab, setActiveTab] = useState('live');

  function handleOpenAuth(mode = 'login') {
    setView(mode === 'signup' ? 'signup' : 'login');
  }

  async function handleLogin(credentials) {
    await login(credentials);
    setView('match');
  }

  async function handleSignup(details) {
    await signup(details);
    setView('match');
  }

  function handleLogout() {
    logout();
  }

  if (view === 'login' || view === 'signup') {
    return (
      <Login
        initialMode={view}
        onLogin={handleLogin}
        onSignup={handleSignup}
        onCancel={() => setView('match')}
      />
    );
  }

  return (
    <Match
      activeTab={activeTab}
      onTabChange={setActiveTab}
      token={token}
      user={user}
      authLoading={loading}
      onOpenAuth={handleOpenAuth}
      onUpdateName={updateName}
      onLogout={handleLogout}
    />
  );
}
