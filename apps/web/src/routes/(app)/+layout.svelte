<script lang="ts">
  import { goto } from '$app/navigation';
  import { AppShell } from '$lib/components/layout';
  import { sampleUser } from '$lib/fixtures/sample';
  import { endSession, profile } from '$lib/components/features/settings';
  import { routes } from '$lib/config/navigation';

  let { children } = $props();
  // TODO(auth): take the device label from the Passkey session.
  const user = $derived({ ...sampleUser, name: profile.name });

  async function signOut() {
    await endSession();
    await goto(routes.welcome);
  }
</script>

<AppShell {user} onsignout={signOut}>
  {@render children()}
</AppShell>
