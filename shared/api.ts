/** What the server sends and the screen reads. */
import type { State, Unit } from './time.ts';

export type MessageKind = 'daily' | 'own' | 'none';

export type Task = {
  id: string;
  name: string;
  notes: string;
  groupId: string | null;
  every: number;
  unit: Unit;
  left: number;
  full: number;
  state: State;
  doneToday: boolean;
  hasHistory: boolean;
  message: MessageKind;
  messageBefore: number;
  messageTime: string;
  version: number;
};

export type Group = { id: string; name: string };
export type Notice = { id: 'backup' | 'second-backup' | 'messages'; text: string };

export type Home = { today: string; tasks: Task[]; groups: Group[]; notices: Notice[]; trash: number; version: string; /** Whether a phone gets messages. */ connected: boolean };

/** The answer to every change. `undo` is a ticket for POST /api/undo. */
export type Changed = { home: Home; undo: string | null; taskId: string | null; already?: boolean };

export type HistoryDay = { day: string; ago: number };
export type TrashedTask = { id: string; name: string };

export type MessageSettings = { daily: boolean; dailyTime: string; days: boolean[]; mention: 'once' | 'daily'; hideNames: boolean };
export type Connection = { server: string; topic: string; clickUrl: string; hasToken: boolean; error: string | null };
export type Device = { id: string; name: string; current: boolean; usedAgo: number };

export type SettingsPage = {
  timeZone: string;
  messages: MessageSettings;
  connection: Connection | null;
  suggestedTopic: string;
  baseUrl: string | null;
  backups: { last: string | null; folder: string; second: 'off' | 'ok' | 'failing'; count: number };
  devices: Device[];
};

export type Session = { stage: 'setup' | 'sign-in' | 'ready' };
export type Problem = { error: string; field?: string; wait?: number };
