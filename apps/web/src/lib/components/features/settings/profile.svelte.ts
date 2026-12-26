import { browser } from '$app/environment';
import { sampleUser } from '$lib/fixtures/sample';
import { getKit } from '$lib/stellar/amanaClient';
import { useLive } from '$lib/stellar/liveFlag';

export type NotificationKey = 'funded' | 'released' | 'savings';
const KEY = 'amana:profile';

/** Display name and alert choices. There is no backend yet, so they stay in this browser. */
class Profile {
  name = $state(sampleUser.name);
  alerts = $state<Record<NotificationKey, boolean>>({ funded: true, released: true, savings: true });

  constructor() {
    if (!browser) return;
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (typeof saved.name === 'string') this.name = saved.name;
      Object.assign(this.alerts, saved.alerts);
    } catch { /* storage blocked or corrupt: keep defaults */ }
  }

  /** Throws if the browser refuses to store it. */
  save() {
    localStorage.setItem(KEY, JSON.stringify({ name: this.name, alerts: this.alerts }));
  }
}

export const profile = new Profile();

export async function endSession() {
  if (useLive()) await getKit().disconnect();
}
