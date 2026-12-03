import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { useAuth } from './AuthContext.jsx';

const WSContext = createContext(null);

export const WSProvider = ({ children }) => {
  const { user, loading } = useAuth();
  const [connected, setConnected] = useState(false);
  const [lastMessage, setLastMessage] = useState(null);
  const wsRef = useRef(null);
  const retryRef = useRef(null);
  const listeners = useRef(new Map());
  const attempts = useRef(0);
  const stopped = useRef(false);

  useEffect(() => {
    stopped.current = false;
    if (loading || !user) {
      setConnected(false);
      return () => { stopped.current = true; };
    }

    const connect = () => {
      if (stopped.current) return;
      const token = window.localStorage.getItem('ct_token');
      if (!token) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const configuredUrl = import.meta.env.VITE_WS_URL;
      const url = configuredUrl || `${protocol}//${window.location.host}/ws`;

      try {
        const socket = new WebSocket(url, ['constructtrack.v1', `ct-token.${token}`]);
        wsRef.current = socket;

        socket.onopen = () => {
          attempts.current = 0;
          setConnected(true);
          if (retryRef.current) {
            clearTimeout(retryRef.current);
            retryRef.current = null;
          }
        };

        socket.onmessage = event => {
          try {
            const message = JSON.parse(event.data);
            setLastMessage(message);
            listeners.current.forEach(listener => listener(message));
          } catch {
            // Ignore malformed server messages.
          }
        };

        socket.onclose = () => {
          setConnected(false);
          if (stopped.current) return;
          attempts.current += 1;
          const delay = Math.min(1000 * (2 ** Math.min(attempts.current, 5)), 30000);
          retryRef.current = setTimeout(connect, delay);
        };

        socket.onerror = () => socket.close();
      } catch {
        setConnected(false);
        if (!stopped.current) retryRef.current = setTimeout(connect, 5000);
      }
    };

    connect();
    const pingInterval = setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);

    return () => {
      stopped.current = true;
      clearInterval(pingInterval);
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = null;
      wsRef.current?.close(1000, 'Session ended');
      wsRef.current = null;
      setConnected(false);
    };
  }, [user?.id, loading]);

  const subscribe = useCallback(listener => {
    const id = Math.random().toString(36).slice(2);
    listeners.current.set(id, listener);
    return () => listeners.current.delete(id);
  }, []);

  return (
    <WSContext.Provider value={{ connected, lastMessage, subscribe }}>
      {children}
    </WSContext.Provider>
  );
};

export const useWS = () => useContext(WSContext);
