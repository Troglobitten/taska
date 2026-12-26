import type { Component } from 'svelte';
import { taska, type Win } from '../lib/taska.svelte.ts';
import Account from './Account.svelte';
import Backups from './Backups.svelte';
import Connection from './Connection.svelte';
import Earlier from './Earlier.svelte';
import EditGroup from './EditGroup.svelte';
import History from './History.svelte';
import ImportFile from './ImportFile.svelte';
import Messages from './Messages.svelte';
import More from './More.svelte';
import Password from './Password.svelte';
import Settings from './Settings.svelte';
import TaskForm from './TaskForm.svelte';
import TaskWindow from './TaskWindow.svelte';
import TimeZone from './TimeZone.svelte';
import Trash from './Trash.svelte';

type Entry = { /** Gets `win`, if it wants to know what it is about. */ content: Component<any>; /** Null when what it is about no longer exists. */ title: (win: Win) => string | null };

const always = (title: string) => () => title;
const forTask = (title?: string) => (win: Win) => {
  const task = 'id' in win ? taska.task(win.id) : undefined;
  return task ? (title ?? task.name) : null;
};

export const windows: Record<Win['kind'], Entry> = {
  task: { content: TaskWindow, title: forTask() },
  earlier: { content: Earlier, title: forTask('How long ago?') },
  history: { content: History, title: forTask('History') },
  edit: { content: TaskForm, title: forTask('Edit') },
  add: { content: TaskForm, title: always('New task') },
  group: { content: EditGroup, title: (win) => ('id' in win && taska.home?.groups.some(({ id }) => id === win.id) ? 'Edit group' : null) },
  settings: { content: Settings, title: always('Settings') },
  messages: { content: Messages, title: always('Phone messages') },
  connection: { content: Connection, title: always('Connection to ntfy') },
  backups: { content: Backups, title: always('Backups') },
  account: { content: Account, title: always('Password and devices') },
  password: { content: Password, title: always('Change password') },
  more: { content: More, title: always('Trash, export and more') },
  trash: { content: Trash, title: always('Trash') },
  import: { content: ImportFile, title: always('Import') },
  'time-zone': { content: TimeZone, title: always('Time zone') },
};
