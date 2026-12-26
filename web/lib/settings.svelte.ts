import type { SettingsPage } from '../../shared/api.ts';
import { get, post } from './api.ts';

/** The settings as the server last told them. Every settings window reads from here. */
class Settings {
  page = $state.raw<SettingsPage | null>(null);
  load = async (): Promise<SettingsPage> => (this.page = await get<SettingsPage>('/api/settings'));
  save = async (path: string, body: unknown = {}): Promise<SettingsPage> => (this.page = await post<SettingsPage>(path, body));
}
export const settings = new Settings();

export function backupAge(last: string | null): string {
  if (!last) return 'None yet';
  const hours = (Date.now() - Date.parse(last)) / 3_600_000;
  return hours < 1 ? 'Just now' : hours < 24 ? `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago` : `${Math.round(hours / 24)} day${Math.round(hours / 24) === 1 ? '' : 's'} ago`;
}
