import React, { createContext, useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { disablePushNotifications } from '../utils/pushNotifications';
import { clearAccountEncryptedMessageCaches } from '../utils/encryptedMessageCache';
import { clearChatMetadata } from '../utils/chatMetadataCache';
import { clearReelCache } from '../utils/reelCache';
import { shouldExpireSession, usableBearerToken } from '../utils/authSession';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(null);
    const [loading, setLoading] = useState(true);
    const [startupError, setStartupError] = useState('');
    const tokenRef = useRef(null);
    const userRef = useRef(null);

    const clearLocalSession = () => {
        let storedUserId = null;
        try { storedUserId = JSON.parse(localStorage.getItem('user') || 'null')?.id || null; } catch { /* corrupt cache */ }
        const currentUserId = userRef.current?.id || storedUserId;
        clearAccountEncryptedMessageCaches(currentUserId);
        clearChatMetadata(currentUserId);
        clearReelCache(currentUserId);
        setStartupError('');
        userRef.current = null;
        tokenRef.current = null;
        setUser(null);
        setToken(null);
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        sessionStorage.removeItem('cheetchat_legacy_token');
        sessionStorage.removeItem('cheetchat_csrf_token');
    };

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        const storedBearer = usableBearerToken(sessionStorage.getItem('cheetchat_legacy_token'));
        let hasCachedUser = false;
        try { hasCachedUser = Boolean(JSON.parse(localStorage.getItem('user') || 'null')?.id); }
        catch { localStorage.removeItem('user'); }
        if (!storedBearer && !hasCachedUser) {
            setLoading(false);
            return () => controller.abort();
        }
        const timeout = 12000;
        axios.get('/api/auth/me', {
            signal: controller.signal, timeout,
            headers: storedBearer ? { Authorization: `Bearer ${storedBearer}` } : undefined,
        })
            .then(({ data }) => {
                if (controller.signal.aborted) return;
                userRef.current = data.user;
                tokenRef.current = storedBearer || 'cookie-session';
                setUser(data.user);
                setToken(storedBearer || 'cookie-session');
                localStorage.setItem('user', JSON.stringify(data.user));
                if (!storedBearer) {
                    axios.get('/api/auth/csrf', { signal: controller.signal, timeout })
                        .then(({ data: csrf }) => {
                            if (!controller.signal.aborted && tokenRef.current === 'cookie-session' &&
                                userRef.current?.id === data.user.id && csrf.csrfToken) {
                                sessionStorage.setItem('cheetchat_csrf_token', csrf.csrfToken);
                            }
                        })
                        .catch(() => {});
                }
            })
            .catch(error => {
                if (controller.signal.aborted) return;
                // 401 is expected when not logged in - don't treat as error
                if (error.response?.status === 401) clearLocalSession();
                else {
                    console.warn('Auth check failed:', error.message);
                    setStartupError('Could not connect to Ducor. Please try again.');
                }
            })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, []);

    // Handle 401 (Token Expired/Invalid due to server restart)
    useEffect(() => {
        const interceptor = axios.interceptors.response.use(
            response => response,
            error => {
                if (shouldExpireSession({
                    status: error.response?.status,
                    requestUrl: error.config?.url,
                    hasSession: Boolean(tokenRef.current),
                })) {
                    console.warn("Session expired or invalid, logging out...");
                    clearLocalSession();
                    if (window.location.pathname !== '/login') {
                        window.history.replaceState({}, '', '/login');
                        window.dispatchEvent(new PopStateEvent('popstate'));
                    }
                }
                return Promise.reject(error);
            }
        );
        return () => axios.interceptors.response.eject(interceptor);
    }, []);

    const login = (userData, authToken, csrfToken = null) => {
        const bearerToken = usableBearerToken(authToken);
        const sessionToken = bearerToken || 'cookie-session';
        userRef.current = userData;
        tokenRef.current = sessionToken;
        setStartupError('');
        setUser(userData);
        setToken(sessionToken);
        localStorage.removeItem('token');
        localStorage.setItem('user', JSON.stringify(userData));
        if (bearerToken) sessionStorage.setItem('cheetchat_legacy_token', bearerToken);
        else sessionStorage.removeItem('cheetchat_legacy_token');
        if (csrfToken) sessionStorage.setItem('cheetchat_csrf_token', csrfToken);
    };

    const updateUser = (userData) => {
        userRef.current = userData;
        setStartupError('');
        setUser(userData);
        localStorage.setItem('user', JSON.stringify(userData));
    };

    const logout = async () => {
        const activeToken = token;
        if (activeToken) {
            try { await disablePushNotifications(activeToken); } catch { /* best-effort cleanup */ }
            try {
                await axios.post('/api/auth/logout', {}, { headers: { Authorization: `Bearer ${activeToken}` } });
            } catch { /* session may already be revoked */ }
        }
        // Keep this browser's locally wrapped E2EE key so signing out and back in
        // on the same device never requires the recovery code.
        clearLocalSession();
    };

    return (
        <AuthContext.Provider value={{ user, token, login, logout, updateUser, loading, startupError }}>
            {children}
        </AuthContext.Provider>
    );
};
