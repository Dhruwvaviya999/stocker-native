import { useRouter } from 'expo-router';

import { EmptyState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { TransferBatchForm } from '@/features/inventory';
import { useHasPermission } from '@/store/company-store';

/**
 * A transfer of several items at once: one delivery from the godown to the
 * shop, under one number. Opens the recorded transfer when it is done.
 */
export default function NewTransferScreen() {
  const router = useRouter();
  const canTransfer = useHasPermission('inventory:transfer');

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into this screen has nothing to go back to.
    router.replace('/inventory/transfers');
  };

  if (!canTransfer) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="New transfer" onBack={goBack} />
        <EmptyState
          icon="lock-closed-outline"
          title="Not available"
          description="Only managers and administrators can move stock between locations."
        />
      </Screen>
    );
  }

  return (
    <Screen scroll keyboardAvoiding edges={['top', 'bottom']}>
      <Header
        title="New transfer"
        subtitle="Several items, one transfer number"
        onBack={goBack}
        className="px-gutter"
      />
      <TransferBatchForm
        onDone={(result) => {
          if (result.transfer === undefined || result.transfer === null) {
            goBack();
            return;
          }
          // `replace`, so backing out of the recorded transfer does not return
          // to a filled form that would invite submitting it again.
          router.replace({
            pathname: '/inventory/transfers/[id]',
            params: { id: result.transfer.id },
          });
        }}
        // `dismissTo`: back to the Transfers list this form was opened from
        // (it refetches, so the earlier recorded attempt shows), and the filled
        // form goes, so backing out cannot invite sending it again. From a link,
        // with no list below, it replaces this screen instead.
        onViewTransfers={() => router.dismissTo('/inventory/transfers')}
      />
    </Screen>
  );
}
