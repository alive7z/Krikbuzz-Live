import { useState } from 'react';
import { useAuth } from './hooks/useAuth.js';
import Login from './pages/Login.jsx';
import Match from './pages/Match.jsx';

export default function App() {
  const { token, user, loading, login, signup, logout } = useAuth();
  const [previewUser, setPreviewUser] = useState(null); // Temporary UI-only review state
  const [view, setView] = useState('match'); // 'match' | 'login' | 'signup'
  const [activeTab, setActiveTab] = useState('live');

  const activeUser = user || previewUser;

  function handleOpenAuth(mode = 'login') {
    setView(mode === 'signup' ? 'signup' : 'login');
  }

  async function handleLogin(credentials) {
    await login(credentials);
    setPreviewUser(null);
    setView('match');
  }

  async function handleSignup(details) {
    await signup(details);
    setPreviewUser(null);
    setView('match');
  }

  function handlePreviewLogin() {
    setPreviewUser({ id: 'preview', name: 'Reviewer', role: 'preview' });
    setView('match');
  }

  function handleLogout() {
    setPreviewUser(null);
    logout();
  }

  if (view === 'login' || view === 'signup') {
    return (
      <Login
        initialMode={view}
        onLogin={handleLogin}
        onSignup={handleSignup}
        onPreviewLogin={handlePreviewLogin}
        onCancel={() => setView('match')}
      />
    );
  }

  return (
    <Match
      activeTab={activeTab}
      onTabChange={setActiveTab}
      token={token}
      user={activeUser}
      authLoading={loading}
      onOpenAuth={handleOpenAuth}
      onLogout={handleLogout}
    />
  );
}
