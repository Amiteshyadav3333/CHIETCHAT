import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from './utils/clientRouter';
import { AuthProvider, AuthContext } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import { RecoveryCodePromptProvider } from './context/RecoveryCodePromptContext';
const GuestCallPage = React.lazy(() => import('./features/calls/GuestCallPage'));
const Login = React.lazy(() => import('./pages/Login'));
const ResetPassword = React.lazy(() => import('./pages/ResetPassword'));
const loadHome = () => import('./pages/Home');
const Home = React.lazy(loadHome);
const LegalPage = React.lazy(() => import('./pages/LegalPage'));
const About = React.lazy(() => import('./pages/About'));
const ProfileSetup = React.lazy(() => import('./pages/ProfileSetup'));
const PublicReel = React.lazy(() => import('./pages/PublicReel'));
const PublicShopping = React.lazy(() => import('./pages/PublicShopping'));
const PublicPodLiveVideo = React.lazy(() => import('./pages/PublicPodLiveVideo'));
const RecoveryCode = React.lazy(() => import('./pages/RecoveryCode'));
const FounderPage = React.lazy(() => import('./pages/FounderPage'));
const AdminLogin = React.lazy(() => import('./pages/AdminLogin'));
const AdminDashboard = React.lazy(() => import('./pages/AdminDashboard'));
import './index.css';
import axios from 'axios';
import { API_BASE_URL } from './utils/apiBaseUrl';
import { usableBearerToken } from './utils/authSession';
import AppLanguage from './components/AppLanguage';

axios.defaults.withCredentials = true;
axios.interceptors.request.use(config => {
    const legacyToken = usableBearerToken(sessionStorage.getItem('cheetchat_legacy_token'));
    if (legacyToken && !config.headers.get('Authorization')) {
        config.headers.set('Authorization', `Bearer ${legacyToken}`);
    }
    const csrfToken = document.cookie.match(/(?:^|;\s*)cheetchat_csrf=([A-Za-z0-9_-]+)/)?.[1]
        || sessionStorage.getItem('cheetchat_csrf_token');
    if (csrfToken && !config.headers.has('X-CSRF-Token') && !['get', 'head', 'options'].includes(String(config.method || 'get').toLowerCase())) {
        config.headers.set('X-CSRF-Token', csrfToken);
    }
    return config;
});

// Suppress expected errors from initial auth check and server cold-start
const originalError = console.error;
const originalWarn = console.warn;
const shouldSuppress = (args) => {
    const message = String(args[0] || '');
    return (
        (message.includes('/api/auth/me') && message.includes('401')) ||
        message.includes('502') ||
        message.includes('status code 502') ||
        (message.includes('/api/chats') && (message.includes('404') || message.includes('502')))
    );
};
console.error = function(...args) {
    if (!shouldSuppress(args)) originalError.apply(console, args);
};
console.warn = function(...args) {
    if (!shouldSuppress(args)) originalWarn.apply(console, args);
};

// Set base URL for production; Vite proxy handles local dev if this is empty/undefined
if (API_BASE_URL) {
    axios.defaults.baseURL = API_BASE_URL;
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js')
            .then(registration => registration.update())
            .catch(error => {
                console.warn('Offline app shell registration failed', error);
            });
    });
}

const StartupStatus = ({ message = 'Opening Ducor…', retry = false }) => (
    <main role="status" className="grid min-h-dvh place-content-center justify-items-center gap-3 bg-[#0b141a] px-5 text-center text-white">
        <img src="/ducor-lion-mark.svg?v=3" width="64" height="64" alt="" className="rounded-xl" />
        <p>{message}</p>
        {retry && <button type="button" className="rounded-lg bg-white/10 px-4 py-2" onClick={() => window.location.reload()}>Try again</button>}
    </main>
);

const ProtectedRoute = ({ children }) => {
    const { token, loading, startupError } = React.useContext(AuthContext);
    const location = useLocation();
    React.useEffect(() => {
        if (!loading && !token && !startupError) sessionStorage.setItem('pending_nav', `${location.pathname}${location.search}${location.hash}`);
    }, [loading, token, startupError, location.pathname, location.search, location.hash]);
    if (loading) return <StartupStatus message="Checking your session…" />;
    if (startupError) return <StartupStatus message={startupError} retry />;
    return token ? children : <Navigate to="/login" />;
};

const isCallLink = /^\/call-link(?:\/|$)/.test(window.location.pathname);
if (/^\/(?:$|(?:chats|direct|social|posts|profile|reels|podlive|smart-space|settings|ai-chat|saskat-ai)(?:\/|$))/.test(window.location.pathname)) {
    try {
        if (localStorage.getItem('user') || usableBearerToken(sessionStorage.getItem('cheetchat_legacy_token'))) {
            loadHome().catch(() => {});
        }
    } catch { /* Storage may be disabled. */ }
}
ReactDOM.createRoot(document.getElementById('root')).render(isCallLink ? (
    <BrowserRouter>
        <React.Suspense fallback={<StartupStatus />}>
            <Routes>
                <Route path="/call-link/:roomId" element={<GuestCallPage />} />
                <Route path="*" element={<GuestCallPage />} />
            </Routes>
        </React.Suspense>
    </BrowserRouter>
) : (
    <React.StrictMode>
        <BrowserRouter>
            <AuthProvider>
                <RecoveryCodePromptProvider>
                    <AppLanguage />
                    <SocketProvider>
                        <React.Suspense fallback={<StartupStatus />}>
                            <Routes>
                            <Route path="/login" element={<Login />} />
                            <Route path="/signup" element={<Login />} />
                            <Route path="/reset-password" element={<ResetPassword />} />
                            <Route path="/terms" element={<LegalPage type="terms" />} />
                            <Route path="/privacy" element={<LegalPage type="privacy" />} />
                            <Route path="/about" element={<About />} />
                            <Route path="/founder" element={<FounderPage />} />
                            <Route path="/reels/:reelId" element={<PublicReel />} />
                            <Route path="/podlive/videos/:videoId" element={<PublicPodLiveVideo />} />
                            <Route path="/shopping" element={<PublicShopping />} />
                            <Route path="/shop/:sellerId/products/:productId" element={<PublicShopping />} />
                            <Route path="/shop/:sellerId" element={<PublicShopping />} />
                            <Route path="/posts/:postId" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/profile/:profileId" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/direct/t/:chatId/" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/direct/t/:chatId" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/chats/:chatId" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/chats" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/social" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/reels" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/podlive" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/smart-space" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/settings" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/ai-chat" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/saskat-ai" element={<ProtectedRoute><Home /></ProtectedRoute>} />
                            <Route path="/setup-profile" element={
                                <ProtectedRoute>
                                    <ProfileSetup />
                                </ProtectedRoute>
                            } />
                            <Route path="/recovery-code" element={
                                <ProtectedRoute><RecoveryCode /></ProtectedRoute>
                            } />
                            <Route path="/admin/login" element={<AdminLogin />} />
                            <Route path="/admin/dashboard" element={<AdminDashboard />} />
                            <Route path="/" element={
                                <ProtectedRoute>
                                    <Home />
                                </ProtectedRoute>
                            } />
                            </Routes>
                        </React.Suspense>
                    </SocketProvider>
                </RecoveryCodePromptProvider>
            </AuthProvider>
        </BrowserRouter>
    </React.StrictMode>
));
