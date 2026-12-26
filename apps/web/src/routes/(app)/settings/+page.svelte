<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { dev } from '$app/environment';
  import { page } from '$app/state';
  import { PageHeader } from '$lib/components/layout';
  import { Avatar, Button, Card, CopyButton, ErrorState, Input, Modal, Skeleton } from '$lib/components/ui';
  import { MoneyCard, SettingsStore, endSession, exportCsv, isTestnet, profile, type NotificationKey, type SettingsMock } from '$lib/components/features/settings';
  import { routes } from '$lib/config/navigation';
  import { useLive } from '$lib/stellar/liveFlag';
  import { toast } from '$lib/stores/toast.svelte';

  const store = new SettingsStore();
  const mock = dev ? ((page.url.searchParams.get('mock') as SettingsMock) ?? undefined) : undefined;
  const testnet = isTestnet();
  const explorer = $derived(`https://stellar.expert/explorer/${testnet ? 'testnet' : 'public'}/contract/${store.address}`);

  let editing = $state(false);
  let draft = $state('');
  let nameError = $state('');
  let shareOpen = $state(false);
  let signOutOpen = $state(false);

  const alerts: { key: NotificationKey; title: string; text: string }[] = [
    { key: 'funded', title: 'Invoice funded', text: 'Your client has paid' },
    { key: 'released', title: 'Money released', text: 'Funds reach your balance' },
    { key: 'savings', title: 'Savings activity', text: 'Deposits and withdrawals' }
  ];

  onMount(() => { void store.load(mock); });

  function edit() { draft = profile.name; nameError = ''; editing = true; }

  function saveName(e: SubmitEvent) {
    e.preventDefault();
    const name = draft.trim();
    if (!name) { nameError = 'Enter a name your clients will recognise'; return; }
    const previous = profile.name;
    try {
      profile.name = name;
      profile.save();
      editing = false;
      toast.success('Profile updated');
    } catch {
      profile.name = previous;
      nameError = 'We couldn’t save your changes. Nothing was changed. Try again.';
    }
  }

  function toggle(key: NotificationKey, on: boolean) {
    profile.alerts[key] = on;
    try { profile.save(); } catch { toast.error('We couldn’t save that choice.'); }
  }

  async function signOut() {
    signOutOpen = false;
    try { await endSession(); await goto(routes.welcome); }
    catch { toast.error('We couldn’t sign you out. Try again.'); }
  }
</script>

<PageHeader title={editing ? 'Edit profile' : 'Settings'} />

{#if store.status === 'loading'}
  <div class="col" aria-busy="true" role="status" aria-label="Loading settings">
    <Skeleton variant="block" height={96} />
    <Skeleton variant="block" height={260} />
    <Skeleton variant="block" height={160} />
  </div>
{:else if store.status === 'error'}
  <ErrorState onretry={() => store.load(mock)} />
{:else if editing}
  <div class="reading-column">
    <Card>
      <form class="col" onsubmit={saveName} novalidate>
        <Input label="Display name" bind:value={draft} maxlength={40} counter error={nameError} helper="Saved on this device." />
        <div class="actions"><Button type="submit">Save changes</Button><Button variant="secondary" onclick={() => (editing = false)}>Cancel</Button></div>
      </form>
    </Card>
  </div>
{:else}
  <div class="col">
    <div class="net"><span>Stellar {testnet ? 'testnet' : 'mainnet'}</span></div>
    <Card>
      <div class="who">
        <Avatar name={profile.name} size={56} />
        <div class="grow"><h2 class="text-h3">{profile.name}</h2><p class="text-label">Signed in with Passkey</p></div>
        <Button variant="secondary" aria-label="Edit display name" onclick={edit}>Edit</Button>
      </div>
    </Card>

    <div class="grid">
      <div class="col">
        <MoneyCard money={store.money} status={store.moneyStatus} onretry={() => store.loadBalances(mock)} />

        <Card as="section" aria-labelledby="address-title">
          <div class="col">
            <h2 class="text-h3" id="address-title">Your Amana address</h2>
            <p class="address">{store.address.slice(0, 4)}…{store.address.slice(-4)}</p>
            <div class="actions">
              <CopyButton value={store.address} label="Copy address" />
              <Button variant="secondary" onclick={() => (shareOpen = true)}>Share</Button>
              {#if useLive() && !mock}<a href={explorer} target="_blank" rel="noopener noreferrer">View on explorer</a>{/if}
            </div>
            {#if testnet}<p class="text-label">This is a testnet address. Don’t send real money to it.</p>{/if}
          </div>
        </Card>

        <Card as="section" aria-labelledby="records-title">
          <div class="row">
            <div><h2 class="text-h3" id="records-title">Your records</h2><p class="text-label">Export your invoice history</p></div>
            <Button variant="secondary" disabled={!store.money?.invoices.length || store.moneyStatus !== 'ready'} onclick={() => exportCsv(store.money!.invoices)}>Export CSV</Button>
          </div>
        </Card>
      </div>

      <div class="col">
        <Card as="section" aria-labelledby="passkey-title">
          <div class="col">
            <h2 class="text-h3" id="passkey-title">Passkey and sign-in</h2>
            <div class="row"><div><strong>{store.device}</strong><p class="text-label">Your Passkey</p></div><span class="text-label">This device</span></div>
            <div class="row"><div><strong>Backup Passkey</strong><p class="text-label">Sign in from a second device</p></div><span class="text-label">Coming soon</span></div>
            <Button variant="destructive" onclick={() => (signOutOpen = true)}>Sign out</Button>
          </div>
        </Card>

        <Card as="section" aria-labelledby="notif-title">
          <h2 class="text-h3" id="notif-title">Notifications</h2>
          <p class="text-label">Your choices are saved on this device. Alerts aren’t being sent yet.</p>
          {#each alerts as a (a.key)}
            <label class="row">
              <span><strong>{a.title}</strong><span class="text-label block">{a.text}</span></span>
              <input type="checkbox" role="switch" checked={profile.alerts[a.key]} onchange={(e) => toggle(a.key, e.currentTarget.checked)} />
            </label>
          {/each}
        </Card>

        <Card as="section" aria-labelledby="pref-title">
          <h2 class="text-h3" id="pref-title">Preferences</h2>
          <div class="row"><strong>Language</strong><span class="text-label">English · more coming soon</span></div>
          <div class="row"><strong>Display currency</strong><span class="text-label">USDC · more coming soon</span></div>
        </Card>
      </div>
    </div>
  </div>
{/if}

<Modal bind:open={shareOpen} title="Share your address">
  <p class="address full">{store.address}</p>
  <p class="text-label">Stellar {testnet ? 'testnet' : 'mainnet'}, USDC only. Some wallets and exchanges can’t send to addresses starting with C, so send a small test first. To get paid for work, send an invoice link instead.</p>
  {#snippet actions()}
    <Button variant="secondary" onclick={() => (shareOpen = false)}>Close</Button>
    <CopyButton value={store.address} label="Copy address" />
  {/snippet}
</Modal>

<Modal bind:open={signOutOpen} title="Sign out of Amana?">
  <p>You can sign back in anytime with your fingerprint or face.</p>
  {#snippet actions()}
    <Button variant="secondary" onclick={() => (signOutOpen = false)}>Cancel</Button>
    <Button onclick={signOut}>Sign out</Button>
  {/snippet}
</Modal>

<style>
  .col { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); align-items: start; }
  @media (min-width: 1024px) { .grid { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); } }
  .net { display: flex; justify-content: flex-end; }
  .net span { padding: 4px 12px; border-radius: var(--radius-full); font-size: 13px; font-weight: 500; background: #fefce8; color: #a16207; }
  .who, .row, .actions { display: flex; align-items: center; gap: var(--space-3); }
  .actions { flex-wrap: wrap; }
  .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .row { justify-content: space-between; min-height: 44px; padding-block: 8px; border-top: 1px solid var(--border-subtle); }
  h2, p { margin: 0; }
  strong { font-weight: 600; font-size: 15px; }
  .block { display: block; }
  .address { padding: 10px 12px; border-radius: 10px; background: var(--bg-subtle); font-size: 20px; font-weight: 600; overflow-wrap: anywhere; }
  .full { font-size: 14px; }
  input[role='switch'] { width: 22px; height: 22px; flex: none; accent-color: var(--color-primary-600); }
</style>
