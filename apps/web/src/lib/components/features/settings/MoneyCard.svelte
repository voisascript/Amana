<script lang="ts">
  import { Button, Card, MoneyText, Skeleton } from '$lib/components/ui';
  import { routes } from '$lib/config/navigation';
  import { formatDateTime } from '$lib/utils/format';
  import type { Money } from './settings.svelte';

  let { money, status, onretry }: { money: Money | null; status: 'loading' | 'error' | 'ready'; onretry: () => void } = $props();
</script>

<Card as="section" aria-labelledby="money-title">
  <div class="stack" aria-busy={status === 'loading'}>
    <h2 class="text-h3" id="money-title">What you hold</h2>
    {#if status === 'loading'}
      <Skeleton variant="block" height={200} />
    {:else if status === 'error' || !money}
      <p>We couldn’t load your balances. Your money has not moved.</p>
      <div><Button variant="secondary" onclick={onretry}>Retry</Button></div>
    {:else}
      <div class="hero">
        <div><span class="text-label">Liquid, available now</span><MoneyText value={money.liquid} size="xl" /></div>
        <div>
          <span class="text-label">Savings</span><MoneyText value={money.savings} size="xl" />
          {#if money.savingsYield !== null}<MoneyText value={money.savingsYield} size="sm" tone="yield" showSign />{/if}
        </div>
      </div>
      <dl>
        <div><dt>Released to you<small>All time</small></dt><dd><MoneyText value={money.released} /></dd></div>
        <div><dt>Still in escrow<small>Funded, waiting for client release</small></dt><dd><MoneyText value={money.escrow} /></dd></div>
        {#if money.lifetimeYield !== null}
          <div><dt>Savings yield earned<small>All time</small></dt><dd><MoneyText value={money.lifetimeYield} tone="yield" showSign /></dd></div>
        {/if}
      </dl>
      {#if money.savings > 0}
        <Button href={routes.savings} fullWidth>Withdraw savings</Button>
      {:else}
        <p class="text-label">Nothing to withdraw yet. Set an auto-save split on an invoice to start saving.</p>
      {/if}
      <p class="text-label">Updated {formatDateTime(money.updatedAt)}</p>
    {/if}
  </div>
</Card>

<style>
  .stack { display: flex; flex-direction: column; gap: var(--space-3); }
  .hero { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: var(--space-4); padding: var(--space-4); border-radius: 12px; background: #ecfdf5; }
  .hero > div { display: flex; flex-direction: column; align-items: flex-start; }
  dl, dd { margin: 0; }
  dl > div { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); padding-block: 10px; border-top: 1px solid var(--border-subtle); }
  dd { text-align: right; }
  small { display: block; font-size: 13px; color: var(--text-secondary); }
</style>
