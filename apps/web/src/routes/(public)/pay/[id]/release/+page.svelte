<script lang="ts">
  import { onMount } from "svelte";
  import { dev } from "$app/environment";
  import { page } from "$app/state";
  import {
    Button,
    EmptyState,
    ErrorState,
    Modal,
    Skeleton,
    toast,
  } from "$lib/components/ui";
  import {
    InvoiceSummary,
    PayStore,
    ReleasePanel,
    ReleaseStore,
    type PayMock,
  } from "$lib/components/features/pay";
  import { routes } from "$lib/config/navigation";
  import { formatMoney } from "$lib/utils/format";

  const pay = new PayStore(); // loads the invoice
  const rel = new ReleaseStore();
  const id = $derived(page.params.id ?? "");
  // Dev only: ?mock=slow | error | invalid | paid (already released) | unpaid | secret-error
  const mock = dev
    ? ((page.url.searchParams.get("mock") as PayMock) ?? undefined)
    : undefined;

  let confirmOpen = $state(false);
  onMount(() => {
    void pay.loadInvoice(id, mock, "release");
  });

  const amount = $derived(pay.invoice?.amount ?? 0);
  const savings = $derived(amount * ((pay.invoice?.saveRatio ?? 0) / 100));
  const liquid = $derived(amount - savings);
  const first = $derived(
    pay.invoice?.freelancerName.split(" ")[0] ?? "The freelancer",
  );

  async function release() {
    const invoiceId = pay.invoice?.id ?? id;
    const r = await rel.release(invoiceId, mock);
    if (r === "error")
      toast.error(
        "We couldn’t release these funds. Nothing was moved. Try again.",
      );
  }
</script>

<svelte:head><title>Release milestone · Amana</title></svelte:head>

{#if pay.load === "loading"}
  <h1 class="sr-only">Release milestone</h1>
  <div
    class="stack"
    aria-busy="true"
    role="status"
    aria-label="Loading invoice"
  >
    <Skeleton variant="block" height={200} />
    <Skeleton variant="block" height={220} />
  </div>
{:else if pay.load === "error"}
  <h1 class="sr-only">Release milestone</h1>
  <ErrorState onretry={() => pay.loadInvoice(id, mock, "release")} />
{:else if pay.load === "not-found"}
  <h1 class="sr-only">Release milestone</h1>
  <EmptyState
    illustration="error"
    title="Invoice not found or already cancelled"
    description="Check the link with the person who sent it."
  />
{:else if pay.invoice}
  {#if rel.status === "released"}
    <h1 class="sr-only">Release milestone</h1>
    <EmptyState
      illustration="payment-success"
      title="Funds released"
      description={`${formatMoney(amount)} USDC released. ${first} received ${formatMoney(liquid)} liquid and ${formatMoney(savings)} went to savings.`}
    >
      {#snippet action()}<Button variant="secondary" href={routes.landing}>
          Done
        </Button>{/snippet}
    </EmptyState>
  {:else if pay.invoice.status === "Released"}
    <h1 class="sr-only">Release milestone</h1>
    <EmptyState
      illustration="already-paid"
      title="These funds were already released"
      description="There’s nothing more to do here."
    >
      {#snippet action()}<Button variant="secondary" href={routes.landing}>
          See how Amana works
        </Button>{/snippet}
    </EmptyState>
  {:else if pay.invoice.status !== "Funded"}
    <h1 class="sr-only">Release milestone</h1>
    <EmptyState
      illustration="empty-invoices"
      title="This invoice hasn’t been paid yet"
      description="You can release the milestone once the payment is in."
    >
      {#snippet action()}<Button href={routes.pay(id)}>
          Go to payment
        </Button>{/snippet}
    </EmptyState>
  {:else}
    <div class="stack">
      <h1 class="text-h2">Release milestone</h1>
      <p class="small">
        Release the payment when the work is done. {first} receives {formatMoney(
          liquid,
        )} liquid · {formatMoney(savings)} goes to savings.
      </p>
      <InvoiceSummary invoice={pay.invoice} label="Held safely" />
      <ReleasePanel store={rel} onrelease={() => (confirmOpen = true)} />
    </div>
  {/if}
{/if}

<Modal
  bind:open={confirmOpen}
  title={`Release ${formatMoney(amount)} USDC?`}
  dismissible={rel.status !== "releasing"}
>
  <p class="split">
    {pay.invoice?.freelancerName} receives
    <strong class="tabular">{formatMoney(liquid)}</strong>
    USDC liquid and <strong class="tabular">{formatMoney(savings)}</strong> USDC
    goes to their savings. This can’t be undone.
  </p>
  {#snippet actions()}
    <Button
      variant="secondary"
      disabled={rel.status === "releasing"}
      onclick={() => (confirmOpen = false)}
    >
      Cancel
    </Button>
    <Button loading={rel.status === "releasing"} onclick={release}>
      Release funds
    </Button>
  {/snippet}
</Modal>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .small {
    font-size: 14px;
    color: var(--text-secondary);
  }
  .split {
    padding: var(--space-3) 14px;
    background: var(--color-money-bg);
    border-radius: var(--radius-btn);
    color: var(--text-primary);
  }
</style>
