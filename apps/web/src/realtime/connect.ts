import { REALTIME_NAMESPACE } from '@setubandh/shared';
import { createContext } from 'react';
import { io } from 'socket.io-client';
import { API_BASE, session } from '../api/client';
import type { RealtimeSocket } from './bind';

/** Opens the realtime socket. Tests provide a fake through `RealtimeConnectContext`. */
export type ConnectRealtime = () => RealtimeSocket;

export const connectRealtime: ConnectRealtime = () =>
  io(`${API_BASE}${REALTIME_NAMESPACE}`, {
    // Read on every (re)connect, so a refreshed token is used.
    auth: (cb) => cb({ token: session.accessToken() }),
    transports: ['websocket'],
    withCredentials: true,
  });

export const RealtimeConnectContext = createContext<ConnectRealtime>(connectRealtime);
